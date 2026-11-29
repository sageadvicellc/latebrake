// The writer of the store: a feed gives one record (the ids, the route, the feeds, the calls, and the tool calls of one session), and the store writes a trace. Every string passes the redaction pass. The person's settings
// cut the record back. A call that is written twice is one call. A record that does not fit is refused whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gap, known } from '../src/known.js';
import { redact } from '../src/redact.js';
import { call, DAY, input, made, recorded, START, tool, wrote } from './store-support.js';
import { MAX_STORE_BYTES } from '../src/vocab.js';
import { DEFAULT_CAPS, createTraceStore } from '../src/store.js';
import { eventLine, lineBytes, type ToolEvent } from '../src/trace-state.js';

const lines = (store: ReturnType<typeof made>['store'], trace: string) => {
  const raw = store.person.rawLines(trace);
  assert.ok(raw.ok);
  return { facts: raw.value.facts.map(line => JSON.parse(line) as Record<string, unknown>), text: raw.value.text.map(line => JSON.parse(line) as Record<string, unknown>) };
};

test('a record writes one trace for the session, named by the session, with the ids, the route, and the feeds in its header', () => {
  const { store } = made();
  const result = store.feed.record(input({ feeds: ['engine-log', 'codex-stream'] }));
  assert.deepEqual(result, wrote({ trace: 't-session-1', written: 1, duplicates: 0, off: false }));
  const { facts } = lines(store, 't-session-1');
  assert.deepEqual(facts[0], { format: 'bowerloom/trace/v1', id: 't-session-1', engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: ['engine-log', 'codex-stream'], skippedLines: 0, truncatedCalls: 0, truncatedTools: 0, createdAt: Date.parse('2026-11-25T00:00:00.000Z') });
});

test('a call is one event with its facts, and its text is in the text file and nowhere in the facts', () => {
  const { store } = made();
  const trace = recorded(store);
  const { facts, text } = lines(store, trace);
  assert.equal(facts.length, 2);
  const event = facts[1] as Record<string, unknown>;
  assert.equal(event['v'], 1);
  assert.equal(event['seq'], 1);
  assert.equal(event['kind'], 'call');
  assert.match(String(event['write']), /^[0-9a-f]{32}$/);
  assert.equal(event['at'], Date.parse('2026-11-25T00:00:03.000Z'));
  assert.deepEqual(event['model'], { known: true, value: 'test-model' });
  assert.deepEqual(event['prompt'], { known: true, value: { bytes: 5, cut: false } });
  assert.deepEqual(event['response'], { known: true, value: { bytes: 5, cut: false } });
  assert.deepEqual(event['redactions'], { homePath: 0, email: 0, phone: 0, token: 0 });
  assert.equal(JSON.stringify(facts).includes('hello'), false);
  assert.equal(JSON.stringify(facts).includes('world'), false);
  assert.deepEqual(text.map(line => [line['seq'], line['event'], line['role'], line['text'], line['cut'], line['redactions']]), [[1, 1, 'prompt', 'hello', false, 0], [2, 1, 'reply', 'world', false, 0]]);
});

test('no total and no rate is ever written: the stored lines hold the counts and the times only', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1'), call('c2')] });
  const raw = store.person.rawLines(trace);
  assert.ok(raw.ok);
  const all = [...raw.value.facts, ...raw.value.text].join('\n');
  for (const word of ['tokensPerSecond', 'tokens_per_second', 'totals', 'total', 'rate', 'perSecond']) assert.equal(all.includes(word), false, word);
});

test('the same call written twice is one call, and the second record reports a duplicate and writes nothing', () => {
  const { store } = made();
  recorded(store);
  const again = store.feed.record(input());
  assert.deepEqual(again, wrote({ trace: 't-session-1', written: 0, duplicates: 1, off: false }));
  const { facts, text } = lines(store, 't-session-1');
  assert.equal(facts.length, 2);
  assert.equal(text.length, 2);
});

test('the engine key of a call is never stored, only a hash of it', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('engine-own-id-12345')] });
  const raw = store.person.rawLines(trace);
  assert.ok(raw.ok);
  assert.equal([...raw.value.facts, ...raw.value.text].join('\n').includes('engine-own-id-12345'), false);
});

test('a later record of the same session adds new calls and keeps the old ones, in order, with the next sequence numbers', () => {
  const { store } = made();
  recorded(store);
  const result = store.feed.record(input({ calls: [call('c1'), call('c2')], feeds: ['engine-log', 'codex-stream'] }));
  assert.deepEqual(result, wrote({ trace: 't-session-1', written: 1, duplicates: 1, off: false }));
  const { facts } = lines(store, 't-session-1');
  assert.deepEqual(facts.slice(1).map(event => event['seq']), [1, 2]);
  const trace = store.person.readTrace('t-session-1');
  assert.ok(trace.ok);
  assert.deepEqual(trace.value.feeds, ['engine-log', 'codex-stream']);
});

test('a record that names a session with other ids than its trace is refused, and nothing is written', () => {
  const { store } = made();
  recorded(store);
  for (const over of [{ engine: 'codex' }, { harness: 'other-harness' }, { run: 'run-2' }]) {
    assert.deepEqual(store.feed.record(input({ ...over, calls: [call('c9')] })), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'mismatch' });
  }
  assert.equal(lines(store, 't-session-1').facts.length, 2);
});

test('text passes the redaction pass before it is written, and the count of each kind is recorded with the call', () => {
  const { store } = made();
  const prompt = 'Read /Users/someone-else/notes.txt, mail pasted.contact@example.invalid, call +1 (555) 010-0199';
  const response = `Key ${'sk-'}${'q'.repeat(24)} was in /home/another/x`;
  const trace = recorded(store, { calls: [call('c1', { prompt: known(prompt), response: known(response) })] });
  const { facts, text } = lines(store, trace);
  assert.equal(text[0]?.['text'], 'Read ~/notes.txt, mail [redacted], call [redacted]');
  assert.equal(text[1]?.['text'], 'Key [redacted] was in ~/x');
  assert.equal(text[0]?.['redactions'], 3);
  assert.equal(text[1]?.['redactions'], 2);
  assert.deepEqual(facts[1]?.['redactions'], { homePath: 2, email: 1, phone: 1, token: 1 });
  const raw = JSON.stringify([facts, text]);
  for (const leaked of ['someone-else', 'pasted.contact', '555', 'qqqq', 'another']) assert.equal(raw.includes(leaked), false, leaked);
});

test('the home folders of this computer are hidden too', () => {
  const { store } = made({ homes: ['/Volumes/Data/the-owner'] });
  const trace = recorded(store, { calls: [call('c1', { prompt: known('see /Volumes/Data/the-owner/work') })] });
  assert.equal(lines(store, trace).text[0]?.['text'], 'see ~/work');
});

