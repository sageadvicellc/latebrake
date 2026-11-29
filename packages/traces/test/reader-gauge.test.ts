// The read calls of a Gauge. A Gauge needs the facts permission to read a trace, and the facts and the text permission to read prompt and reply text, each for the engines it lists. A Gauge reads and never reacts: the reaction
// is the person's own act, so the object that a Gauge holds has no call that writes. Every call asks the grants again, so a revoke takes effect at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gap, known } from '../src/known.js';
import { REACTION_MENU } from '../src/vocab.js';
import { access, call, input, made, recorded } from './store-support.js';
import { walkFrozen } from './support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};
const GOOD = REACTION_MENU[0]!.emoji;

function seeded() {
  const made_ = made();
  const { store } = made_;
  recorded(store, { session: 'cc-1', engine: 'claude-code', run: 'run-1', calls: [call('c1', { prompt: known_('secret prompt one'), response: known_('secret reply one') })] });
  recorded(store, { session: 'cx-1', engine: 'codex', run: 'run-1', calls: [call('c1', { prompt: known_('secret prompt two'), response: known_('secret reply two') })] });
  recorded(store, { session: 'oc-1', engine: 'opencode', run: 'run-2' });
  return made_;
}
const known_ = (text: string) => known(text);

test('a Gauge with no grant is refused every read with the code for a missing grant', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({}));
  const refused = { ok: false, code: 'GAUGE_GRANT_MISSING' };
  assert.deepEqual(gauge.listTraces({}), refused);
  assert.deepEqual(gauge.readTrace('t-cc-1'), refused);
  assert.deepEqual(gauge.readRun('run-1'), refused);
  assert.deepEqual(gauge.listKeystones({}), refused);
  assert.deepEqual(gauge.readText('t-cc-1', {}), refused);
  assert.deepEqual(gauge.status(), refused);
});

test('the facts permission lets a Gauge read the facts of its engines, and the answer holds no prompt and no reply text', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code', 'codex'] }));
  const view = value(gauge.readTrace('t-cc-1'));
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.calls[0]?.prompt, known({ bytes: 17, cut: false }));
  for (const answer of [view, value(gauge.readRun('run-1')), value(gauge.listTraces({})), value(gauge.status())]) {
    assert.equal(JSON.stringify(answer).includes('secret'), false);
  }
});

test('the facts permission is not the text permission: text is refused, with no reason', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code'] }));
  assert.deepEqual(gauge.readText('t-cc-1', {}), { ok: false, code: 'GAUGE_GRANT_MISSING' });
});

test('the text permission with the facts permission lets a Gauge read prompt and reply text', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code'], text: ['claude-code'] }));
  const text = value(gauge.readText('t-cc-1', {}));
  assert.deepEqual(text.texts.map(item => [item.role, item.text]), [['prompt', 'secret prompt one'], ['reply', 'secret reply one']]);
});

test('the text permission without the facts permission reads nothing: the facts are refused and the text says the facts are required', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: [], text: ['claude-code'] }));
  assert.deepEqual(gauge.readTrace('t-cc-1'), { ok: false, code: 'GAUGE_GRANT_MISSING' });
  assert.deepEqual(gauge.listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING' });
  assert.deepEqual(gauge.readText('t-cc-1', {}), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'facts_required' });
});

test('the pairing is checked by the reader itself: text for one engine and facts for another is not enough for either', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code'], text: ['codex'] }));
  assert.deepEqual(gauge.readText('t-cc-1', {}), { ok: false, code: 'GAUGE_GRANT_MISSING' });
  assert.deepEqual(gauge.readText('t-cx-1', {}), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
});

