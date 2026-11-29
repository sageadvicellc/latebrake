// Reactions, keystones, retention, and the person's other acts. A reaction is an event linked to one model call. A change or a removal adds a new event, and the latest counts. A reacted trace is pinned and expiry never removes it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { known } from '../src/known.js';
import { REACTION_MENU } from '../src/vocab.js';
import { call, DAY, input, made, recorded, START } from './store-support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};
const [GOOD, BAD, ANGRY, CONFUSED] = REACTION_MENU.map(item => item.emoji) as [string, string, string, string];

test('a reaction is an event in the trace, linked to one model call, with the emoji and the time and nothing else', () => {
  const { store, time } = made();
  const trace = recorded(store);
  time.advance(5000);
  const done = value(store.person.react({ trace, call: 1, emoji: GOOD }));
  assert.deepEqual(done, { trace, call: 1, emoji: GOOD, seq: 2, changed: true });
  const raw = value(store.person.rawLines(trace));
  const event = JSON.parse(raw.facts[raw.facts.length - 1] ?? '') as Record<string, unknown>;
  assert.deepEqual(Object.keys(event).sort(), ['at', 'call', 'emoji', 'kind', 'seq', 'v', 'write']);
  assert.equal(event['kind'], 'reaction');
  assert.equal(event['at'], START + 5000);
  assert.equal(event['emoji'], GOOD);
  const view = value(store.person.readTrace(trace));
  assert.deepEqual(view.calls[0]?.reaction, { emoji: GOOD, at: START + 5000 });
  assert.equal(view.calls[0]?.reactionEvents, 1);
});

test('all four emotions and any emoji of the full picker are accepted', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('a'), call('b'), call('c'), call('d'), call('e')] });
  const given = [GOOD, BAD, ANGRY, CONFUSED, '\u{1F680}'];
  given.forEach((emoji, index) => assert.equal(value(store.person.react({ trace, call: index + 1, emoji })).emoji, emoji));
  assert.deepEqual(value(store.person.readTrace(trace)).calls.map(item => item.reaction?.emoji), given);
});

test('a change adds a new event and the latest counts, and the same emoji again adds nothing', () => {
  const { store, time } = made();
  const trace = recorded(store);
  value(store.person.react({ trace, call: 1, emoji: GOOD }));
  time.advance(1000);
  assert.deepEqual(value(store.person.react({ trace, call: 1, emoji: GOOD })), { trace, call: 1, emoji: GOOD, seq: 2, changed: false });
  time.advance(1000);
  assert.equal(value(store.person.react({ trace, call: 1, emoji: BAD })).seq, 3);
  const view = value(store.person.readTrace(trace));
  assert.deepEqual(view.calls[0]?.reaction, { emoji: BAD, at: START + 2000 });
  assert.equal(view.calls[0]?.reactionEvents, 2);
  assert.equal(value(store.person.rawLines(trace)).facts.length, 4);
});

test('a removal adds a new event, the call reads as not reacted, and the trace stays pinned until the person unpins it', () => {
  const { store } = made();
  const trace = recorded(store);
  value(store.person.react({ trace, call: 1, emoji: GOOD }));
  assert.equal(value(store.person.removeReaction({ trace, call: 1 })).changed, true);
  assert.equal(value(store.person.removeReaction({ trace, call: 1 })).changed, false);
  const view = value(store.person.readTrace(trace));
  assert.equal(view.calls[0]?.reaction, null);
  assert.equal(view.calls[0]?.reactionEvents, 2);
  assert.equal(view.pinned, true);
  assert.equal(value(store.person.unpin(trace)).pinned, false);
  assert.equal(value(store.person.readTrace(trace)).pinned, false);
});