test('a text over the cap is cut on a character edge and marked cut, after the redaction, so a token at the cut is gone whole', () => {
  const { store } = made();
  const token = `ghp_${'a1B2'.repeat(9)}`;
  const long = `${'ab '.repeat(Math.floor((256 * 1024 - 10) / 3))} ${token} tail`;
  const trace = recorded(store, { calls: [call('c1', { prompt: known(long), response: known(`${'\u{1F62B}'.repeat(70_000)}`) })] });
  const { facts, text } = lines(store, trace);
  const prompt = String(text[0]?.['text']);
  assert.equal(text[0]?.['cut'], true);
  assert.ok(Buffer.byteLength(prompt) <= 256 * 1024);
  assert.equal(prompt.includes('ghp_'), false);
  const reply = String(text[1]?.['text']);
  assert.equal(text[1]?.['cut'], true);
  assert.ok(Buffer.byteLength(reply) <= 256 * 1024);
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])/.test(reply), false, 'no lone surrogate at the cut');
  assert.deepEqual(facts[1]?.['prompt'], { known: true, value: { bytes: Buffer.byteLength(prompt), cut: true } });
});

test('a gap in the input stays a gap with its reason, and an empty reply is written as a real empty text', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1', { prompt: gap('not_in_feed'), response: known(''), model: gap('malformed'), outcome: gap('not_in_feed'), endedAt: gap('not_finished') })] });
  const { facts, text } = lines(store, trace);
  assert.deepEqual(facts[1]?.['prompt'], { known: false, gap: 'not_in_feed' });
  assert.deepEqual(facts[1]?.['response'], { known: true, value: { bytes: 0, cut: false } });
  assert.deepEqual(facts[1]?.['model'], { known: false, gap: 'malformed' });
  assert.deepEqual(facts[1]?.['outcome'], { known: false, gap: 'not_in_feed' });
  assert.deepEqual(text, []);
});

test('with text capture off the text is not written, whatever the feed gives, and the gap says it is off', () => {
  const { store } = made({ captureText: false });
  const trace = recorded(store);
  const { facts, text } = lines(store, trace);
  assert.deepEqual(text, []);
  assert.deepEqual(facts[1]?.['prompt'], { known: false, gap: 'text_off' });
  assert.deepEqual(facts[1]?.['response'], { known: false, gap: 'text_off' });
});

test('tool calls are cut back to the setting: the category only by default, the name at names, and the input and output at full, in the text file', () => {
  const calls = [call('c1')];
  const tools = [tool(), tool({ category: 'mcp', name: 'mcp__srv__lookup', input: 'in', output: 'out' })];
  const byDetail = (toolDetail: 'categories' | 'names' | 'full') => {
    const { store } = made({ toolDetail });
    const trace = recorded(store, { calls, tools });
    return lines(store, trace);
  };
  const categories = byDetail('categories');
  assert.deepEqual(categories.facts.slice(2).map(event => [event['kind'], event['category'], event['name'], event['call']]), [['tool', 'read', null, 1], ['tool', 'mcp', null, 1]]);
  assert.equal(JSON.stringify(categories).includes('"Read"'), false);
  assert.equal(JSON.stringify(categories).includes('mcp__srv'), false);
  assert.deepEqual(categories.text.map(line => line['role']), ['prompt', 'reply']);
  const names = byDetail('names');
  assert.deepEqual(names.facts.slice(2).map(event => event['name']), ['Read', 'mcp__srv__lookup']);
  assert.deepEqual(names.text.map(line => line['role']), ['prompt', 'reply']);
  const full = byDetail('full');
  assert.deepEqual(full.text.map(line => [line['role'], line['text']]), [['prompt', 'hello'], ['reply', 'world'], ['tool_input', '{"file_path":"a.txt"}'], ['tool_output', 'text of a'], ['tool_input', 'in'], ['tool_output', 'out']]);
  assert.deepEqual(full.facts[2]?.['input'], { known: true, value: { bytes: 21, cut: false } });
  assert.deepEqual(full.facts[2]?.['output'], { known: true, value: { bytes: 9, cut: false } });
  assert.equal(categories.facts[2]?.['input'], null);
});

test('redaction runs at every tool detail: a name or a text with a home path or an email is hidden', () => {
  const { store } = made({ toolDetail: 'full' });
  const trace = recorded(store, { tools: [tool({ name: 'Read', input: '{"path":"/Users/x1/a.txt"}', output: 'by owner@example.invalid' })] });
  const { facts, text } = lines(store, trace);
  assert.equal(text[2]?.['text'], '{"path":"~/a.txt"}');
  assert.equal(text[3]?.['text'], 'by [redacted]');
  assert.deepEqual(facts[2]?.['redactions'], { homePath: 1, email: 1, phone: 0, token: 0 });
  const secretName = `sk-${'z'.repeat(24)}`;
  const named = recorded(store, { session: 'session-2', calls: [call('c1')], tools: [tool({ name: secretName })] });
  assert.equal(lines(store, named).facts[2]?.['name'], null);
});

test('a tool call keeps the call it belongs to, and a tool call with no call is kept with none', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1'), call('c2')], tools: [tool({ call: 'c2' }), tool({ call: null }), tool({ call: 'nothing-like-it' })] });
  const events = lines(store, trace).facts.slice(1);
  assert.deepEqual(events.map(event => [event['seq'], event['kind'], event['call']]), [[1, 'call', undefined], [2, 'call', undefined], [3, 'tool', 2], [4, 'tool', null]], 'the tool call of a call that is nowhere is not written');
});

test('a tool call written twice is one tool call', () => {
  const { store } = made();
  recorded(store, { tools: [tool(), tool({ category: 'edit' })] });
  const again = store.feed.record(input({ tools: [tool(), tool({ category: 'edit' })] }));
  assert.deepEqual(again, wrote({ trace: 't-session-1', written: 0, duplicates: 3, off: false }));
});

test('the time of an event is the end of the call, then its start, then the clock', () => {
  const { store, time } = made();
  time.set(Date.parse('2026-11-26T00:00:00.000Z'));
  const trace = recorded(store, { calls: [call('a', { endedAt: known(5_000) }), call('b', { endedAt: gap('not_finished'), startedAt: known(6_000) }), call('c', { endedAt: gap('not_finished'), startedAt: gap('not_in_feed') })] });
  assert.deepEqual(lines(store, trace).facts.slice(1).map(event => event['at']), [5_000, 6_000, Date.parse('2026-11-26T00:00:00.000Z')]);
});