test('a Gauge reads the engines that it lists and holds, and no other: a trace of another engine is unknown, as if it were not there', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ engines: ['claude-code', 'codex'], facts: ['claude-code'] }));
  assert.deepEqual(value(gauge.listTraces({})).traces.map(item => item.trace), ['t-cc-1']);
  assert.deepEqual(gauge.readTrace('t-cx-1'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(gauge.readTrace('t-never'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(gauge.readTrace('t-oc-1'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(value(gauge.readRun('run-1')).traces.map(item => item.trace), ['t-cc-1']);
  assert.deepEqual(gauge.readRun('run-2'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(value(gauge.readRun('run-1')).rows.map(row => row.engine), ['claude-code']);
});

test('the grant is asked for the engines that the Gauge lists and for no other engine', () => {
  const { store } = seeded();
  const held = access({ engines: ['claude-code'], facts: ['claude-code'] });
  const gauge = store.gauge(held);
  gauge.listTraces({});
  gauge.readTrace('t-cx-1');
  gauge.readRun('run-1');
  assert.deepEqual([...new Set(held.checks.map(([, engine]) => engine))], ['claude-code']);
});

test('the keystones that a Gauge lists are those of the engines it may read, with the reactions of the person', () => {
  const { store } = seeded();
  value(store.person.react({ trace: 't-cc-1', call: 1, emoji: GOOD }));
  value(store.person.react({ trace: 't-cx-1', call: 1, emoji: GOOD }));
  const gauge = store.gauge(access({ facts: ['codex'] }));
  const listed = value(gauge.listKeystones({ emoji: GOOD }));
  assert.deepEqual(listed.traces.map(item => item.trace), ['t-cx-1']);
  assert.deepEqual(listed.traces[0]?.reactions.map(item => item.emoji), [GOOD]);
  assert.equal(value(gauge.readTrace('t-cx-1')).calls[0]?.reaction?.emoji, GOOD);
});

test('a Gauge cannot react for the person: the object it holds has no call that writes, and no key of the person is on it', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code', 'codex', 'opencode'], text: ['claude-code', 'codex', 'opencode'] })) as unknown as Record<string, unknown>;
  for (const name of ['react', 'removeReaction', 'unpin', 'deleteTrace', 'deleteText', 'clear', 'setRetention', 'setToolDetail', 'setCaptureText', 'setEnabled', 'rawLines', 'settings', 'expire', 'record', 'feed', 'person']) {
    assert.equal(name in gauge, false, name);
    assert.equal(gauge[name], undefined, name);
  }
  assert.deepEqual(Object.keys(gauge).sort(), ['listKeystones', 'listTraces', 'readRun', 'readText', 'readTrace', 'status']);
  assert.equal(Object.isFrozen(gauge), true);
  assert.equal(value(store.person.readTrace('t-cc-1')).calls[0]?.reaction, null);
});

test('the type of a Gauge has no react: a call to it does not compile', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code'] }));
  // @ts-expect-error a Gauge has no call that reacts, so the reaction stays the act of the person
  void gauge.react;
  // @ts-expect-error a Gauge has no call that deletes
  void gauge.deleteTrace;
  assert.equal(typeof gauge.readTrace, 'function');
});

test('the reaction menu is data that a Gauge may show, and it holds the four emotions and no call', () => {
  assert.deepEqual(REACTION_MENU.map(item => Object.keys(item)), [['emoji', 'label'], ['emoji', 'label'], ['emoji', 'label'], ['emoji', 'label']]);
  for (const item of REACTION_MENU) for (const part of Object.values(item)) assert.equal(typeof part, 'string');
});

test('every call asks the grants again, so a revoke takes effect at once', () => {
  const { store } = seeded();
  const facts = new Set(['claude-code']);
  const text = new Set(['claude-code']);
  const gauge = store.gauge({
    engines: ['claude-code'],
    check: (permission, engine) => ((permission === 'traces.facts' ? facts : text).has(engine) ? { ok: true } : { ok: false, reason: 'gauge_disabled' }),
  });
  assert.equal(gauge.readText('t-cc-1', {}).ok, true);
  text.delete('claude-code');
  assert.deepEqual(gauge.readText('t-cc-1', {}), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'gauge_disabled' });
  assert.equal(gauge.readTrace('t-cc-1').ok, true);
  facts.delete('claude-code');
  assert.deepEqual(gauge.readTrace('t-cc-1'), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'gauge_disabled' });
  assert.deepEqual(gauge.listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'gauge_disabled' });
});

test('a grant check that throws, or answers with something else than an answer, refuses the read', () => {
  const { store } = seeded();
  const throwing = store.gauge({ engines: ['claude-code'], check: () => { throw new Error('port down'); } });
  assert.deepEqual(throwing.readTrace('t-cc-1'), { ok: false, code: 'GAUGE_GRANT_MISSING' });
  const strange = store.gauge({ engines: ['claude-code'], check: () => true as never });
  assert.deepEqual(strange.listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING' });
  const odd = store.gauge({ engines: ['claude-code'], check: () => ({ ok: false, reason: 'made-up' }) as never });
  assert.deepEqual(odd.listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING' });
});

test('a Gauge that lists no engine reads nothing, and a list of engines that is not a list reads nothing', () => {
  const { store } = seeded();
  assert.deepEqual(store.gauge(access({ engines: [], facts: ['claude-code'] })).listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'engine_not_listed' });
  assert.deepEqual(store.gauge({ engines: 'claude-code' as never, check: () => ({ ok: true }) }).listTraces({}), { ok: false, code: 'GAUGE_GRANT_MISSING', reason: 'engine_not_listed' });
});

test('a Gauge gets the same query rules as the person, after the grant is checked', () => {
  const { store } = seeded();
  const gauge = store.gauge(access({ facts: ['claude-code'] }));
  assert.deepEqual(gauge.listTraces({ limit: 0 }), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'limit' });
  assert.deepEqual(gauge.readTrace('bad id'), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'trace' });
  assert.deepEqual(store.gauge(access({})).listTraces({ limit: 0 }), { ok: false, code: 'GAUGE_GRANT_MISSING' });
});

