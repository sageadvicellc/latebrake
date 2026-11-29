// The reads of the person: the views of a trace, a run, and a list, with the rate and the totals made at read time, and the gaps kept. The person reads text too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gap, known } from '../src/known.js';
import { call, input, made, recorded, tool, START } from './store-support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

test('a call is read with every required field, the ids of its trace, and the rate that is made from its tokens and its time', () => {
  const { store } = made();
  const trace = recorded(store);
  const view = value(store.person.readTrace(trace));
  assert.equal(view.trace, 't-session-1');
  assert.deepEqual([view.engine, view.harness, view.session, view.run, view.route], ['claude-code', 'plain-harness', 'session-1', 'run-1', 'A']);
  const [first] = view.calls;
  assert.deepEqual(first, {
    call: 1, engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1',
    model: known('test-model'),
    tokens: { input: known(10), output: known(20), cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_in_feed') },
    startedAt: known(START + 1000), endedAt: known(START + 3000), firstOutputAt: null,
    outcome: known('completed'),
    tokensPerSecond: known(10),
    prompt: known({ bytes: 5, cut: false }), response: known({ bytes: 5, cut: false }),
    reasoningChars: null,
    redactions: { homePath: 0, email: 0, phone: 0, token: 0 },
    reaction: null, reactionEvents: 0,
    tools: [],
  });
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(first), true);
});

test('a call with a missing figure has a rate that is a gap with the reason, and never a zero', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1', { tokens: { ...call('x').tokens, output: gap('not_reported') } }), call('c2', { endedAt: gap('not_finished') })] });
  const view = value(store.person.readTrace(trace));
  assert.deepEqual(view.calls.map(item => item.tokensPerSecond), [gap('not_reported'), gap('not_finished')]);
});

test('the totals of a trace are made at read time, per model, and a gap in one call makes the total a gap', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [
    call('c1', { model: known('model-a'), startedAt: known(START), endedAt: known(START + 2000), tokens: { ...call('x').tokens, input: known(100), output: known(40) } }),
    call('c2', { model: known('model-a'), startedAt: known(START + 5000), endedAt: known(START + 8000), tokens: { ...call('x').tokens, input: known(200), output: known(60) } }),
    call('c3', { model: known('model-b'), tokens: { ...call('x').tokens, input: gap('not_reported'), output: known(7) } }),
  ] });
  const view = value(store.person.readTrace(trace));
  assert.equal(view.totals.calls, 3);
  assert.deepEqual(view.totals.input, gap('not_reported'));
  assert.deepEqual(view.totals.output, known(107));
  const rows = Object.fromEntries(view.models.map(row => [row.model ?? 'unknown', row.totals]));
  assert.deepEqual(rows['model-a']?.input, known(300));
  assert.deepEqual(rows['model-a']?.tokensPerSecond, known(20));
  assert.deepEqual(rows['model-b']?.input, gap('not_reported'));
});

test('a trace read says how many parts were redacted, in total', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1', { prompt: known('mail a.b@example.invalid') }), call('c2', { response: known('at /Users/x9/y and /Users/x9/z') })] });
  const view = value(store.person.readTrace(trace));
  assert.equal(view.redactions, 3);
  assert.deepEqual(view.calls.map(item => item.redactions.email + item.redactions.homePath), [1, 2]);
});

test('the person reads the text of a call, and a facts read never holds it', () => {
  const { store } = made();
  const trace = recorded(store, { calls: [call('c1', { prompt: known('the prompt'), response: known('the reply') })] });
  assert.equal(JSON.stringify(value(store.person.readTrace(trace))).includes('the prompt'), false);
  const text = value(store.person.readText(trace, {}));
  assert.deepEqual(text, { trace, deleted: false, texts: [
    { event: 1, call: 1, role: 'prompt', text: 'the prompt', cut: false, redactions: 0 },
    { event: 1, call: 1, role: 'reply', text: 'the reply', cut: false, redactions: 0 },
  ] });
  assert.deepEqual(value(store.person.readText(trace, { role: 'reply' })).texts.map(item => item.text), ['the reply']);
  assert.deepEqual(value(store.person.readText(trace, { call: 1 })).texts.length, 2);
  assert.deepEqual(value(store.person.readText(trace, { call: 2 })).texts, []);
  assert.deepEqual(store.person.readText(trace, { role: 'poem' } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'query' });
  assert.deepEqual(store.person.readText(trace, { call: 0 } as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'call' });
});

test('a tool call is read with its category, its name at the detail names, and its text marks at full', () => {
  const { store } = made({ toolDetail: 'full' });
  const trace = recorded(store, { tools: [tool()] });
  const view = value(store.person.readTrace(trace));
  assert.deepEqual(view.calls[0]?.tools, [{ event: 2, call: 1, category: 'read', name: 'Read', input: known({ bytes: 21, cut: false }), output: known({ bytes: 9, cut: false }), at: START + 2000, redactions: { homePath: 0, email: 0, phone: 0, token: 0 } }]);
  assert.deepEqual(view.tools.length, 1);
  const text = value(store.person.readText(trace, {}));
  assert.deepEqual(text.texts.filter(item => item.role.startsWith('tool')).map(item => [item.event, item.call, item.role]), [[2, 1, 'tool_input'], [2, 1, 'tool_output']]);
});