test('while tracing is off nothing is written, and the answer says so', () => {
  const { store } = made({ enabled: false });
  assert.deepEqual(store.feed.record(input()), wrote({ trace: null, off: true }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
  assert.equal(store.person.setEnabled(true).ok, true);
  assert.deepEqual(store.feed.record(input()), wrote({ trace: 't-session-1', written: 1, duplicates: 0, off: false }));
});

test('a record that is not well formed is refused with the part that is wrong, and nothing is written', () => {
  const { store } = made();
  const bad = (over: Record<string, unknown>) => store.feed.record({ ...input(), ...over } as never);
  const reason = (result: ReturnType<typeof bad>): string => (result.ok ? 'ok' : 'reason' in result ? String(result.reason) : String((result as { code: string }).code));
  assert.equal(reason(store.feed.record(null as never)), 'request');
  assert.equal(reason(store.feed.record([] as never)), 'request');
  assert.equal(reason(bad({ engine: 'Claude Code' })), 'engine');
  assert.equal(reason(bad({ engine: 5 })), 'engine');
  assert.equal(reason(bad({ harness: '' })), 'harness');
  assert.equal(reason(bad({ session: 'a/b' })), 'session');
  assert.equal(reason(bad({ run: 'RUN' })), 'run');
  assert.equal(reason(bad({ route: 'Z' })), 'route');
  assert.equal(reason(bad({ feeds: [] })), 'feeds');
  assert.equal(reason(bad({ feeds: ['engine-log', 'engine-log'] })), 'feeds');
  assert.equal(reason(bad({ feeds: ['nope'] })), 'feeds');
  assert.equal(reason(bad({ calls: 'x' })), 'calls');
  assert.equal(reason(bad({ calls: [{ key: 'k' }] })), 'calls');
  assert.equal(reason(bad({ calls: [call('c1', { prompt: { known: true, value: 5 } as never })] })), 'calls');
  assert.equal(reason(bad({ calls: [call('c1', { startedAt: known(-1) })] })), 'calls');
  assert.equal(reason(bad({ calls: [call('c1', { tokens: { ...call('x').tokens, input: known(1.5) } })] })), 'calls');
  assert.equal(reason(bad({ calls: [call('c1', { outcome: known('fine' as never) })] })), 'calls');
  assert.equal(reason(bad({ calls: [call('c1', { model: gap('bogus' as never) })] })), 'calls');
  assert.equal(reason(bad({ calls: [call('')] })), 'calls');
  assert.equal(reason(bad({ calls: [call('x'.repeat(257))] })), 'calls');
  assert.equal(reason(bad({ tools: [{ ...tool(), category: 'magic' }] })), 'tools');
  assert.equal(reason(bad({ tools: 5 })), 'tools');
  assert.equal(reason(bad({ extra: 1 })), 'request');
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('an id that looks like a secret is refused with its own code, and nothing is written', () => {
  const { store } = made();
  const secret = `sk-${'a'.repeat(24)}`;
  assert.deepEqual(store.feed.record(input({ run: secret })), { ok: false, code: 'GAUGE_TRACE_SECRET_FOUND', reason: 'run' });
  assert.deepEqual(store.feed.record(input({ harness: secret })), { ok: false, code: 'GAUGE_TRACE_SECRET_FOUND', reason: 'harness' });
  assert.deepEqual(store.feed.record(input({ session: secret })), { ok: false, code: 'GAUGE_TRACE_SECRET_FOUND', reason: 'session' });
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('the model name that holds a secret shape is a gap, and a call keeps all its other facts', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1', { model: known(`sk-${'a'.repeat(24)}`) })] });
  const event = lines(store, trace).facts[1];
  assert.deepEqual(event?.['model'], { known: false, gap: 'malformed' });
  assert.deepEqual(event?.['tokens'] && (event['tokens'] as Record<string, unknown>)['input'], { known: true, value: 10 });
});

test('a record is written whole or not at all: a cap that it would pass refuses it with the name of the cap, and the cap of a trace in bytes and in events trims the new calls instead', () => {
  const small = (caps: Record<string, number>) => made({ caps });
  let { store } = small({ traceEvents: 3 });
  // A record that has more new calls than the trace may hold is not refused: the newest are written, and the rest is counted.
  assert.deepEqual(store.feed.record(input({ calls: [call('1'), call('2'), call('3'), call('4')] })), wrote({ trace: 't-session-1', written: 3, truncatedCalls: 1 }));
  assert.deepEqual(lines(store, 't-session-1').facts.length, 4);
  assert.deepEqual(store.feed.record(input({ calls: [call('1'), call('2'), call('3'), call('4')] })), wrote({ trace: 't-session-1', duplicates: 3, truncatedCalls: 1 }));
  ({ store } = small({ traceBytes: 1000 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('1'), call('2'), call('3'), call('4')] })), wrote({ trace: null, truncatedCalls: 4 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
  ({ store } = small({ textBytes: 20 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('1', { response: known('x '.repeat(100)) })] })), wrote({ trace: null, truncatedCalls: 1 }), 'a text that does not fit leaves its call out');
  ({ store } = small({ traces: 1 }));
  assert.equal(store.feed.record(input()).ok, true);
  assert.deepEqual(store.feed.record(input({ session: 'session-2' })), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'traces' });
  assert.equal(store.feed.record(input({ calls: [call('c1'), call('c2')] })).ok, true, 'a trace that exists still takes calls');
  ({ store } = small({ groups: 1 }));
  assert.equal(store.feed.record(input()).ok, true);
  assert.equal(store.feed.record(input({ session: 'session-2' })).ok, true, 'a second trace of the same run is the same group');
  assert.deepEqual(store.feed.record(input({ session: 'session-3', run: 'run-2' })), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'groups' });
});

test('with text capture off no text of any role is written, not even the arguments of a tool at the detail full', () => {
  const { store } = made({ captureText: false, toolDetail: 'full' });
  const trace = recorded(store, { tools: [tool()] });
  const { facts, text } = lines(store, trace);
  assert.deepEqual(text, []);
  assert.deepEqual(facts[2]?.['input'], { known: false, gap: 'text_off' });
  assert.deepEqual(facts[2]?.['output'], { known: false, gap: 'text_off' });
  assert.equal(facts[2]?.['name'], 'Read');
});

test('a full store runs retention at once, and leaves a call out only when retention frees too little', () => {
  const { store, time } = made({ caps: { storeBytes: 2400 } });
  recorded(store, { session: 'session-1', calls: [call('c1', { endedAt: known(START + 1000) })] });
  assert.equal(store.feed.record(input({ session: 'session-2', calls: [call('c1', { endedAt: known(START + 2000) })] })).ok, true);
  const names = (): string[] => { const listed = store.person.listTraces({}); assert.ok(listed.ok); return listed.value.traces.map(item => item.trace); };
  assert.deepEqual(names(), ['t-session-2', 't-session-1']);
  time.advance(40 * DAY);
  assert.equal(store.feed.record(input({ session: 'session-3', calls: [call('c1', { endedAt: known(START + 40 * DAY) })] })).ok, true, 'the two old traces went to make room');
  assert.deepEqual(names(), ['t-session-3']);
  const tight = made({ caps: { storeBytes: 400 } });
  assert.deepEqual(tight.store.feed.record(input()), wrote({ trace: null, truncatedCalls: 1 }), 'a call that cannot fit is left out and counted, and the record is not refused');
});

test('a text of 6 MiB with no break in it is written, and the record does not throw', () => {
  const { store } = made();
  const done = store.feed.record(input({ calls: [call('c1', { prompt: known('aB1'.repeat(2_000_000)), response: known('x'.repeat(6_000_000)) })] }));
  assert.ok(done.ok);
  assert.equal(lines(store, 't-session-1').text[0]?.['text'], '[redacted]');
});

test('a failure inside the pass is a coded refusal that names the call, and nothing is written', () => {
  const { store } = made({ redactor: () => { throw new RangeError('stack'); } });
  // The window reaches the newest call first, so the refusal names the call that it was making when the pass failed.
  const done = store.feed.record(input({ calls: [call('c1', { prompt: known('fine') }), call('c2')] }));
  assert.deepEqual(done, { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 1 });
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('a trace that the person deleted stays deleted: the same log written again writes nothing for the calls that were deleted, and says how many', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1'), call('c2')], tools: [tool({ call: 'c2' })] });
  assert.deepEqual(store.person.deleteTrace(trace), { ok: true, value: { removed: 1, tombstonesDropped: 0, tombstonesDroppedTraces: [] } });
  const again = store.feed.record(input({ calls: [call('c1'), call('c2')], tools: [tool({ call: 'c2' })] }));
  assert.deepEqual(again, wrote({ trace: null, written: 0, skippedDeleted: 3 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
  assert.deepEqual(store.person.readTrace(trace), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
});

test('a new call of a trace that was deleted is written, and only the deleted calls are skipped', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1'), call('c2')] });
  store.person.deleteTrace(trace);
  const again = store.feed.record(input({ calls: [call('c1'), call('c2'), call('c3')] }));
  assert.deepEqual(again, wrote({ trace, written: 1, skippedDeleted: 2 }));
  const view = store.person.readTrace(trace);
  assert.ok(view.ok);
  assert.equal(view.value.callCount, 1);
});

test('clear is as sticky as a delete, for every trace', () => {
  const { store } = made();
  recorded(store, { session: 'sa' });
  recorded(store, { session: 'sb', calls: [call('x1')] });
  assert.deepEqual(store.person.clear(), { ok: true, value: { removed: 2, tombstonesDropped: 0, tombstonesDroppedTraces: [] } });
  assert.deepEqual(store.feed.record(input({ session: 'sa' })), wrote({ trace: null, written: 0, skippedDeleted: 1 }));
  assert.deepEqual(store.feed.record(input({ session: 'sb', calls: [call('x1')] })), wrote({ trace: null, written: 0, skippedDeleted: 1 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('a call with the same key in another session is not a deleted call', () => {
  const { store } = made();
  const trace = recorded(store, { session: 'sa' });
  store.person.deleteTrace(trace);
  assert.deepEqual(store.feed.record(input({ session: 'sb' })), wrote({ trace: 't-sb', written: 1 }));
});

test('deleting the text is not a delete of the trace, and a log that is imported again still has no text', () => {
  const { store } = made();
  const trace = recorded(store);
  store.person.deleteText(trace);
  assert.deepEqual(store.feed.record(input()), wrote({ trace, duplicates: 1 }));
  const text = store.person.readText(trace, {});
  assert.ok(text.ok);
  assert.deepEqual(text.value, { trace, deleted: true, texts: [] });
});

test('expiry does not leave a tombstone: a log of a trace that expired is written again', () => {
  const { store, time } = made();
  const trace = recorded(store);
  time.advance(31 * DAY);
  assert.deepEqual(store.expire(), { removed: 1 });
  assert.deepEqual(store.feed.record(input()), wrote({ trace, written: 1 }));
});

test('the tombstones are bounded: past the cap the oldest go first, and what went is written again', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  const names = ['sa', 'sb', 'sc'];
  for (const session of names) { recorded(store, { session }); store.person.deleteTrace(`t-${session}`); }
  assert.deepEqual(store.feed.record(input({ session: 'sa' })), wrote({ trace: null, written: 0, skippedDeleted: 1 }));
  recorded(store, { session: 'sd' });
  store.person.deleteTrace('t-sd');
  assert.deepEqual(store.feed.record(input({ session: 'sa' })), wrote({ trace: 't-sa', written: 1, tombstoneLost: true }), 'the oldest tombstone went to make room');
  assert.deepEqual(store.feed.record(input({ session: 'sd' })), wrote({ trace: null, written: 0, skippedDeleted: 1 }));
});

test('a record that fits only in part writes the newest calls that fit, after retention made room, and counts the rest', () => {
  const { store, time } = made({ caps: { storeBytes: 1500 } });
  const old = recorded(store, { session: 'old' });
  time.advance(40 * DAY);
  const done = store.feed.record(input({ session: 'big', calls: [call('1'), call('2'), call('3')] }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.written >= 1 && done.value.written < 3 && done.value.truncatedCalls === 3 - done.value.written);
  assert.equal(store.person.readTrace(old).ok, false, 'a write that is made runs retention');
  const status = store.person.status();
  assert.ok(status.ok && status.value.traces === 1 && status.value.bytes <= 1500);
});

const partial = (key: string) => call(key, {
  model: gap('not_in_feed'), startedAt: gap('not_in_feed'), endedAt: gap('not_finished'), outcome: gap('not_reported'), prompt: gap('not_in_feed'), response: gap('not_in_feed'),
  tokens: { input: gap('not_in_feed'), output: gap('not_in_feed'), cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_in_feed') },
});

test('a call that comes again with more known fields replaces the stored call in its place, and the answer counts it as updated', () => {
  const { store, time } = made();
  recorded(store, { calls: [partial('c1'), call('c2')] });
  time.advance(DAY);
  const done = store.feed.record(input({ calls: [call('c1', { prompt: known('the prompt'), response: known('the reply') }), call('c2')] }));
  assert.deepEqual(done, wrote({ trace: 't-session-1', updated: 1, duplicates: 1 }));
  const { facts, text } = lines(store, 't-session-1');
  assert.deepEqual(facts.slice(1).map(event => event['seq']), [1, 2], 'the order is kept');
  assert.deepEqual(facts[1]?.['model'], { known: true, value: 'test-model' });
  assert.deepEqual(facts[1]?.['outcome'], { known: true, value: 'completed' });
  assert.deepEqual(facts[1]?.['endedAt'], { known: true, value: START + 3000 });
  assert.equal(facts[1]?.['at'], START + 3000, 'the time of the event follows the end that is now known');
  assert.deepEqual((facts[1]?.['tokens'] as Record<string, unknown>)['output'], { known: true, value: 20 });
  assert.deepEqual(text.filter(line => line['event'] === 1).map(line => [line['role'], line['text']]), [['prompt', 'the prompt'], ['reply', 'the reply']]);
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.equal(view.value.writtenAt, START + DAY, 'an update is a write');
});

test('an update changes the bytes of the trace, and a cap that it would pass refuses it whole', () => {
  const { store } = made({ caps: { textBytes: 80 } });
  recorded(store, { calls: [partial('c1')] });
  const before = lines(store, 't-session-1').facts;
  const refused = store.feed.record(input({ calls: [call('c1', { prompt: known('x'.repeat(100)) })] }));
  assert.deepEqual(refused, { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'text_bytes' });
  assert.deepEqual(lines(store, 't-session-1').facts, before);
});

test('a call that comes again with other known content is conflicting, it is not written, and it is not a duplicate', () => {
  const { store } = made();
  recorded(store);
  const other = call('c1', { tokens: { ...call('x').tokens, output: known(99) } });
  assert.deepEqual(store.feed.record(input({ calls: [other] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { prompt: known('another prompt') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { model: known('another-model') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.deepEqual(view.value.calls[0]?.tokens.output, known(20));
});

test('a complete call with one more known field and one other known field is conflicting, and nothing of it is written', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1')] });
  const both = call('c1', { tokens: { ...call('x').tokens, input: known(11), cacheRead: known(5) } });
  assert.deepEqual(store.feed.record(input({ calls: [both] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.deepEqual(view.value.calls[0]?.tokens.cacheRead, gap('not_in_feed'));
});

test('a call that comes again with fewer known fields changes nothing and is a duplicate', () => {
  const { store } = made();
  recorded(store);
  assert.deepEqual(store.feed.record(input({ calls: [partial('c1')] })), wrote({ trace: 't-session-1', duplicates: 1 }));
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.deepEqual(view.value.calls[0]?.model, known('test-model'));
});

test('the same key twice in one record is conflicting for the second, whatever it holds, and the first is written', () => {
  const { store } = made();
  const done = store.feed.record(input({ calls: [call('c1'), call('c1'), call('c2'), call('c1', { prompt: known('other') })] }));
  assert.deepEqual(done, wrote({ trace: 't-session-1', written: 2, conflicting: 2 }));
  const again = store.feed.record(input({ calls: [call('c1'), call('c1')] }));
  assert.deepEqual(again, wrote({ trace: 't-session-1', duplicates: 1, conflicting: 1 }));
});

test('an upgrade of a call that the trace takes over text capture for follows the setting now: with text off the text stays a gap', () => {
  const { store } = made({ captureText: false });
  recorded(store, { calls: [partial('c1')] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1')] })), wrote({ trace: 't-session-1', updated: 1 }));
  const { facts, text } = lines(store, 't-session-1');
  assert.deepEqual(facts[1]?.['prompt'], { known: false, gap: 'text_off' });
  assert.deepEqual(text, []);
});

test('the optional fields follow the same rule: the first output time and the length of the reasoning fill a null, and two numbers that differ are conflicting', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { firstOutputAt: null, reasoningChars: null })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { firstOutputAt: START + 1500, reasoningChars: 40 })] })), wrote({ trace: 't-session-1', updated: 1 }));
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.deepEqual([view.value.calls[0]?.firstOutputAt, view.value.calls[0]?.reasoningChars], [START + 1500, 40]);
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { firstOutputAt: START + 1600, reasoningChars: 40 })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { firstOutputAt: START + 1500, reasoningChars: 41 })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { firstOutputAt: null, reasoningChars: null })] })), wrote({ trace: 't-session-1', duplicates: 1 }));
});

test('what an importer dropped is in the header as the latest value of each feed, added over the feeds, so a complete read after a half-written one shows none', () => {
  const { store } = made();
  const trace = recorded(store, { skippedLines: 3, truncatedCalls: 2, truncatedTools: 1 });
  const header = () => { const raw = lines(store, trace).facts[0] as Record<string, unknown>; return [raw['skippedLines'], raw['truncatedCalls'], raw['truncatedTools']]; };
  assert.deepEqual(header(), [3, 2, 1]);
  store.feed.record(input({ skippedLines: 3, truncatedCalls: 2, truncatedTools: 1 }));
  assert.deepEqual(header(), [3, 2, 1], 'the same read twice is not summed');
  store.feed.record(input({ skippedLines: 1, truncatedCalls: 5, truncatedTools: 0 }));
  assert.deepEqual(header(), [1, 5, 0], 'the latest read of the feed counts');
  store.feed.record(input({ skippedLines: 0, truncatedCalls: 0, truncatedTools: 0 }));
  assert.deepEqual(header(), [0, 0, 0], 'a complete read after a half-written one shows none');
  const view = store.person.readTrace(trace);
  assert.ok(view.ok);
  assert.deepEqual([view.value.skippedLines, view.value.truncatedCalls, view.value.truncatedTools], [0, 0, 0]);
});

test('the feeds are counted apart and added: the latest value of each feed, where a feed is the first feed of a record', () => {
  const { store } = made();
  const trace = recorded(store, { feeds: ['engine-log'], skippedLines: 3, truncatedCalls: 1, truncatedTools: 0 });
  store.feed.record(input({ feeds: ['command'], calls: [call('c9')], skippedLines: 4, truncatedCalls: 0, truncatedTools: 2 }));
  const view = store.person.readTrace(trace);
  assert.ok(view.ok);
  assert.deepEqual([view.value.skippedLines, view.value.truncatedCalls, view.value.truncatedTools], [7, 1, 2]);
  store.feed.record(input({ feeds: ['engine-log', 'codex-stream'], skippedLines: 1, truncatedCalls: 0, truncatedTools: 0 }));
  const after = store.person.readTrace(trace);
  assert.ok(after.ok);
  assert.deepEqual([after.value.skippedLines, after.value.truncatedCalls, after.value.truncatedTools], [5, 0, 2], 'a feed that joins is still the engine log');
});

test('the counts of a record are whole numbers, and a record without them is refused', () => {
  const { store } = made();
  for (const over of [{ skippedLines: -1 }, { truncatedCalls: 1.5 }, { truncatedTools: '1' }, { skippedLines: Number.NaN }]) {
    assert.deepEqual(store.feed.record({ ...input(), ...over } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'request' }, JSON.stringify(over));
  }
  const bare = { ...input() } as Record<string, unknown>;
  delete bare['skippedLines'];
  assert.deepEqual(store.feed.record(bare as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'request' });
});

test('a refusal of a list names the place of the first item that is wrong', () => {
  const { store } = made();
  assert.deepEqual(store.feed.record({ ...input(), calls: [call('a'), call('b'), { key: 'bad' } as never, call('d')] } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 2 });
  assert.deepEqual(store.feed.record({ ...input(), calls: [call('a'), call('x'.repeat(300))] } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 1 });
  assert.deepEqual(store.feed.record({ ...input(), tools: [tool(), tool(), { ...tool(), category: 'magic' }] } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'tools', index: 2 });
  assert.deepEqual(store.feed.record({ ...input(), calls: [call('a', { endedAt: known(9e15) })] } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 0 });
  assert.deepEqual(store.feed.record({ ...input(), calls: 'x' } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls' });
  assert.deepEqual(store.feed.record({ ...input(), tools: Array.from({ length: 100_001 }, () => tool()) } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'tools' });
});

test('at the detail full a tool call that has no input or no output in the feed says so, and a lower detail keeps no mark', () => {
  const { store } = made({ toolDetail: 'full' });
  const trace = recorded(store, { tools: [tool({ input: null, output: 'only output' })] });
  const { facts } = lines(store, trace);
  assert.deepEqual(facts[2]?.['input'], { known: false, gap: 'not_in_feed' });
  assert.deepEqual(facts[2]?.['output'], { known: true, value: { bytes: 11, cut: false } });
  const names = made({ toolDetail: 'names' });
  const other = recorded(names.store, { tools: [tool()] });
  assert.equal(lines(names.store, other).facts[2]?.['input'], null);
});

test('a second record with another route than the trace is refused as a mismatch, like another engine, harness, or run', () => {
  const { store } = made();
  recorded(store);
  assert.deepEqual(store.feed.record(input({ route: 'B', calls: [call('c9')] })), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'mismatch' });
  assert.equal(lines(store, 't-session-1').facts.length, 2);
});

test('a name of a cap that the store does not have, or that is a name every object has, is refused when the store is made', () => {
  for (const name of ['toString', 'constructor', 'hasOwnProperty', '__proto__', 'nothing']) assert.throws(() => made({ caps: JSON.parse(`{"${name}": 5}`) as never }), TypeError, name);
  assert.throws(() => made({ caps: { traces: 0 } }), TypeError);
  assert.equal(made({ caps: { traces: 5 } }).store.person.settings().enabled, true);
});

test('the model name and the tool name that the redaction pass would change are dropped, in the store as in the importers', () => {
  const { store } = made({ toolDetail: 'names' });
  const trace = recorded(store, { calls: [call('c1', { model: known('local:/home/fixture-owner/m.gguf') }), call('c2', { model: known('me@example.invalid') })], tools: [tool({ name: 'mcp__me@example.invalid' }), tool({ call: 'c2', name: 'Read' })] });
  const { facts } = lines(store, trace);
  assert.deepEqual([facts[1]?.['model'], facts[2]?.['model']], [{ known: false, gap: 'malformed' }, { known: false, gap: 'malformed' }]);
  assert.deepEqual([facts[3]?.['name'], facts[4]?.['name']], [null, 'Read']);
});

test('a tool call of a call that was deleted is skipped with it, also a tool call that is new, and nothing is written as an orphan', () => {
  const { store } = made();
  const trace = recorded(store, { tools: [tool()] });
  store.person.deleteTrace(trace);
  const again = store.feed.record(input({ tools: [tool(), tool({ category: 'edit' })] }));
  assert.deepEqual(again, wrote({ trace: null, written: 0, skippedDeleted: 3 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('a tool call whose call is not in the record, or in the trace, is not written with no call: it is counted as an orphan', () => {
  const { store } = made();
  const done = store.feed.record(input({ tools: [tool({ call: 'nothing-like-it' }), tool({ call: null }), tool({ call: 'c1' })] }));
  assert.deepEqual(done, wrote({ trace: 't-session-1', written: 3, orphanTools: 1 }));
  const view = store.person.readTrace('t-session-1');
  assert.ok(view.ok);
  assert.deepEqual(view.value.tools.map(item => item.call), [null, 1]);
});

test('a record that writes nothing and finds no trace creates no trace and names none', () => {
  const { store } = made();
  assert.deepEqual(store.feed.record(input({ calls: [], tools: [] })), wrote({ trace: null }));
  assert.deepEqual(store.feed.record(input({ calls: [], tools: [tool({ call: 'x' })] })), wrote({ trace: null, orphanTools: 1 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
  assert.deepEqual(store.person.status(), store.person.status());
  const status = store.person.status();
  assert.ok(status.ok && status.value.traces === 0 && status.value.runs === 0);
});

test('a deleted session id of one engine does not hold back the same session id of another engine', () => {
  const { store } = made();
  recorded(store, { engine: 'claude-code' });
  store.person.deleteTrace('t-session-1');
  assert.deepEqual(store.feed.record(input({ engine: 'codex' })), wrote({ trace: 't-session-1', written: 1 }));
  store.person.deleteTrace('t-session-1');
  assert.deepEqual(store.feed.record(input({ engine: 'claude-code' })), wrote({ trace: null, skippedDeleted: 1 }));
  assert.deepEqual(store.feed.record(input({ engine: 'codex' })), wrote({ trace: null, skippedDeleted: 1 }));
  assert.deepEqual(store.feed.record(input({ engine: 'opencode' })), wrote({ trace: 't-session-1', written: 1 }));
});

test('the tombstones hold at least as many write ids as the smallest events that fill the store', () => {
  const smallest: ToolEvent = { kind: 'tool', seq: 9_999_999, write: 'f'.repeat(32), at: 1, call: null, category: 'mcp', name: null, input: null, output: null, redactions: { homePath: 0, email: 0, phone: 0, token: 0 } };
  assert.ok(DEFAULT_CAPS.tombstones * lineBytes(eventLine(smallest)) >= MAX_STORE_BYTES, `${DEFAULT_CAPS.tombstones} write ids`);
});

test('60 traces of 1,000 calls are cleared, and the oldest of them written again is skipped whole', () => {
  const { store } = made();
  for (let n = 0; n < 60; n += 1) recorded(store, { session: `s-${n}`, run: `run-${n % 10}`, calls: Array.from({ length: 1000 }, (_, index) => call(`s${n}c${index}`)) });
  assert.deepEqual(store.person.clear(), { ok: true, value: { removed: 60, tombstonesDropped: 0, tombstonesDroppedTraces: [] } });
  const again = store.feed.record(input({ session: 's-0', run: 'run-0', calls: Array.from({ length: 1000 }, (_, index) => call(`s0c${index}`)) }));
  assert.deepEqual(again, wrote({ trace: null, skippedDeleted: 1000 }));
});

test('a delete that has to drop older tombstones says how many, so the person is not told that the deletion holds', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  for (const session of ['sa', 'sb']) { recorded(store, { session, calls: [call('1'), call('2')] }); }
  assert.deepEqual(store.person.deleteTrace('t-sa'), { ok: true, value: { removed: 1, tombstonesDropped: 0, tombstonesDroppedTraces: [] } });
  assert.deepEqual(store.person.deleteTrace('t-sb'), { ok: true, value: { removed: 1, tombstonesDropped: 2, tombstonesDroppedTraces: ['t-sa'] } });
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('1'), call('2')] })), wrote({ trace: 't-sa', written: 2, tombstoneLost: true }), 'the tombstone of the older delete went');
  assert.deepEqual(store.feed.record(input({ session: 'sb', calls: [call('1'), call('2')] })), wrote({ trace: null, skippedDeleted: 2 }));
});

test('one trace with more write ids than the whole cap keeps the newest ones, and the answer says how many it could not keep', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  recorded(store, { calls: ['1', '2', '3', '4', '5'].map(key => call(key)) });
  assert.deepEqual(store.person.deleteTrace('t-session-1'), { ok: true, value: { removed: 1, tombstonesDropped: 2, tombstonesDroppedTraces: ['t-session-1'] } });
  assert.deepEqual(store.feed.record(input({ calls: ['5'].map(key => call(key)) })), wrote({ trace: null, skippedDeleted: 1, tombstoneLost: true }), 'the newest is kept');
  assert.deepEqual(store.feed.record(input({ calls: ['3', '4'].map(key => call(key)) })), wrote({ trace: null, skippedDeleted: 2, tombstoneLost: true }), 'a record that writes nothing keeps the notice');
  assert.deepEqual(store.feed.record(input({ calls: ['1', '2'].map(key => call(key)) })), wrote({ trace: 't-session-1', written: 2, tombstoneLost: true }), 'the oldest could not be kept');
});

test('a clear that has to drop tombstones adds up what it dropped', () => {
  const { store } = made({ caps: { tombstones: 2 } });
  recorded(store, { session: 'sa', calls: [call('1'), call('2'), call('3')] });
  recorded(store, { session: 'sb', calls: [call('1'), call('2')] });
  assert.deepEqual(store.person.clear(), { ok: true, value: { removed: 2, tombstonesDropped: 3, tombstonesDroppedTraces: ['t-sa'] } });
});

/** A redactor that works until it sees the word BOOM in a text, and then does what the test says. */
const failing = (how: 'throw' | 'garbage') => ((text: string, options?: Parameters<typeof redact>[1]) => {
  if (!text.includes('BOOM')) return redact(text, options);
  if (how === 'throw') throw new RangeError('stack');
  return { text: 5, counts: undefined, total: 0 } as unknown as ReturnType<typeof redact>;
}) as typeof redact;

test('a failure of the pass at the fourth call of the list is a refusal that names that call, and nothing is written', () => {
  const calls = ['c1', 'c2', 'c3', 'c4', 'c5'].map(key => call(key, { response: gap('not_in_feed'), prompt: known(key === 'c4' ? 'a BOOM' : 'fine') }));
  const { store } = made({ redactor: failing('throw') });
  assert.deepEqual(store.feed.record(input({ calls })), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 3 });
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('a failure of the pass in the list of tool calls is a refusal that names the tool call, and nothing is written', () => {
  const { store } = made({ toolDetail: 'full', redactor: failing('throw') });
  const done = store.feed.record(input({ calls: [call('c1', { prompt: gap('not_in_feed'), response: gap('not_in_feed') })], tools: [tool({ name: 'Read' }), tool({ name: 'Write', input: 'BOOM' })] }));
  assert.deepEqual(done, { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'tools', index: 1 });
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('any other failure inside a record is GAUGE_TRACE_INTERNAL, not an invalid record, in the calls, in the tools, and at the fourth call, and nothing is written', () => {
  const calls = ['c1', 'c2', 'c3', 'c4', 'c5'].map(key => call(key, { response: gap('not_in_feed'), prompt: known(key === 'c4' ? 'a BOOM' : 'fine') }));
  const inCalls = made({ redactor: failing('garbage') });
  assert.deepEqual(inCalls.store.feed.record(input({ calls })), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'calls', index: 3 });
  const first = made({ redactor: failing('garbage') });
  assert.deepEqual(first.store.feed.record(input({ calls: [call('c1', { prompt: known('BOOM') })] })), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'calls', index: 0 });
  const inTools = made({ toolDetail: 'full', redactor: failing('garbage') });
  assert.deepEqual(inTools.store.feed.record(input({ calls: [call('c1', { prompt: gap('not_in_feed'), response: gap('not_in_feed') })], tools: [tool({ name: 'Read', input: 'BOOM' })] })), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'tools', index: 0 });
  for (const each of [inCalls, first, inTools]) assert.deepEqual(each.store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  if (!result.ok) throw new Error(result.code);
  return result.value;
};

const bytesOf = (store: ReturnType<typeof made>['store'], trace: string): { facts: number; text: number } => {
  const raw = store.person.rawLines(trace);
  if (!raw.ok) throw new Error('no trace');
  return { facts: raw.value.facts.reduce((sum, item) => sum + lineBytes(item), 0), text: raw.value.text.reduce((sum, item) => sum + lineBytes(item), 0) };
};

test('the text that the person deleted frees its bytes in the store, so a record that did not fit before the delete fits after it', () => {
  const big = { calls: [call('c1', { prompt: known('word '.repeat(800)), response: known('more '.repeat(800)) })] };
  const probe = made();
  const a = bytesOf(probe.store, recorded(probe.store, { session: 'a', ...big }));
  const b = bytesOf(probe.store, recorded(probe.store, { session: 'b', calls: [call('c1', { prompt: gap('not_in_feed'), response: gap('not_in_feed') })] }));
  assert.ok(a.text > 8000);
  // The cap holds the first trace whole, and room for half of the second: the second fits only when the text of the first is gone.
  const { store } = made({ caps: { storeBytes: a.facts + a.text + Math.floor(b.facts / 2) } });
  const first = recorded(store, { session: 'a', ...big });
  const quiet = { session: 'b', calls: [call('c1', { prompt: gap('not_in_feed'), response: gap('not_in_feed') })] };
  assert.deepEqual(store.feed.record(input(quiet)), wrote({ trace: null, truncatedCalls: 1 }));
  assert.deepEqual(store.person.deleteText(first), { ok: true, value: { traces: 1 } });
  assert.equal(store.feed.record(input(quiet)).ok, true);
});

test('the bytes of a trace whose text was deleted leave the store whole when the trace goes: none stay behind, and none are taken twice', () => {
  const big = { calls: [call('c1', { prompt: known('word '.repeat(800)), response: known('more '.repeat(800)) })] };
  const probe = made();
  const a = bytesOf(probe.store, recorded(probe.store, { session: 'a', ...big }));
  const sixteen = { session: 'c', calls: Array.from({ length: 16 }, (_, index) => call(`c${index}`)) };
  const { store } = made({ caps: { storeBytes: a.facts + a.text + 10 } });
  const first = recorded(store, { session: 'a', ...big });
  store.person.deleteText(first);
  store.person.deleteTrace(first);
  // The store is empty. A record of sixteen calls is larger than the cap, and smaller than the cap with the text of the first added, and the counted total must be zero, not less than zero.
  const done = store.feed.record(input(sixteen));
  assert.ok(done.ok && done.value.truncatedCalls > 0 && done.value.written < 16, 'the record is larger than the store, so some of it is left out');
  assert.ok(value(store.person.status()).bytes <= a.facts + a.text + 10);
  assert.equal(store.feed.record(input({ session: 'd', calls: [call('c1', { prompt: gap('not_in_feed'), response: gap('not_in_feed') })] })).ok, true);
});

test('a group (a run) that has no trace left is free again: after the last trace of a run is deleted, a new run takes its place at the cap', () => {
  const { store } = made({ caps: { groups: 2 } });
  const one = recorded(store, { session: 'a', run: 'run-1' });
  recorded(store, { session: 'b', run: 'run-2' });
  assert.deepEqual(store.feed.record(input({ session: 'c', run: 'run-3' })), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'groups' });
  store.person.deleteTrace(one);
  assert.equal(store.feed.record(input({ session: 'c', run: 'run-3' })).ok, true);
  // A second trace of a run that is still held does not free it when it goes.
  const { store: other } = made({ caps: { groups: 2 } });
  recorded(other, { session: 'a', run: 'run-1' });
  const b2 = recorded(other, { session: 'b', run: 'run-1' });
  recorded(other, { session: 'c', run: 'run-2' });
  other.person.deleteTrace(b2);
  assert.deepEqual(other.feed.record(input({ session: 'd', run: 'run-3' })), { ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason: 'groups' });
});

test('a fault in the write itself is GAUGE_TRACE_INTERNAL, and nothing is written or changed: not on a new trace, and not on a trace that was there', () => {
  let fail = false;
  const { store } = made({ beforeCommit: () => { if (fail) throw new Error('disk'); } });
  assert.deepEqual(store.feed.record(input({ session: 'new' })).ok, true);
  fail = true;
  assert.deepEqual(store.feed.record(input({ session: 'other' })), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'write', index: 0 });
  const before = store.person.rawLines('t-new');
  assert.deepEqual(store.feed.record(input({ session: 'new', calls: [call('c1'), call('c2')], tools: [tool({ call: 'c2' })] })), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'write', index: 0 });
  assert.deepEqual(store.person.rawLines('t-new'), before);
  assert.equal(store.person.rawLines('t-other').ok, false);
  assert.equal(value(store.person.status()).traces, 1);
  fail = false;
  assert.equal(store.feed.record(input({ session: 'new', calls: [call('c1'), call('c2')], tools: [tool({ call: 'c2' })] })).ok, true);
});

test('a throw of a kind other than a size or a pattern failure inside the pass is GAUGE_TRACE_INTERNAL, and a size failure is an invalid record', () => {
  const typed = made({ redactor: () => { throw new TypeError('bug'); } });
  assert.deepEqual(typed.store.feed.record(input()), { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'calls', index: 0 });
  const size = made({ redactor: () => { throw new RangeError('too long'); } });
  assert.deepEqual(size.store.feed.record(input()), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 0 });
  const pattern = made({ redactor: () => { throw new SyntaxError('regex'); } });
  assert.deepEqual(pattern.store.feed.record(input()), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'calls', index: 0 });
});

test('the redactor is not an option of the public store: a caller that passes one gets the real pass', () => {
  // @ts-expect-error the public options have no redactor
  const store = createTraceStore({ enabled: true, redactor: () => { throw new RangeError('x'); } });
  assert.equal(store.feed.record(input()).ok, true);
});

test('a record of 100,000 tool calls at the full detail is written whole, on a new trace and on a trace that was there, and does not throw', () => {
  const caps = { traceBytes: 1024 * 1024 * 1024, textBytes: 1024 * 1024 * 1024, storeBytes: 2 * 1024 * 1024 * 1024, traceEvents: 1_000_000 };
  const { store } = made({ toolDetail: 'full', caps });
  const tools = (from: number): ReturnType<typeof tool>[] => Array.from({ length: 100_000 }, (_, index) => tool({ call: 'c1', name: 'Read', input: `in ${from + index}`, output: `out ${from + index}` }));
  const first = store.feed.record(input({ session: 'fresh', calls: [call('c1')], tools: tools(0) }));
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(first.ok && first.value.written, 100_001);
  const second = store.feed.record(input({ session: 'fresh', calls: [call('c1'), call('c2')], tools: Array.from({ length: 100_000 }, (_, index) => tool({ call: 'c2', name: 'Read', input: `x ${index}`, output: `y ${index}` })) }));
  assert.ok(second.ok, JSON.stringify(second));
  assert.equal(second.ok && second.value.written, 100_001);
});

test('a record for a trace whose tombstones were dropped says so once, and a trace whose tombstones are whole never says it', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  for (const session of ['sa', 'sb']) recorded(store, { session, calls: [call('1'), call('2')] });
  store.person.deleteTrace('t-sa');
  store.person.deleteTrace('t-sb');
  assert.deepEqual(store.feed.record(input({ session: 'sb', calls: [call('1'), call('2')] })), wrote({ trace: null, skippedDeleted: 2 }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('1'), call('2')] })), wrote({ trace: 't-sa', written: 2, tombstoneLost: true }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('1'), call('2'), call('3')] })), wrote({ trace: 't-sa', written: 1, duplicates: 2 }));
});