test('the full tool detail is text: a Gauge with the facts permission sees the name, and the input and output only as sizes', () => {
  const { store } = made({ toolDetail: 'full' });
  recorded(store, { session: 'cc-1', tools: [{ call: 'c1', category: 'read', name: 'Read', input: 'secret input', output: 'secret output', at: null }] });
  const facts = store.gauge(access({ facts: ['claude-code'] }));
  const view = value(facts.readTrace('t-cc-1'));
  assert.equal(view.calls[0]?.tools[0]?.name, 'Read');
  assert.equal(JSON.stringify(view).includes('secret'), false);
  const text = store.gauge(access({ facts: ['claude-code'], text: ['claude-code'] }));
  assert.deepEqual(value(text.readText('t-cc-1', { role: 'tool_input' })).texts.map(item => item.text), ['secret input']);
});

test('what a Gauge gets is a new value each time, and every object and list in it is frozen, all the way down', () => {
  const { store } = made({ toolDetail: 'full' });
  recorded(store, { session: 'cc-1', calls: [call('c1'), call('c2')], tools: [{ call: 'c1', category: 'read', name: 'Read', input: 'in', output: 'out', at: null }] });
  value(store.person.react({ trace: 't-cc-1', call: 1, emoji: GOOD }));
  const gauge = store.gauge(access({ facts: ['claude-code'], text: ['claude-code'] }));
  const answers = {
    trace: value(gauge.readTrace('t-cc-1')), run: value(gauge.readRun('run-1')), list: value(gauge.listTraces({})), keystones: value(gauge.listKeystones({})), text: value(gauge.readText('t-cc-1', {})), status: value(gauge.status()),
  };
  const walked = Object.entries(answers).reduce((sum, [name, answer]) => sum + walkFrozen(answer, name), 0);
  assert.ok(walked > 100, `walked ${walked} nodes`);
  const first = answers.trace;
  assert.notEqual(value(gauge.readTrace('t-cc-1')), first);
  assert.deepEqual(value(gauge.readTrace('t-cc-1')), first);
});

