// The readers that every importer uses: own properties only, lines read one at a time, and a gap with a reason for every figure that is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOST_LINE, RECORD_BYTE_BUDGET, callLineBytes, checkLog, count, epochMs, isoMs, jsonLines, limitRecord, toolLineBytes, modelName, own, readOptions, timeFrom } from '../src/feed-read.js';
import { gap, known } from '../src/known.js';
import { START, call, input, made, tool } from './store-support.js';
import { eventLine, lineBytes } from '../src/trace-state.js';
import type { ToolInput } from '../src/feed.js';

test('own reads a key that the record has, and never one that it inherits', () => {
  const record = JSON.parse('{"a":1,"__proto__":{"b":2}}') as Record<string, unknown>;
  assert.equal(own(record, 'a'), 1);
  assert.equal(own(record, 'b'), undefined);
  assert.equal(own(record, 'constructor'), undefined);
  assert.equal(own(record, 'toString'), undefined);
  assert.equal(own(undefined, 'a'), undefined);
});

test('lines are read one at a time, a blank line is nothing, and each bad line is counted and left as a lost line in its place', () => {
  const result = jsonLines('{"a":1}\n\n   \nnot json\n[1,2]\n"text"\n{"b":2}\n{"c"');
  assert.deepEqual(result.records, [{ a: 1 }, LOST_LINE, LOST_LINE, LOST_LINE, { b: 2 }, LOST_LINE]);
  assert.equal(result.malformed, 4);
});

test('a time is an ISO time with a zone, and nothing else', () => {
  assert.equal(isoMs('2026-11-20T10:00:01.100Z'), Date.UTC(2026, 10, 20, 10, 0, 1, 100));
  assert.equal(isoMs('2026-11-20T10:00:01+02:00'), Date.UTC(2026, 10, 20, 8, 0, 1));
  for (const bad of ['2026-11-20', '2026-11-20T10:00:01', 'yesterday', '2026-13-45T10:00:01Z', 5, null, undefined]) assert.equal(isoMs(bad), undefined, String(bad));
  assert.equal(epochMs(1700000000000), 1700000000000);
  for (const bad of [-1, 1.5, Number.NaN, '5', null]) assert.equal(epochMs(bad), undefined, String(bad));
});

test('a missing time is not in the feed, and a time that is not a time is malformed', () => {
  assert.deepEqual(timeFrom(undefined, isoMs), gap('not_in_feed'));
  assert.deepEqual(timeFrom(null, isoMs), gap('not_in_feed'));
  assert.deepEqual(timeFrom('soon', isoMs), gap('malformed'));
  assert.deepEqual(timeFrom('2026-11-20T10:00:01Z', isoMs), known(Date.UTC(2026, 10, 20, 10, 0, 1)));
});

test('a count tells apart a record that is missing, a key that is missing, and a value that is wrong', () => {
  assert.deepEqual(count(undefined, 'n'), gap('not_in_feed'));
  assert.deepEqual(count({}, 'n'), gap('not_reported'));
  assert.deepEqual(count({ n: null }, 'n'), gap('not_reported'));
  for (const bad of [-1, 1.5, '4', Number.NaN, {}, [], true]) assert.deepEqual(count({ n: bad }, 'n'), gap('malformed'), JSON.stringify(bad));
  assert.deepEqual(count({ n: 0 }, 'n'), known(0));
  assert.deepEqual(count({ n: 12 }, 'n'), known(12));
});

test('a model name is plain, and a name that holds a secret shape or other text is malformed', () => {
  assert.deepEqual(modelName('claude-haiku-5-5'), known('claude-haiku-5-5'));
  assert.deepEqual(modelName('local/gpt-oss-20b'), known('local/gpt-oss-20b'));
  assert.deepEqual(modelName(undefined), gap('not_in_feed'));
  for (const bad of ['<synthetic>', '', 'a b', 'x'.repeat(129), `sk-${'a'.repeat(24)}`, 'Ab1'.repeat(11), 5, {}]) assert.deepEqual(modelName(bad), gap('malformed'), String(bad));
});

test('the options read as the safe choice: categories, and text on', () => {
  assert.deepEqual(readOptions(undefined), { toolDetail: 'categories', captureText: true });
  assert.deepEqual(readOptions({ toolDetail: 'full', captureText: false }), { toolDetail: 'full', captureText: false });
  assert.deepEqual(readOptions({ toolDetail: 'everything' as unknown as 'full' }), { toolDetail: 'categories', captureText: true });
  assert.deepEqual(readOptions(5 as unknown as undefined), { toolDetail: 'categories', captureText: true });
});