test('a run groups the sessions that took part, with one row for each engine and model, and never a sum across engines', () => {
  const { store } = made();
  recorded(store, { session: 'session-a', engine: 'claude-code', calls: [call('c1', { model: known('same-model') })] });
  recorded(store, { session: 'session-b', engine: 'codex', calls: [call('c1', { model: known('same-model') })] });
  recorded(store, { session: 'session-c', engine: 'codex', run: 'run-2', calls: [call('c1')] });
  const run = value(store.person.readRun('run-1'));
  assert.deepEqual(run.traces.map(item => item.trace), ['t-session-a', 't-session-b']);
  assert.deepEqual(run.rows.map(row => [row.engine, row.model]), [['claude-code', 'same-model'], ['codex', 'same-model']]);
  assert.deepEqual(run.rows.map(row => row.totals.output), [known(20), known(20)]);
  assert.equal(value(store.person.readRun('run-2')).traces.length, 1);
  assert.deepEqual(store.person.readRun('run-3'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(store.person.readRun('Run 3'), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'run' });
});

test('a list is newest first, with the last event time, and a page of any size reads the whole list with no repeat and no gap', () => {
  const { store } = made();
  for (let n = 1; n <= 7; n += 1) recorded(store, { session: `session-${n}`, calls: [call('c1', { endedAt: known(START + (n % 4) * 1000) })] });
  const full = value(store.person.listTraces({ limit: 200 }));
  assert.deepEqual(full.traces.map(item => item.trace), ['t-session-3', 't-session-7', 't-session-2', 't-session-6', 't-session-1', 't-session-5', 't-session-4']);
  assert.equal(full.next, null);
  for (const limit of [1, 2, 3, 7, 50]) {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 20; guard += 1) {
      const page: { traces: readonly { trace: string }[]; next: string | null } = value(store.person.listTraces(cursor === null ? { limit } : { limit, cursor }));
      seen.push(...page.traces.map(item => item.trace));
      cursor = page.next;
      if (cursor === null) break;
    }
    assert.deepEqual(seen, full.traces.map(item => item.trace), `limit ${limit}`);
  }
});

test('a list can be narrowed by run, session, engine, and pin, and the default page is 50', () => {
  const { store } = made();
  for (let n = 1; n <= 60; n += 1) recorded(store, { session: `s-${n}`, run: n <= 30 ? 'run-1' : 'run-2', engine: n % 2 === 0 ? 'codex' : 'claude-code' });
  assert.equal(value(store.person.listTraces({})).traces.length, 50);
  assert.notEqual(value(store.person.listTraces({})).next, null);
  assert.equal(value(store.person.listTraces({ run: 'run-1', limit: 200 })).traces.length, 30);
  assert.equal(value(store.person.listTraces({ run: 'run-1', engine: 'codex', limit: 200 })).traces.length, 15);
  assert.deepEqual(value(store.person.listTraces({ session: 's-5' })).traces.map(item => item.trace), ['t-s-5']);
  assert.equal(value(store.person.listTraces({ pinned: true })).traces.length, 0);
});

test('a bad query is refused with the part that is wrong', () => {
  const { store } = made();
  const reason = (query: unknown) => { const result = store.person.listTraces(query as never); return result.ok ? 'ok' : 'reason' in result ? result.reason : result.code; };
  assert.equal(reason({ limit: 0 }), 'limit');
  assert.equal(reason({ limit: 201 }), 'limit');
  assert.equal(reason({ limit: 1.5 }), 'limit');
  assert.equal(reason({ limit: '5' }), 'limit');
  assert.equal(reason({ cursor: 'garbage' }), 'cursor');
  assert.equal(reason({ cursor: 5 }), 'cursor');
  assert.equal(reason({ run: 'Run 1' }), 'query');
  assert.equal(reason({ pinned: 'yes' }), 'query');
  assert.equal(reason({ extra: 1 }), 'query');
  assert.equal(reason(null), 'query');
  assert.equal(reason([]), 'query');
  assert.equal(reason(undefined), 'ok');
  assert.equal(reason({}), 'ok');
});

test('a trace id that is not well formed is refused, and one that is well formed and absent is unknown', () => {
  const { store } = made();
  assert.deepEqual(store.person.readTrace('nope'), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'trace' });
  assert.deepEqual(store.person.readTrace(5 as never), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'trace' });
  assert.deepEqual(store.person.readTrace('t-missing'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
  assert.deepEqual(store.person.readTrace('t-__proto__'), { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'trace' });
  assert.deepEqual(store.person.readTrace('t-constructor'), { ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
});

test('the status counts what is stored, and the settings are the safe ones by default', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { prompt: known('mail a.b@example.invalid') })] });
  const status = value(store.person.status());
  assert.deepEqual({ ...status, bytes: 0, textBytes: 0 }, {
    enabled: true, retentionDays: 30, toolDetail: 'categories', captureText: true, traces: 1, runs: 1, keystones: 0, redactions: 1, textDeletedTraces: 0, bytes: 0, textBytes: 0,
  });
  assert.ok(status.bytes > 0);
  assert.ok(status.textBytes > 0);
  const fresh = made({ enabled: false }).store.person.settings();
  assert.deepEqual(fresh, { enabled: false, retentionDays: 30, toolDetail: 'categories', captureText: true });
});
