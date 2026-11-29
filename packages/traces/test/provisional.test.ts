// A call that is still running is provisional: its end or its outcome is a gap. A copy of it that has the end known replaces it, in its place, and keeps its number. A call that is complete and differs stays conflicting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { importClaudeCode } from '../src/import-claude-code.js';
import { importCodex } from '../src/import-codex.js';
import { importOpenCode } from '../src/import-opencode.js';
import { gap, known } from '../src/known.js';
import { call, DAY, input, made, recorded, START, wrote } from './store-support.js';
import { fixture } from './support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

test('a call whose outcome is a gap is replaced by a copy that has the end known, in its place, with the values that differ taken from the copy', () => {
  const { store, time } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), prompt: known('the prompt'), response: known('half a rep'), tokens: { ...call('x').tokens, output: known(3) }, endedAt: known(START + 1500) }), call('c2')] });
  time.advance(DAY);
  const done = store.feed.record(input({ calls: [call('c1', { prompt: known('the prompt'), response: known('half a reply, and the rest'), tokens: { ...call('x').tokens, output: known(25) } }), call('c2')] }));
  assert.deepEqual(done, wrote({ trace: 't-session-1', updated: 1, duplicates: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls.map(item => item.call), [1, 2]);
  assert.deepEqual(view.calls[0]?.tokens.output, known(25));
  assert.deepEqual(view.calls[0]?.outcome, known('completed'));
  assert.deepEqual(view.calls[0]?.endedAt, known(START + 3000));
  assert.equal(view.writtenAt, START + DAY);
  const text = value(store.person.readText('t-session-1', { call: 1 }));
  assert.deepEqual(text.texts.map(item => [item.role, item.text]), [['prompt', 'the prompt'], ['reply', 'half a reply, and the rest']]);
  assert.equal(value(store.person.rawLines('t-session-1')).text.length, 4 - 2 + 2, 'the replaced reply is gone from the text file, and the prompt is not written twice');
});

test('a copy that has fewer known fields does not take them from a provisional call, and a provisional call is not replaced by a copy with no end', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported') })] });
  const thin = call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported'), model: gap('not_in_feed'), tokens: { ...call('x').tokens, output: known(99) } });
  assert.deepEqual(store.feed.record(input({ calls: [thin] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(20));
  assert.deepEqual(view.calls[0]?.model, known('test-model'));
});

test('a provisional call that comes again with no end and a gap that it fills is filled, and what differs is not a veto', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported'), model: gap('not_in_feed') })] });
  const next = call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported'), tokens: { ...call('x').tokens, output: known(77) } });
  assert.deepEqual(store.feed.record(input({ calls: [next] })), wrote({ trace: 't-session-1', updated: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.model, known('test-model'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(20), 'a known count of the stored call stays when the copy has no end');
});

test('a complete call that differs stays conflicting, and nothing is written', () => {
  const { store } = made();
  recorded(store);
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { tokens: { ...call('x').tokens, output: known(99) } })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
});

const part = (time: string, usage: object, stop?: string) => JSON.stringify({ type: 'assistant', requestId: 'r', timestamp: time, message: { id: 'm1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'x' }], ...(stop === undefined ? {} : { stop_reason: stop }), usage } });
const record = (engine: string, result: { ok: true; feeds: never; calls: never; tools: never; malformed: number; truncatedCalls: number; truncatedTools: number }) => ({
  engine, harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A' as const, feeds: result.feeds, calls: result.calls, tools: result.tools, skippedLines: result.malformed, truncatedCalls: result.truncatedCalls, truncatedTools: result.truncatedTools,
});

test('Claude Code: a reply read while it was running, and read again when it ended, is one call, filled in', () => {
  const { store } = made();
  const first = importClaudeCode(['{"type":"user","message":{"content":"prompt"}}', part('2026-11-20T10:00:05.000Z', { input_tokens: 5, output_tokens: 1 })].join('\n'));
  const second = importClaudeCode(['{"type":"user","message":{"content":"prompt"}}', part('2026-11-20T10:00:05.000Z', { input_tokens: 5, output_tokens: 1 }), part('2026-11-20T10:00:08.000Z', { input_tokens: 5, output_tokens: 25 }, 'end_turn')].join('\n'));
  assert.ok(first.ok && second.ok);
  assert.equal(value(store.feed.record(record('claude-code', first as never))).written, 1);
  assert.equal(value(store.feed.record(record('claude-code', second as never))).updated, 1);
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual([view.calls.length, view.calls[0]?.tokens.output, view.calls[0]?.outcome], [1, known(25), known('completed')]);
});

test('OpenCode: a message read while it was running, and read again when it finished, is one call, filled in', () => {
  const { store } = made();
  const running = JSON.parse(fixture('opencode-export.json')) as { messages: { info: Record<string, unknown> }[] };
  const info = running.messages[1]!.info;
  delete (info['time'] as Record<string, unknown>)['completed'];
  delete info['finish'];
  (info['tokens'] as Record<string, unknown>)['output'] = 5;
  const first = importOpenCode(JSON.stringify(running)), final = importOpenCode(fixture('opencode-export.json'));
  assert.ok(first.ok && final.ok);
  assert.ok(value(store.feed.record(record('opencode', first as never))).written >= 1);
  assert.equal(value(store.feed.record(record('opencode', final as never))).updated, 1);
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(33));
  assert.deepEqual(view.calls[0]?.outcome, known('completed'));
});

test('Codex: a rollout that was cut, and the whole rollout read after it, give one call for each usage record, with the last one filled in', () => {
  const { store } = made();
  const rollout = fixture('codex-rollout.jsonl'), stream = fixture('codex-stream.jsonl');
  const lines = rollout.split('\n');
  const cutAt = lines.findIndex(line => line.includes('token_usage_record'));
  const cut = importCodex({ rollout: lines.slice(0, cutAt).join('\n') });
  const full = importCodex({ rollout, stream });
  assert.ok(cut.ok && full.ok);
  assert.equal(cut.calls.length, 1);
  assert.deepEqual(cut.calls[0]?.tokens.output, gap('not_in_feed'));
  assert.equal(value(store.feed.record(record('codex', cut as never))).written, 1);
  const done = value(store.feed.record(record('codex', full as never)));
  assert.deepEqual([done.updated, done.written, done.conflicting], [1, 3, 0]);
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(12));
  assert.deepEqual(view.calls[0]?.outcome, known('completed'));
});
