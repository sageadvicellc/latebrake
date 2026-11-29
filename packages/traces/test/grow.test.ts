// A session that grows. The importer keeps the newest window of a log, and the store keeps the newest of what is new and fits the room that the trace has left. A session that merely grew is never refused for its size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gap, known, type Known } from '../src/known.js';
import { limitRecord } from '../src/feed-read.js';
import { DEFAULT_CAPS } from '../src/store.js';
import { lineBytes } from '../src/trace-state.js';
import { call, input, made, START, tool, wrote } from './store-support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

/** A log of `size` calls with a tool call each, and the last call still running when the log is read. */
function log(size: number, running = true) {
  const calls = Array.from({ length: size }, (_, index) => {
    const last = running && index === size - 1;
    return call(`c${index}`, { startedAt: known(START + index), endedAt: last ? gap('not_finished') : known(START + index + 1), outcome: last ? gap('not_finished') : known('completed'), prompt: known('p'), response: known('r') });
  });
  const tools = calls.map(item => tool({ call: item.key, name: null, input: null, output: null }));
  const kept = limitRecord(calls, tools);
  return input({ calls: [...kept.calls], tools: [...kept.tools], truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools });
}

/** A text of `size` characters that holds no secret shape and differs from call to call. */
const words = (size: number, seed: number): string => `w${seed} `.repeat(Math.ceil(size / (String(seed).length + 2))).slice(0, size);
const start = (item: { readonly startedAt: Known<number> }): number => (item.startedAt.known ? item.startedAt.value : -1);
const factBytes = (store: ReturnType<typeof made>['store'], trace: string): number => value(store.person.rawLines(trace)).facts.reduce((sum, line) => sum + lineBytes(line), 0);
const outcomeOf = (store: ReturnType<typeof made>['store'], key: number): unknown => value(store.person.readTrace('t-session-1')).calls.find(item => item.startedAt.known && item.startedAt.value === START + key)?.outcome;

test('a session that grows from 5,000 calls to 9,000, 18,000 and 30,000 is never refused for its size, and the call that was running when it was first read is upgraded while it is in the record', () => {
  const { store } = made();
  let before = 0;
  for (const size of [5_000, 9_000, 18_000, 30_000]) {
    const record = log(size);
    const done = store.feed.record(record);
    assert.ok(done.ok, `${size}: ${JSON.stringify(done)}`);
    const view = value(store.person.readTrace('t-session-1'));
    assert.equal(view.truncatedCalls, size - view.calls.length, `${size}: the header counts the calls of the log that are not stored, and none that are`);
    assert.equal(view.truncatedTools, size - view.tools.length);
    assert.ok(factBytes(store, 't-session-1') <= DEFAULT_CAPS.traceBytes, `${size}: the trace is within its cap`);
    if (size === 9_000) {
      assert.deepEqual(outcomeOf(store, 4_999), known('completed'), 'the call that was running is upgraded');
      assert.ok(done.ok && done.value.updated >= 1);
    }
    assert.ok(view.calls.length >= before, `${size}: nothing that was stored is lost`);
    before = view.calls.length;
  }
});

test('a log of 20,000 calls that grew by 1,500 still updates the trace, and the call that was running is upgraded', () => {
  const { store } = made();
  assert.ok(store.feed.record(log(20_000)).ok);
  assert.deepEqual(outcomeOf(store, 19_999), gap('not_finished'));
  const done = store.feed.record(log(21_500));
  assert.ok(done.ok, JSON.stringify(done));
  assert.deepEqual(outcomeOf(store, 19_999), known('completed'));
  assert.ok(done.ok && done.value.updated === 1);
  assert.ok(factBytes(store, 't-session-1') <= DEFAULT_CAPS.traceBytes);
});

test('a record that does not fit the room that the trace has left is written for its newest new calls, and the rest is counted in the answer and in the header', () => {
  const { store } = made({ caps: { traceBytes: 40_000 } });
  const calls = Array.from({ length: 100 }, (_, index) => call(`c${index}`, { startedAt: known(START + index) }));
  const tools = calls.map(item => tool({ call: item.key }));
  const done = value(store.feed.record(input({ calls, tools, truncatedCalls: 3, truncatedTools: 1 })));
  assert.ok(done.written > 0 && done.written < 200);
  assert.ok(done.truncatedCalls > 0);
  const view = value(store.person.readTrace('t-session-1'));
  assert.equal(start(view.calls.at(-1) as never), START + 99, 'the newest call is there');
  assert.equal(view.calls.length + done.truncatedCalls, 100);
  assert.equal(view.truncatedCalls, 3 + done.truncatedCalls);
  assert.equal(view.truncatedTools, 1 + done.truncatedTools);
  const keys = view.calls.map(item => start(item) - START);
  assert.deepEqual(keys, keys.map((_, index) => 100 - keys.length + index), 'the calls that are there are the newest, one after another');
  assert.ok(view.tools.every(item => item.call !== null), 'a tool call is there only with its call');
  assert.equal(view.tools.length + done.truncatedTools, 100);
});