test('a log must be text within the size cap', () => {
  assert.deepEqual(checkLog('x'), { ok: true, text: 'x' });
  assert.deepEqual(checkLog(null), { ok: false, reason: 'request' });
  assert.deepEqual(checkLog('x'.repeat(64 * 1024 * 1024 + 1)), { ok: false, reason: 'too_large' });
});

test('a line over the line cap is a lost line in its place in the list, and is counted', () => {
  const result = jsonLines(`{"a":1}\n{"b":"${'x'.repeat(5 * 1024 * 1024)}"}\n{"c":3}`);
  assert.deepEqual(result.records, [{ a: 1 }, LOST_LINE, { c: 3 }]);
  assert.equal(result.malformed, 1);
});

test('the limit of a record keeps the newest calls and the newest tool calls, and counts what it left out', () => {
  const calls = Array.from({ length: 10_002 }, (_, index) => call(`c${index}`, { prompt: gap('not_in_feed'), response: gap('not_in_feed') }));
  const tools = [tool({ call: 'c0' }), tool({ call: null }), tool({ call: 'c5000' }), tool({ call: 'c10001' })];
  const kept = limitRecord(calls, tools);
  // The newest calls that the count allows are 10,000, and the byte budget of a trace holds fewer of these.
  assert.ok(kept.calls.length <= 10_000);
  assert.equal(kept.calls.at(-1)?.key, 'c10001');
  assert.equal(kept.truncatedCalls, calls.length - kept.calls.length);
  assert.ok(kept.tools.every(item => item.call !== 'c0'));
  assert.deepEqual(kept.tools.at(-1), tools[3]);
  const few = limitRecord(calls.slice(0, 5), [tool({ call: 'c0' }), tool({ call: null }), tool({ call: 'zz' })]);
  assert.deepEqual([few.calls.length, few.tools.length, few.truncatedCalls, few.truncatedTools], [5, 2, 0, 1]);
  const many = limitRecord([call('c')], Array.from({ length: 100_003 }, (_, index) => tool({ call: index === 0 ? 'c' : null, input: null, output: null, name: null })));
  assert.ok(many.tools.length <= 100_000);
  assert.equal(many.truncatedTools, 100_003 - many.tools.length);
  assert.deepEqual(limitRecord([], []), { calls: [], tools: [], truncatedCalls: 0, truncatedTools: 0 });
});

test('a time is kept only inside the range of the store: from 0 to the last moment of year 9999', () => {
  assert.equal(isoMs('9999-12-31T23:59:59.999Z'), 253_402_300_799_999);
  assert.equal(isoMs('0001-01-01T00:00:00Z'), undefined);
  assert.equal(isoMs('1969-12-31T23:59:59Z'), undefined);
  assert.equal(isoMs('1970-01-01T00:00:00Z'), 0);
  assert.equal(epochMs(253_402_300_799_999), 253_402_300_799_999);
  for (const bad of [253_402_300_800_000, 9e15, Number.MAX_SAFE_INTEGER]) assert.equal(epochMs(bad), undefined, String(bad));
});

test('a model name that the redaction pass would change is malformed: an email, a home path, a token', () => {
  for (const bad of ['me@example.invalid', 'local:/home/fixture-owner/m.gguf', 'C:\\Users\\fixture-owner\\m']) assert.deepEqual(modelName(bad), gap('malformed'), bad);
  assert.deepEqual(modelName('local/gpt-oss-20b'), known('local/gpt-oss-20b'));
});

test('the lines past the most that an importer reads are counted, and each is a lost line', () => {
  const text = Array.from({ length: 2_000_003 }, () => '{"a":1}').join('\n');
  const result = jsonLines(text);
  assert.equal(result.malformed, 3);
  assert.equal(result.records.length, 2_000_003);
  assert.deepEqual(result.records.slice(-4), [{ a: 1 }, LOST_LINE, LOST_LINE, LOST_LINE]);
});

test('a model name with a home folder inside it, after a word, is malformed', () => {
  for (const bad of ['x/Users/bob/y', 'local/home/bob/m.gguf', 'a\\Users\\bob\\m']) assert.deepEqual(modelName(bad), gap('malformed'), bad);
  assert.deepEqual(modelName('org/users-model'), known('org/users-model'));
});