test('a clear that drops tombstones names at most 20 of the traces that lost them', () => {
  const { store } = made({ caps: { tombstones: 30 } });
  for (let n = 0; n < 40; n += 1) recorded(store, { session: `s${n}`, run: `r${n % 5}`, calls: [call('1'), call('2')] });
  const done = value(store.person.clear());
  assert.equal(done.tombstonesDropped, 50);
  assert.equal(done.tombstonesDroppedTraces.length, 20);
});

test('what an importer dropped is kept for the feed of the record, whatever the order of the feeds in it: a joined stream is still the engine log', () => {
  const { store } = made();
  recorded(store, { feeds: ['engine-log', 'codex-stream'], skippedLines: 2 });
  store.feed.record(input({ feeds: ['codex-stream', 'engine-log'], skippedLines: 1 }));
  assert.equal(value(store.person.readTrace('t-session-1')).skippedLines, 1, 'the same feed speaks again, and the latest value stands');
  store.feed.record(input({ feeds: ['engine-log'], skippedLines: 4 }));
  assert.equal(value(store.person.readTrace('t-session-1')).skippedLines, 4);
  store.feed.record(input({ feeds: ['command', 'relay'] as never, skippedLines: 2 }));
  store.feed.record(input({ feeds: ['relay', 'command'] as never, skippedLines: 3 }));
  assert.equal(value(store.person.readTrace('t-session-1')).skippedLines, 7, 'two feeds that are not the engine log are one feed, in any order, and add to the engine log');
});