test('the number of events that a trace may hold limits a record in the same way', () => {
  const { store } = made({ caps: { traceEvents: 10 } });
  const calls = Array.from({ length: 30 }, (_, index) => call(`c${index}`, { startedAt: known(START + index) }));
  const done = value(store.feed.record(input({ calls })));
  assert.equal(done.written, 10);
  assert.equal(done.truncatedCalls, 20);
  assert.equal(value(store.person.readTrace('t-session-1')).calls.length, 10);
});

test('a copy of a call that is stored takes its place even when the trace has no room for a new call, and nothing new is refused', () => {
  const { store } = made({ caps: { traceBytes: 20_000 } });
  const first = store.feed.record(input({ calls: Array.from({ length: 60 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), endedAt: index === 59 ? gap('not_finished') : known(START + index + 1) })) }));
  assert.ok(first.ok);
  const second = store.feed.record(input({ calls: [call('c59', { startedAt: known(START + 59), endedAt: known(START + 60) }), ...Array.from({ length: 40 }, (_, index) => call(`x${index}`, { startedAt: known(START + 100 + index) }))] }));
  assert.ok(second.ok, JSON.stringify(second));
  assert.ok(second.ok && second.value.updated === 1);
  assert.ok(second.ok && second.value.truncatedCalls >= 1);
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls.find(item => start(item) === START + 59)?.outcome, known('completed'));
  assert.deepEqual(store.feed.record(input({ calls: [call('c59', { startedAt: known(START + 59), endedAt: known(START + 60) })] })), wrote({ trace: 't-session-1', duplicates: 1 }));
});

test('the room of the updates of a record is taken before the room of its new calls, so that an update that grows is never refused', () => {
  const { store } = made({ caps: { traceBytes: 60_000 } });
  const running = (index: number, model: Known<string>) => call(`c${index}`, { startedAt: known(START + index), endedAt: gap('not_finished'), outcome: gap('not_finished'), model });
  const first = store.feed.record(input({ calls: Array.from({ length: 60 }, (_, index) => running(index, gap('not_in_feed'))) }));
  assert.ok(first.ok);
  // The running calls come again with a long model name each, which grows each line, and with new calls after them.
  const long = known('model.version.'.repeat(9));
  const second = store.feed.record(input({ calls: [...Array.from({ length: 60 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), endedAt: known(START + index + 1), model: long })), ...Array.from({ length: 80 }, (_, index) => call(`n${index}`, { startedAt: known(START + 100 + index) }))] }));
  assert.ok(second.ok, JSON.stringify(second));
  assert.ok(second.ok && second.value.updated === 60);
  assert.ok(factBytes(store, 't-session-1') <= 60_000);
});

test('a call that fits with only some of its tool calls is kept with the newest of them, and the others are counted', () => {
  const { store } = made({ caps: { traceBytes: 30_000 } });
  const done = value(store.feed.record(input({ calls: [call('c1')], tools: Array.from({ length: 200 }, () => tool({ call: 'c1' })) })));
  assert.ok(done.written > 10 && done.written < 201);
  assert.equal(done.truncatedTools, 201 - done.written);
  assert.equal(done.truncatedCalls, 0);
  assert.equal(value(store.person.readTrace('t-session-1')).tools.length, done.written - 1);
});