const fits = (kept: ReturnType<typeof limitRecord>): number => kept.calls.reduce((sum, item) => sum + callLineBytes(item), 0) + kept.tools.reduce((sum, item) => sum + toolLineBytes(item), 0);

test('a record of 100,001 tool calls is cut to the newest that fit a trace, counted, and written, and the store does not refuse it', () => {
  const tools = Array.from({ length: 100_001 }, (_, index) => tool({ call: 'c1', name: null, input: null, output: null, at: START + index }));
  const kept = limitRecord([call('c1')], tools);
  assert.ok(kept.tools.length > 0 && kept.tools.length < 100_000);
  assert.equal(kept.truncatedTools, 100_001 - kept.tools.length);
  assert.equal(kept.truncatedCalls, 0);
  assert.equal(kept.tools.at(-1), tools.at(-1));
  assert.equal(kept.tools.includes(tools[0] as ToolInput), false);
  assert.ok(fits(kept) <= RECORD_BYTE_BUDGET);
  const { store } = made();
  const done = store.feed.record(input({ calls: kept.calls, tools: kept.tools, truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.ok && done.value.written, 1 + kept.tools.length);
  const trace = store.person.listTraces({});
  assert.ok(trace.ok && trace.value.traces.length === 1);
});

test('a log of 9,000 calls with tool calls is cut to its newest window, counted, and written, and the store does not refuse it', () => {
  const calls = Array.from({ length: 9_000 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), endedAt: known(START + index + 1) }));
  const tools = calls.flatMap(item => [tool({ call: item.key, name: null, input: null, output: null }), tool({ call: item.key, name: null, input: null, output: null }), tool({ call: item.key, name: null, input: null, output: null })]);
  const kept = limitRecord(calls, tools);
  assert.ok(kept.calls.length > 1_000 && kept.calls.length < 9_000);
  assert.equal(kept.calls.at(-1)?.key, 'c8999');
  assert.equal(kept.truncatedCalls, 9_000 - kept.calls.length);
  assert.equal(kept.tools.length, kept.calls.length * 3);
  assert.equal(kept.truncatedTools, tools.length - kept.tools.length);
  const first = kept.calls[0]?.key as string;
  assert.ok(kept.tools.every(item => Number((item.call as string).slice(1)) >= Number(first.slice(1))));
  assert.ok(fits(kept) <= RECORD_BYTE_BUDGET);
  const { store } = made();
  const done = store.feed.record(input({ calls: kept.calls, tools: kept.tools, truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.ok && done.value.written, kept.calls.length + kept.tools.length);
});

test('a log that fits the budget is kept whole, and a log of tool calls with no call takes what the calls leave', () => {
  const calls = Array.from({ length: 500 }, (_, index) => call(`c${index}`));
  const tools = [...calls.map(item => tool({ call: item.key })), ...Array.from({ length: 50_000 }, () => tool({ call: null, name: null, input: null, output: null }))];
  const kept = limitRecord(calls, tools);
  assert.equal(kept.calls.length, 500);
  assert.equal(kept.tools.filter(item => item.call !== null).length, 500);
  assert.ok(kept.tools.length < tools.length);
  assert.equal(kept.truncatedTools, tools.length - kept.tools.length);
  assert.ok(fits(kept) <= RECORD_BYTE_BUDGET);
  const small = limitRecord(calls.slice(0, 3), tools.slice(0, 3));
  assert.deepEqual([small.calls.length, small.tools.length, small.truncatedCalls, small.truncatedTools], [3, 3, 0, 0]);
});

test('the budget of a record is the cap of a trace less 2 KiB for its header and 16 KiB of slack, and a window never takes more', () => {
  assert.equal(RECORD_BYTE_BUDGET, 8 * 1024 * 1024 - 2048 - 16 * 1024);
  const calls = Array.from({ length: 10_000 }, (_, index) => call(`c${index}`));
  const kept = limitRecord(calls, calls.map(item => tool({ call: item.key, name: null, input: null, output: null })));
  assert.ok(kept.truncatedCalls > 0);
  assert.ok(fits(kept) <= 8 * 1024 * 1024 - 2048 - 16 * 1024);
  assert.ok(fits(kept) > 8 * 1024 * 1024 - 2048 - 16 * 1024 - 2_000, 'and it takes what there is');
});

test('a call that is listed twice with the same key has its tool calls counted and kept once', () => {
  const twice = [call('a'), call('a')];
  const tools = [tool({ call: 'a', name: null, input: null, output: null }), tool({ call: 'a', name: null, input: null, output: null })];
  const kept = limitRecord(twice, tools);
  assert.equal(kept.calls.length, 2);
  assert.equal(kept.tools.length, 2);
  // The tool calls of the key are taken with the newest call of that key only: a budget that holds one call and two tool calls holds the second call of the key, not both.
  const many = Array.from({ length: 40_000 }, () => tool({ call: 'a', name: null, input: null, output: null }));
  const limited = limitRecord(twice, many);
  assert.ok(limited.tools.length > 0 && limited.tools.length < 40_000);
  assert.ok(fits(limited) <= RECORD_BYTE_BUDGET);
});

test('the calls that are kept are the newest ones, one after another: a call that does not fit ends the window, and an older call that is small is not taken after it', () => {
  const calls = [call('old'), call('big'), call('new')];
  const tools = [...Array.from({ length: 40_000 }, () => tool({ call: 'big', name: null, input: null, output: null }))];
  const kept = limitRecord(calls, tools);
  assert.deepEqual(kept.calls.map(item => item.key), ['new']);
  assert.equal(kept.tools.length, 0);
  assert.equal(kept.truncatedCalls, 2);
  assert.equal(kept.truncatedTools, 40_000);
});

test('the estimate of a line is never less than the line: a call and a tool call with counts of three digits, and the largest times', () => {
  const k = (value: unknown) => ({ known: true, value });
  const mark = k({ bytes: 262_144, cut: true });
  const redactions = { homePath: 999, email: 999, phone: 999, token: 999 };
  const full = call('c', { startedAt: known(253_402_300_799_999), endedAt: known(253_402_300_799_999), firstOutputAt: 253_402_300_799_999, reasoningChars: 999_999, prompt: known('x'.repeat(300_000)), response: known('y'.repeat(300_000)), tokens: { input: known(999_999_999), output: known(999_999_999), cacheRead: known(999_999_999), cacheWrite: known(999_999_999), reasoning: known(999_999_999) } });
  const event = { kind: 'call', seq: 200_000, write: 'f'.repeat(32), at: 253_402_300_799_999, model: full.model, tokens: full.tokens, startedAt: full.startedAt, endedAt: full.endedAt, firstOutputAt: full.firstOutputAt, outcome: full.outcome, prompt: mark, response: mark, reasoningChars: full.reasoningChars, redactions } as never;
  assert.ok(callLineBytes(full) >= lineBytes(eventLine(event)), `${callLineBytes(full)} < ${lineBytes(eventLine(event))}`);
  const withText = tool({ name: 'Read', input: 'x'.repeat(300_000), output: 'y' });
  const toolEvent = { kind: 'tool', seq: 200_000, write: 'f'.repeat(32), at: 253_402_300_799_999, call: 199_999, category: 'read', name: 'Read', input: mark, output: k({ bytes: 1, cut: false }), redactions } as never;
  assert.ok(toolLineBytes(withText) >= lineBytes(eventLine(toolEvent)), `${toolLineBytes(withText)} < ${lineBytes(eventLine(toolEvent))}`);
});

test('the estimate of a tool call line follows the detail of the store: no name at categories, the name at names, and a gap for a missing text at full', () => {
  const bare = tool({ name: 'Read', input: null, output: null });
  assert.ok(toolLineBytes(bare, 'categories') < toolLineBytes(bare, 'names'));
  assert.ok(toolLineBytes(bare, 'names') < toolLineBytes(bare, 'full'));
  const texts = tool({ name: 'Read', input: 'aaa', output: 'bbb' });
  assert.equal(toolLineBytes(texts, 'categories'), toolLineBytes(tool({ name: null, input: null, output: null }), 'categories'));
  assert.ok(toolLineBytes(texts, 'full') > toolLineBytes(texts, 'names'));
});

test('a call that is listed twice with the same key has its tool calls taken once: the tool calls that fill most of the budget are kept for both calls', () => {
  const twice = [call('a'), call('a')];
  const tools = Array.from({ length: 30_000 }, () => tool({ call: 'a', name: null, input: null, output: null }));
  const kept = limitRecord(twice, tools);
  assert.equal(kept.calls.length, 2);
  assert.equal(kept.tools.length, 30_000);
  assert.equal(kept.truncatedCalls + kept.truncatedTools, 0);
});