test('a reaction names a call of the trace: not a tool call, not a call that is not there, and not a bad emoji', () => {
  const { store } = made();
  const trace = recorded(store, { tools: [{ call: 'c1', category: 'read', name: null, input: null, output: null, at: null }] });
  assert.deepEqual(store.person.react({ trace, call: 2, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'call' });
  assert.deepEqual(store.person.react({ trace, call: 9, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'call' });
  assert.deepEqual(store.person.react({ trace, call: 0, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'call' });
  assert.deepEqual(store.person.react({ trace, call: 1.5, emoji: GOOD } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'call' });
  for (const emoji of ['', 'good', 'ab', '<b>', 5, null, undefined]) assert.deepEqual(store.person.react({ trace, call: 1, emoji } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'emoji' }, String(emoji));
  assert.deepEqual(store.person.react({ trace: 't-nothing', call: 1, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(store.person.react({ trace: 'bad id', call: 1, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'trace' });
  assert.deepEqual(store.person.react(null as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'request' });
  assert.deepEqual(store.person.react({ trace, call: 1, emoji: GOOD, note: 'why' } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'request' });
  assert.deepEqual(value(store.person.readTrace(trace)).calls[0]?.reactionEvents, 0);
});

test('the emoji of the picker is stored in one form, so the same face counts once', () => {
  const { store } = made();
  const trace = recorded(store);
  value(store.person.react({ trace, call: 1, emoji: '☺' }));
  assert.equal(value(store.person.react({ trace, call: 1, emoji: '☺️' })).changed, false);
  assert.equal(value(store.person.readTrace(trace)).calls[0]?.reaction?.emoji, '☺️');
});

test('a reaction on a trace that grows later is on the same call, and new calls keep their own place', () => {
  const { store } = made();
  const trace = recorded(store);
  value(store.person.react({ trace, call: 1, emoji: GOOD }));
  store.feed.record(input({ calls: [call('c1'), call('c2')] }));
  const view = value(store.person.readTrace(trace));
  assert.deepEqual(view.calls.map(item => [item.call, item.reaction?.emoji ?? null]), [[1, GOOD], [3, null]]);
});

test('expiry removes a trace that is older than the retention period, by its last event, and keeps the others', () => {
  const { store, time } = made();
  recorded(store, { session: 'old', calls: [call('c1', { endedAt: known(START) })] });
  recorded(store, { session: 'mid', calls: [call('c1', { endedAt: known(START + 10 * DAY) })] });
  recorded(store, { session: 'new', calls: [call('c1', { endedAt: known(START + 29 * DAY) })] });
  time.set(START + 31 * DAY);
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.deepEqual(value(store.person.listTraces({})).traces.map(item => item.trace), ['t-new', 't-mid']);
  time.set(START + 40 * DAY + 1);
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.deepEqual(store.expire(), { removed: 0 });
});

test('a trace that is exactly as old as the period stays, and one a moment older goes', () => {
  const { store, time } = made();
  recorded(store, { calls: [call('c1', { endedAt: known(START) })] });
  time.set(START + 30 * DAY);
  assert.deepEqual(store.expire(), { removed: 0 });
  time.set(START + 30 * DAY + 1);
  assert.deepEqual(store.expire(), { removed: 1 });
});

test('a reacted trace is pinned, and expiry never removes it, at any age', () => {
  const { store, time } = made();
  const trace = recorded(store, { calls: [call('c1', { endedAt: known(START) })] });
  recorded(store, { session: 'plain', calls: [call('c1', { endedAt: known(START) })] });
  value(store.person.react({ trace, call: 1, emoji: BAD }));
  assert.equal(value(store.person.readTrace(trace)).pinned, true);
  time.set(START + 400 * DAY);
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.equal(store.person.readTrace(trace).ok, true);
  assert.deepEqual(value(store.person.listKeystones({})).traces.map(item => item.trace), [trace]);
  value(store.person.unpin(trace));
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.equal(store.person.readTrace(trace).ok, false);
});

test('a pinned trace keeps its facts and its text', () => {
  const { store, time } = made();
  const trace = recorded(store, { calls: [call('c1', { endedAt: known(START) })] });
  value(store.person.react({ trace, call: 1, emoji: CONFUSED }));
  time.set(START + 365 * DAY);
  store.expire();
  assert.equal(value(store.person.readText(trace, {})).texts.length, 2);
  assert.equal(value(store.person.readTrace(trace)).calls.length, 1);
});

test('retention is 30 days by default, set from 1 to 365, and a value outside the range is refused and changes nothing', () => {
  const { store } = made();
  assert.equal(store.person.settings().retentionDays, 30);
  assert.deepEqual(store.person.setRetention(1), { ok: true, value: { retentionDays: 1 } });
  assert.deepEqual(store.person.setRetention(365), { ok: true, value: { retentionDays: 365 } });
  for (const bad of [0, 366, -3, 2.5, '30', null, undefined, Number.NaN]) assert.deepEqual(store.person.setRetention(bad as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'retention' }, String(bad));
  assert.equal(store.person.settings().retentionDays, 365);
});

test('a retention that is set purges nothing by itself, and the next expiry uses the new period', () => {
  const { store, time } = made();
  recorded(store, { calls: [call('c1', { endedAt: known(START) })] });
  time.set(START + 5 * DAY);
  store.person.setRetention(3);
  assert.equal(store.person.readTrace('t-session-1').ok, true);
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.equal(store.person.readTrace('t-session-1').ok, false);
});

test('a store made with a retention outside the range is refused when it is made', () => {
  assert.throws(() => made({ retentionDays: 0 }), TypeError);
  assert.throws(() => made({ retentionDays: 400 }), TypeError);
  assert.equal(made({ retentionDays: 90 }).store.person.settings().retentionDays, 90);
});

test('the keystone caps refuse a reaction that would pass them, and a pinned trace that already is one is not counted twice', () => {
  const { store } = made({ caps: { keystones: 2 } });
  const first = recorded(store, { session: 's1' }), second = recorded(store, { session: 's2' }), third = recorded(store, { session: 's3' });
  value(store.person.react({ trace: first, call: 1, emoji: GOOD }));
  value(store.person.react({ trace: second, call: 1, emoji: GOOD }));
  assert.deepEqual(store.person.react({ trace: third, call: 1, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'keystones' });
  assert.equal(value(store.person.react({ trace: first, call: 1, emoji: BAD })).changed, true, 'a trace that is pinned already may change its reaction');
  assert.equal(value(store.person.readTrace(third)).pinned, false);
  assert.equal(value(store.person.readTrace(third)).calls[0]?.reactionEvents, 0);
  const bytes = made({ caps: { keystoneBytes: 100 } });
  const trace = recorded(bytes.store);
  assert.deepEqual(bytes.store.person.react({ trace, call: 1, emoji: GOOD }), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'keystone_bytes' });
});

test('keystones are listed by emoji, run, and session, with the latest reaction of each call', () => {
  const { store } = made();
  const a = recorded(store, { session: 'sa', run: 'run-1', calls: [call('c1'), call('c2')] });
  const b = recorded(store, { session: 'sb', run: 'run-2' });
  recorded(store, { session: 'sc', run: 'run-1' });
  value(store.person.react({ trace: a, call: 1, emoji: GOOD }));
  value(store.person.react({ trace: a, call: 2, emoji: BAD }));
  value(store.person.react({ trace: b, call: 1, emoji: BAD }));
  const names = (query: object) => value(store.person.listKeystones(query as never)).traces.map(item => item.trace).sort();
  assert.deepEqual(names({}), ['t-sa', 't-sb']);
  assert.deepEqual(names({ emoji: BAD }), ['t-sa', 't-sb']);
  assert.deepEqual(names({ emoji: GOOD }), ['t-sa']);
  assert.deepEqual(names({ run: 'run-2' }), ['t-sb']);
  assert.deepEqual(names({ session: 'sa' }), ['t-sa']);
  assert.deepEqual(names({ emoji: ANGRY }), []);
  value(store.person.react({ trace: a, call: 1, emoji: ANGRY }));
  assert.deepEqual(names({ emoji: GOOD }), []);
  const listed = value(store.person.listKeystones({})).traces.find(item => item.trace === 't-sa');
  assert.deepEqual(listed?.reactions, [{ call: 1, emoji: ANGRY, at: START }, { call: 2, emoji: BAD, at: START }]);
  assert.deepEqual(store.person.listKeystones({ emoji: 'good' } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'emoji' });
});

test('the person can delete the text of one trace or of all, and the facts stay', () => {
  const { store } = made();
  const a = recorded(store, { session: 'sa' });
  const b = recorded(store, { session: 'sb' });
  assert.deepEqual(value(store.person.deleteText(a)), { traces: 1 });
  assert.deepEqual(value(store.person.readText(a, {})), { trace: a, deleted: true, texts: [] });
  assert.equal(value(store.person.readText(b, {})).texts.length, 2);
  const view = value(store.person.readTrace(a));
  assert.deepEqual(view.calls[0]?.prompt, { known: false, gap: 'text_deleted' });
  assert.deepEqual(view.calls[0]?.response, { known: false, gap: 'text_deleted' });
  assert.deepEqual(view.calls[0]?.model, known('test-model'));
  assert.deepEqual(value(store.person.deleteText(undefined)), { traces: 1 });
  assert.equal(value(store.person.status()).textDeletedTraces, 2);
  assert.equal(value(store.person.status()).textBytes, 0);
  assert.deepEqual(value(store.person.rawLines(a)).text, []);
  assert.deepEqual(store.person.deleteText('t-missing'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
});

test('a trace whose text was deleted takes no new text, and says so in the gap', () => {
  const { store } = made();
  const trace = recorded(store);
  value(store.person.deleteText(trace));
  store.feed.record(input({ calls: [call('c1'), call('c2')] }));
  assert.deepEqual(value(store.person.readText(trace, {})).texts, []);
  assert.deepEqual(value(store.person.readTrace(trace)).calls[1]?.prompt, { known: false, gap: 'text_deleted' });
});

test('the person can delete one trace, and clear every trace, keystones included', () => {
  const { store } = made();
  const a = recorded(store, { session: 'sa' });
  const b = recorded(store, { session: 'sb' });
  recorded(store, { session: 'sc' });
  value(store.person.react({ trace: b, call: 1, emoji: GOOD }));
  assert.deepEqual(value(store.person.deleteTrace(a)), { removed: 1 });
  assert.deepEqual(store.person.deleteTrace(a), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(value(store.person.deleteTrace(b)), { removed: 1 });
  assert.deepEqual(value(store.person.listKeystones({})).traces, []);
  recorded(store, { session: 'sd' });
  assert.deepEqual(value(store.person.clear()), { removed: 2 });
  assert.deepEqual(value(store.person.listTraces({})).traces, []);
  assert.equal(value(store.person.status()).bytes, 0);
});

test('the settings are changed by the person, each in its own word, and a bad value changes nothing', () => {
  const { store } = made();
  assert.deepEqual(store.person.setToolDetail('names'), { ok: true, value: { toolDetail: 'names' } });
  assert.deepEqual(store.person.setCaptureText(false), { ok: true, value: { captureText: false } });
  assert.deepEqual(store.person.setEnabled(false), { ok: true, value: { enabled: false } });
  assert.deepEqual(store.person.settings(), { enabled: false, retentionDays: 30, toolDetail: 'names', captureText: false });
  assert.deepEqual(store.person.setToolDetail('everything' as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'detail' });
  assert.deepEqual(store.person.setCaptureText('yes' as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'setting' });
  assert.deepEqual(store.person.setEnabled(1 as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'setting' });
  assert.equal(store.person.settings().toolDetail, 'names');
});