test('the detail of the store sets the size of a tool call line: a store at the full detail keeps room for the gap of a text that the importer did not give', () => {
  const { store } = made({ toolDetail: 'full', caps: { traceBytes: 40_000 } });
  const done = store.feed.record(input({ calls: [call('c1')], tools: Array.from({ length: 300 }, () => tool({ call: 'c1', name: 'Read', input: null, output: null })) }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.truncatedTools > 0);
  assert.ok(factBytes(store, 't-session-1') <= 40_000);
});

test('a tool call that is new for a call that is stored is written, and the tool calls that were stored are duplicates', () => {
  const { store } = made();
  assert.ok(store.feed.record(input({ calls: [call('c1')], tools: [tool({ call: 'c1' })] })).ok);
  assert.deepEqual(store.feed.record(input({ calls: [call('c1')], tools: [tool({ call: 'c1' }), tool({ call: 'c1' })] })), wrote({ trace: 't-session-1', written: 1, duplicates: 2 }));
  assert.deepEqual(store.feed.record(input({ calls: [], tools: [tool({ call: 'c1' }), tool({ call: 'c1' }), tool({ call: 'c1' })] })), wrote({ trace: 't-session-1', written: 1, duplicates: 2 }));
  assert.equal(value(store.person.readTrace('t-session-1')).tools.length, 3);
});

test('a reaction is possible on a trace that was filled by one record, and the room of it is kept', () => {
  const { store } = made({ caps: { traceBytes: 60_000 } });
  const calls = Array.from({ length: 200 }, (_, index) => call(`c${index}`, { startedAt: known(START + index) }));
  assert.ok(store.feed.record(input({ calls })).ok);
  const reacted = store.person.react({ trace: 't-session-1', call: 1, emoji: '☺️' });
  assert.ok(reacted.ok, JSON.stringify(reacted));
});

test('the events that a trace may hold are shared by the new tool calls of a call that is stored, and by nothing else: each takes one', () => {
  const { store } = made({ caps: { traceEvents: 6 } });
  assert.ok(store.feed.record(input({ calls: [call('c1')] })).ok);
  const done = value(store.feed.record(input({ calls: [call('c1')], tools: Array.from({ length: 20 }, () => tool({ call: 'c1' })) })));
  assert.equal(done.written, 5);
  assert.equal(done.truncatedTools, 15);
  assert.equal(value(store.person.readTrace('t-session-1')).tools.length, 5);
});

test('the new tool calls of a call that is stored are taken from the newest back: the ones that stay are the newest', () => {
  const { store } = made({ caps: { traceBytes: 12_000 } });
  assert.ok(store.feed.record(input({ calls: [call('c1')] })).ok);
  const tools = Array.from({ length: 100 }, (_, index) => tool({ call: 'c1', at: START + 10_000 + index }));
  const done = value(store.feed.record(input({ calls: [call('c1')], tools })));
  assert.ok(done.written > 5 && done.written < 100);
  const ats = value(store.person.readTrace('t-session-1')).tools.map(item => item.at);
  assert.deepEqual(ats, Array.from({ length: done.written }, (_, index) => START + 10_000 + 100 - done.written + index));
});

test('copies of calls that are stored and have not changed ask for no room: a log that comes again with new calls after it is written whole when the new calls fit', () => {
  const count = 200, extra = 50;
  const calls = (to: number) => Array.from({ length: to }, (_, index) => call(`c${index}`, { startedAt: known(START + index), endedAt: known(START + index + 1) }));
  const probe = made();
  assert.ok(probe.store.feed.record(input({ calls: calls(count) })).ok);
  const stored = factBytes(probe.store, 't-session-1');
  // The room that is left for the new calls is the room of `extra` of them and a little more, which is less than what a reserve for every copy would take.
  const target = Math.ceil(extra * 740) + 500;
  const cap = Math.ceil(((stored + target) * 16) / 15);
  const { store } = made({ caps: { traceBytes: cap } });
  assert.ok(store.feed.record(input({ calls: calls(count) })).ok);
  const done = value(store.feed.record(input({ calls: calls(count + extra) })));
  assert.equal(done.duplicates, count);
  assert.equal(done.truncatedCalls, 0, `the new calls fit: ${JSON.stringify(done)}`);
  assert.equal(done.written, extra);
});

test('the text that an update adds is reserved before the new calls take the room of the text file', () => {
  const { store } = made({ caps: { textBytes: 400_000 } });
  assert.ok(store.feed.record(input({ calls: [call('c0', { startedAt: known(START), endedAt: gap('not_finished'), outcome: gap('not_finished'), response: known('r') })] })).ok);
  const grown = call('c0', { startedAt: known(START), endedAt: known(START + 9), response: known(words(150_000, 0)) });
  const fresh = Array.from({ length: 10 }, (_, index) => call(`n${index}`, { startedAt: known(START + 100 + index), prompt: known(words(40_000, index + 1)), response: known('r') }));
  const done = store.feed.record(input({ calls: [grown, ...fresh] }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.updated === 1 && done.value.truncatedCalls > 0 && done.value.written > 0);
});

test('the text of a tool call at the full detail is costed: the tool calls that fit the text file are kept, and the rest are counted', () => {
  const { store } = made({ toolDetail: 'full', caps: { textBytes: 300_000 } });
  const tools = Array.from({ length: 100 }, (_, index) => tool({ call: 'c1', input: words(5_000, index), output: 'ok' }));
  const done = store.feed.record(input({ calls: [call('c1')], tools }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.truncatedTools > 0 && done.value.written > 10 && done.value.written < 101);
});

test('a trace whose tombstones were dropped, and that a record only changes in its header, keeps the notice for a record that writes', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  for (const session of ['sa', 'sb']) assert.ok(store.feed.record(input({ session, calls: [call('1'), call('2')] })).ok);
  store.person.deleteTrace('t-sa');
  assert.ok(store.feed.record(input({ session: 'sa', calls: [call('3')] })).ok);
  store.person.deleteTrace('t-sb');
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('3')], skippedLines: 4 })), wrote({ trace: 't-sa', duplicates: 1, skippedLines: 4, tombstoneLost: true }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('3'), call('4')], skippedLines: 4 })), wrote({ trace: 't-sa', written: 1, duplicates: 1, skippedLines: 4, tombstoneLost: true }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('3'), call('4')], skippedLines: 4 })), wrote({ trace: 't-sa', duplicates: 2, skippedLines: 4 }));
});