test('a record that has lost lines and no calls writes nothing and says how many lines were lost', () => {
  const { store } = made();
  assert.deepEqual(store.feed.record(input({ calls: [], tools: [], skippedLines: 7 })), wrote({ trace: null, skippedLines: 7 }));
  assert.deepEqual(store.person.listTraces({}), { ok: true, value: { traces: [], next: null } });
});

test('a record that writes nothing does not spend the notice that tombstones were dropped: the next record that writes says it once', () => {
  const { store } = made({ caps: { tombstones: 3 } });
  for (const session of ['sa', 'sb']) recorded(store, { session, calls: [call('1'), call('2')] });
  store.person.deleteTrace('t-sa');
  store.person.deleteTrace('t-sb');
  // Nothing of sb is written: its tombstones are whole. Nothing of sa that is written is new either, so call 1 and 2 are written, and the notice is for the write.
  assert.deepEqual(store.feed.record(input({ session: 'sb', calls: [call('1')] })), wrote({ trace: null, skippedDeleted: 1 }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [] })), wrote({ trace: null, tombstoneLost: true }), 'a record with no calls tells it and keeps it');
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [] })), wrote({ trace: null, tombstoneLost: true }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('1')] })), wrote({ trace: 't-sa', written: 1, tombstoneLost: true }));
  assert.deepEqual(store.feed.record(input({ session: 'sa', calls: [call('1'), call('2')] })), wrote({ trace: 't-sa', written: 1, duplicates: 1 }));
});
