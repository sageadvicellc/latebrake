// The store with a lot of data: a trace with the most calls that a record may hold, many traces in a list, and a trace that holds hundreds of thousands of events. Each must finish in a time that is in proportion to its size,
// and none may use an argument list that grows with the data (a spread of 200,000 items is a stack overflow).
import test from 'node:test';
import assert from 'node:assert/strict';
import { known } from '../src/known.js';
import { call, input, made, START, tool, wrote } from './store-support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

const calls = (from: number, count: number) => Array.from({ length: count }, (_, index) => call(`c${from + index}`, { endedAt: known(START + (from + index) * 10), startedAt: known(START + (from + index) * 10 - 5) }));

test('a record of 10,000 calls is written, read, and summed in a few seconds', () => {
  const { store } = made();
  const started = Date.now();
  const done = store.feed.record(input({ calls: calls(0, 10_000) }));
  assert.deepEqual(done.ok && done.value.written, 10_000);
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.equal(view.value.calls.length, 10_000);
  assert.equal(view.value.totals.calls, 10_000);
  assert.deepEqual(view.value.totals.output, known(200_000));
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

test('a trace of 200,000 events reads without an overflow, and one more event is left out and counted', () => {
  const { store, time } = made({ caps: { traceBytes: 1024 * 1024 * 1024, storeBytes: 1024 * 1024 * 1024, textBytes: 1024 * 1024 * 1024 } });
  for (let block = 0; block < 20; block += 1) {
    const done = store.feed.record(input({ calls: calls(block * 10_000, 10_000).map(item => ({ ...item, prompt: known(''), response: known('') })) }));
    assert.ok(done.ok, `block ${block}`);
  }
  const listed = store.person.listTraces({});
  assert.ok(listed.ok);
  assert.equal(listed.value.traces[0]?.callCount, 200_000);
  assert.deepEqual(store.feed.record(input({ calls: [call('one-more')] })), wrote({ trace: 't-session-1', truncatedCalls: 1 }));
  assert.equal(value(store.person.readTrace('t-session-1')).truncatedCalls, 1);
  time.advance(31 * 86_400_000);
  assert.equal(store.expire().removed, 1, 'the trace is older than the period, and expiry takes the whole of it');
});

test('a list of 2,000 traces is paged in order, with no repeat, and a gauge-sized page is quick', () => {
  const { store } = made();
  for (let n = 0; n < 2000; n += 1) store.feed.record(input({ session: `s-${n}`, run: `run-${n % 50}`, calls: [call('c1', { endedAt: known(START + (n % 97) * 1000) })] }));
  const seen = new Set<string>();
  let cursor: string | null = null;
  const started = Date.now();
  for (let guard = 0; guard < 100; guard += 1) {
    const page: ReturnType<typeof store.person.listTraces> = store.person.listTraces(cursor === null ? { limit: 200 } : { limit: 200, cursor });
    assert.ok(page.ok);
    for (const item of page.value.traces) { assert.equal(seen.has(item.trace), false); seen.add(item.trace); }
    cursor = page.value.next;
    if (cursor === null) break;
  }
  assert.equal(seen.size, 2000);
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

const toolsFor = (count: number, calls: number) => Array.from({ length: count }, (_, index) => tool({ call: `c${index % calls}`, at: START + index }));

test('readTrace of a trace of 10,000 events, half of them tool calls, takes under 2 seconds, and the size of its answer is known', () => {
  const { store } = made();
  store.feed.record(input({ calls: calls(0, 5000), tools: toolsFor(5000, 5000) }));
  const started = Date.now();
  const view = store.person.readTrace('t-session-1');
  const took = Date.now() - started;
  assert.ok(view.ok);
  assert.equal(view.value.calls.length, 5000);
  assert.equal(view.value.tools.length, 5000);
  assert.ok(took < 1000, `readTrace took ${took} ms`);
  const size = JSON.stringify(view.value).length;
  assert.ok(size < 12 * 1024 * 1024, `the answer is ${size} bytes`);
});

test('readTrace of a trace of 200,000 events, half of them tool calls, takes under 5 seconds, and a list read of it is quick', () => {
  const { store } = made({ caps: { traceBytes: 1024 * 1024 * 1024, storeBytes: 1024 * 1024 * 1024, textBytes: 1024 * 1024 * 1024 } });
  for (let block = 0; block < 10; block += 1) {
    const done = store.feed.record(input({ calls: calls(block * 10_000, 10_000).map(item => ({ ...item, prompt: known(''), response: known('') })), tools: toolsFor(10_000, 10_000).map((item, index) => ({ ...item, call: `c${block * 10_000 + index}` })) }));
    assert.ok(done.ok, `block ${block}`);
  }
  const listStarted = Date.now();
  assert.ok(store.person.listTraces({}).ok);
  assert.ok(Date.now() - listStarted < 5000, `list took ${Date.now() - listStarted} ms`);
  const started = Date.now();
  const view = store.person.readTrace('t-session-1');
  const took = Date.now() - started;
  assert.ok(view.ok);
  assert.equal(view.value.calls.length, 100_000);
  assert.equal(view.value.tools.length, 100_000);
  assert.ok(took < 5000, `readTrace took ${took} ms`);
  assert.ok(Date.now() - listStarted < 8000);
});

test('a write to a store of 20,000 traces does not walk the other traces: 20,000 new traces and 20,000 more writes take under 4 seconds together', () => {
  const { store } = made();
  const started = Date.now();
  for (let n = 0; n < 20_000; n += 1) assert.ok(store.feed.record(input({ session: `s-${n}`, run: `run-${n % 1000}`, calls: [call('c1')] })).ok);
  for (let n = 0; n < 20_000; n += 1) assert.ok(store.feed.record(input({ session: `s-${n}`, run: `run-${n % 1000}`, calls: [call('c1'), call(`d${n}`)] })).ok);
  assert.ok(Date.now() - started < 4000, `40,000 writes took ${Date.now() - started} ms`);
});