test('a Gauge that tries to change what it was given is stopped, and the next read is the same as the stored data', () => {
  const { store } = made({ toolDetail: 'full' });
  recorded(store, { session: 'cc-1', tools: [{ call: 'c1', category: 'read', name: 'Read', input: 'in', output: 'out', at: null }] });
  const gauge = store.gauge(access({ facts: ['claude-code'] }));
  const before = JSON.stringify(value(store.person.readTrace('t-cc-1')));
  const view = value(gauge.readTrace('t-cc-1')) as unknown as { calls: { prompt: { value: { bytes: number } }; tools: { input: { value: { bytes: number } } }[]; tokens: { input: { value: number } }; redactions: { email: number } }[]; totals: { output: { value: number } } };
  const attempts: (() => void)[] = [
    () => { view.calls[0]!.prompt.value.bytes = 9999; },
    () => { view.calls[0]!.tools[0]!.input.value.bytes = 9999; },
    () => { view.calls[0]!.tokens.input.value = 9999; },
    () => { view.calls[0]!.redactions.email = 9999; },
    () => { view.totals.output.value = 9999; },
    () => { view.calls.length = 0; },
    () => { delete (view.calls[0] as Partial<typeof view.calls[0]>).prompt; },
  ];
  for (const attempt of attempts) assert.throws(attempt, TypeError);
  assert.equal(JSON.stringify(value(store.person.readTrace('t-cc-1'))), before);
  assert.equal(JSON.stringify(value(gauge.readTrace('t-cc-1'))), before);
});

test('only the answer { ok: true } is a grant: every other answer of the check, and a throw, is a refusal for every call', () => {
  const { store } = seeded();
  const answers: [string, () => unknown][] = [
    ["{ ok: 'true' }", () => ({ ok: 'true' })], ['{ ok: 1 }', () => ({ ok: 1 })], ['{ ok: [] }', () => ({ ok: [] })], ['{ ok: {} }', () => ({ ok: {} })], ['{ ok: "yes", reason: "x" }', () => ({ ok: 'yes', reason: 'x' })],
    ['{}', () => ({})], ['undefined', () => undefined], ['null', () => null], ['true', () => true], ['1', () => 1], ['a string', () => 'ok'], ['a promise', () => Promise.resolve({ ok: true })], ['a throw', () => { throw new Error('down'); }],
  ];
  for (const [name, answer] of answers) {
    const gauge = store.gauge({ engines: ['claude-code', 'codex'], check: answer as never });
    const results = [gauge.listTraces({}), gauge.readTrace('t-cc-1'), gauge.readRun('run-1'), gauge.listKeystones({}), gauge.readText('t-cc-1', {}), gauge.status()];
    for (const result of results) assert.deepEqual(result.ok === false && result.code, 'GAUGE_GRANT_MISSING', name);
  }
  const accepted = store.gauge({ engines: ['claude-code'], check: () => ({ ok: true }) });
  assert.equal(accepted.listTraces({}).ok, true);
});

test('a getter on the answer of the check is read once, and an answer whose ok changes between reads cannot grant', () => {
  const { store } = seeded();
  let reads = 0;
  const gauge = store.gauge({ engines: ['claude-code'], check: () => ({ get ok() { reads += 1; return reads > 1; } }) });
  assert.equal(gauge.readTrace('t-cc-1').ok, false);
  assert.equal(reads, 1);
});

test('a call that was filled in place is frozen all the way down too, and a Gauge cannot overwrite its token counts', () => {
  const { store } = made();
  const partial = call('c1', {
    model: gap('not_in_feed'), startedAt: gap('not_in_feed'), endedAt: gap('not_finished'), outcome: gap('not_reported'), prompt: gap('not_in_feed'), response: gap('not_in_feed'),
    tokens: { input: gap('not_in_feed'), output: gap('not_in_feed'), cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_in_feed') },
  });
  recorded(store, { session: 'cc-1', calls: [partial] });
  const done = store.feed.record(input({ session: 'cc-1', calls: [call('c1', { prompt: known('p'), response: known('r') })] }));
  assert.ok(done.ok && done.value.updated === 1);
  const gauge = store.gauge(access({ facts: ['claude-code'] }));
  const view = value(gauge.readTrace('t-cc-1'));
  assert.ok(walkFrozen(view, 'trace') > 20);
  assert.throws(() => { (view.calls[0]!.tokens as { input: unknown }).input = 1; }, TypeError);
  assert.throws(() => { (view.calls[0]!.tokens.output as { value: number }).value = 1; }, TypeError);
  assert.deepEqual(value(store.person.readTrace('t-cc-1')).calls[0]?.tokens.output, known(20));
});
