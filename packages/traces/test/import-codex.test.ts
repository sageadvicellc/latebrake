// The Codex importer reads two feeds together. The rollout log holds the prompt, the reply, the model, the tokens, and the times, and holds no outcome. The `--json` stream of `codex exec` holds the outcome. The importer joins
// them by thread and by turn, and a trace records both feeds. The fixtures are synthetic and shaped by the capture check of workbench issue 701.
import test from 'node:test';
import assert from 'node:assert/strict';
import { importCodex } from '../src/import-codex.js';
import { gap, known } from '../src/known.js';
import { fixture, identityIn } from './support.js';

const at = (iso: string): number => Date.parse(iso);
const rollout = fixture('codex-rollout.jsonl');
const stream = fixture('codex-stream.jsonl');
const failedStream = fixture('codex-stream-failed.jsonl');
const imported = (input: { rollout: string; stream?: string }, options = {}) => {
  const result = importCodex(input, options);
  assert.ok(result.ok);
  return result;
};

test('the rollout gives three model calls, one for each usage record, keyed by the turn and the place in it', () => {
  const result = imported({ rollout, stream });
  assert.deepEqual(result.calls.map(call => call.key), ['turn-1:1', 'turn-2:1', 'turn-2:2']);
  assert.equal(result.malformed, 1);
  assert.deepEqual(result.feeds, ['engine-log', 'codex-stream']);
});

test('a call holds the prompt, the reply, the model, the tokens with cache and reasoning, the times, and the outcome from the stream', () => {
  const [call] = imported({ rollout, stream }).calls;
  assert.deepEqual(call, {
    key: 'turn-1:1',
    model: known('gpt-6-luna'),
    tokens: { input: known(2100), output: known(12), cacheRead: known(1800), cacheWrite: known(0), reasoning: known(8) },
    startedAt: known(at('2026-11-20T11:00:02.000Z')),
    endedAt: known(at('2026-11-20T11:00:04.000Z')),
    firstOutputAt: at('2026-11-20T11:00:02.900Z'),
    outcome: known('completed'),
    prompt: known('Reply with the single word: ok'),
    response: known('ok'),
    reasoningChars: null,
  });
});

test('a turn with a tool call between two model calls gives two calls: the first has no reply, and the second starts where the first ended', () => {
  const [, first, second] = imported({ rollout, stream }).calls;
  assert.ok(first && second);
  assert.deepEqual(first.response, known(''));
  assert.deepEqual(first.prompt, known('List the files in this folder'));
  assert.deepEqual(first.tokens, { input: known(2200), output: known(30), cacheRead: known(2000), cacheWrite: gap('not_reported'), reasoning: known(0) });
  assert.deepEqual(first.startedAt, known(at('2026-11-20T11:10:00.000Z')));
  assert.deepEqual(first.endedAt, known(at('2026-11-20T11:10:02.500Z')));
  assert.equal(first.firstOutputAt, at('2026-11-20T11:10:01.200Z'));
  assert.deepEqual(first.outcome, known('completed'));
  assert.deepEqual(second.response, known('There are two entries.'));
  assert.deepEqual(second.prompt, first.prompt);
  assert.deepEqual(second.startedAt, first.endedAt);
  assert.deepEqual(second.endedAt, known(at('2026-11-20T11:10:06.000Z')));
  assert.equal(second.firstOutputAt, null);
  assert.deepEqual(second.outcome, known('completed'));
});

test('the outcome of the last call of a turn is the outcome of the turn in the stream, so a failed turn is failed', () => {
  const calls = imported({ rollout, stream: failedStream }).calls;
  assert.deepEqual(calls.map(call => call.outcome), [known('completed'), known('completed'), known('failed')]);
  assert.equal(JSON.stringify(imported({ rollout, stream: failedStream })).includes('disconnected'), false, 'the error text of the stream is not kept');
});

test('with no stream the outcome of each last call is a gap that says the feed has none, and the feed list has the log only', () => {
  const result = imported({ rollout });
  assert.deepEqual(result.calls.map(call => call.outcome), [gap('not_in_feed'), known('completed'), gap('not_in_feed')]);
  assert.deepEqual(result.feeds, ['engine-log']);
});

test('a stream of another thread is not joined, so the outcome is malformed and the stream is not a feed of the trace', () => {
  const other = stream.replace('cx-fixture-thread-0001', 'cx-other-thread-0002');
  const result = imported({ rollout, stream: other });
  assert.deepEqual(result.calls.map(call => call.outcome), [gap('malformed'), known('completed'), gap('malformed')]);
  assert.deepEqual(result.feeds, ['engine-log']);
});

test('a stream is joined only when it has as many turns as the rollout: a shorter one, and a longer one, leave every outcome malformed and are not a feed of the trace', () => {
  const lines = stream.trim().split('\n');
  const short = importCodex({ rollout, stream: lines.slice(0, 4).join('\n') });
  assert.ok(short.ok);
  assert.deepEqual(short.calls.map(call => call.outcome), [gap('malformed'), known('completed'), gap('malformed')]);
  assert.deepEqual(short.feeds, ['engine-log']);
  const long = importCodex({ rollout, stream: `${lines.join('\n')}\n{"type":"turn.started"}\n{"type":"turn.completed"}` });
  assert.ok(long.ok);
  assert.deepEqual(long.calls.map(call => call.outcome), [gap('malformed'), known('completed'), gap('malformed')]);
  assert.deepEqual(long.feeds, ['engine-log']);
  assert.equal(JSON.stringify(long.calls).includes('"outcome":{"known":true,"value":"failed"'), false);
});

test('a stream with as many turns, where the last turn has no end, is joined, and that turn is not finished', () => {
  const lines = stream.trim().split('\n');
  const open = importCodex({ rollout, stream: lines.slice(0, 5).join('\n') });
  assert.ok(open.ok);
  assert.deepEqual(open.calls.map(call => call.outcome), [known('completed'), known('completed'), gap('not_finished')]);
  assert.deepEqual(open.feeds, ['engine-log', 'codex-stream']);
});

test('a turn that the engine aborted is cancelled, whatever the stream says', () => {
  const log = [
    '{"timestamp":"2026-11-20T11:20:00.000Z","type":"turn_context","payload":{"turn_id":"t9","model":"gpt-6-luna"}}',
    `{"timestamp":"2026-11-20T11:20:00.010Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t9","started_at":${at('2026-11-20T11:20:00.000Z') / 1000}}}`,
    '{"timestamp":"2026-11-20T11:20:00.100Z","type":"event_msg","payload":{"type":"item_completed","turn_id":"t9","item":{"type":"UserMessage","content":[{"type":"input_text","text":"Stop me"}]}}}',
    '{"timestamp":"2026-11-20T11:20:03.000Z","type":"event_msg","payload":{"type":"turn_aborted","turn_id":"t9"}}',
  ].join('\n');
  const result = imported({ rollout: log });
  assert.equal(result.calls.length, 1);
  const [call] = result.calls;
  assert.equal(call?.key, 't9:1');
  assert.deepEqual(call?.outcome, known('cancelled'));
  assert.deepEqual(call?.tokens.output, gap('not_in_feed'));
  assert.deepEqual(call?.endedAt, known(at('2026-11-20T11:20:03.000Z')));
  assert.deepEqual(call?.response, gap('not_in_feed'), 'a turn that was aborted before any reply has no reply in the feed');
});

test('a tool call keeps its category at the default, its name at names, and its arguments and output at full', () => {
  assert.deepEqual(imported({ rollout, stream }).tools, [{ call: 'turn-2:1', category: 'shell', name: null, input: null, output: null, at: at('2026-11-20T11:10:02.000Z') }]);
  assert.deepEqual(imported({ rollout, stream }, { toolDetail: 'names' }).tools[0], { call: 'turn-2:1', category: 'shell', name: 'shell', input: null, output: null, at: at('2026-11-20T11:10:02.000Z') });
  assert.deepEqual(imported({ rollout, stream }, { toolDetail: 'full' }).tools[0], {
    call: 'turn-2:1', category: 'shell', name: 'shell', input: '{"command":["ls","-la"],"workdir":"/Users/fixture-user/work/demo"}', output: 'README.md\nsrc', at: at('2026-11-20T11:10:02.000Z'),
  });
});

test('with text capture off no text is read', () => {
  for (const call of imported({ rollout, stream }, { captureText: false }).calls) {
    assert.deepEqual(call.prompt, gap('text_off'));
    assert.deepEqual(call.response, gap('text_off'));
  }
});

test('no identity field of the rollout or the stream is copied: not the creator ids, the folders, the plan, the limit, the time zone, or the thread', () => {
  assert.deepEqual(identityIn(imported({ rollout, stream })), []);
  assert.deepEqual(identityIn(imported({ rollout, stream: failedStream })), []);
  assert.deepEqual(identityIn(imported({ rollout, stream }, { toolDetail: 'names' })), []);
});

test('a usage record with no turn_context has no model, and a rollout of no usage gives no call', () => {
  const bare = '{"timestamp":"2026-11-20T11:30:00.000Z","type":"event_msg","payload":{"type":"token_usage_record","turn_id":"t1","usage":{"input_tokens":5,"output_tokens":6}}}';
  const result = imported({ rollout: bare });
  assert.deepEqual(result.calls[0]?.model, gap('not_in_feed'));
  assert.deepEqual(result.calls[0]?.tokens.cacheRead, gap('not_reported'));
  assert.deepEqual(imported({ rollout: '' }).calls, []);
  assert.deepEqual(imported({ rollout: '{"type":"session_meta","payload":{"id":"x"}}' }).calls, []);
});

test('an input that is not a record of two texts, or a log over the cap, is refused with a reason', () => {
  assert.deepEqual(importCodex(null as unknown as { rollout: string }), { ok: false, reason: 'request' });
  assert.deepEqual(importCodex({ rollout: 5 } as unknown as { rollout: string }), { ok: false, reason: 'request' });
  assert.deepEqual(importCodex({ rollout, stream: 5 } as unknown as { rollout: string }), { ok: false, reason: 'request' });
  assert.deepEqual(importCodex({ rollout: 'x'.repeat(64 * 1024 * 1024 + 1) }), { ok: false, reason: 'too_large' });
});

test('a hostile rollout does not reach a prototype', () => {
  const hostile = '{"type":"event_msg","payload":{"type":"token_usage_record","turn_id":"__proto__","usage":{"__proto__":{"input_tokens":9},"output_tokens":1}}}';
  const result = imported({ rollout: hostile });
  assert.equal(result.calls[0]?.key, '__proto__:1');
  assert.deepEqual(result.calls[0]?.tokens.input, gap('not_reported'));
  assert.equal(({} as Record<string, unknown>)['input_tokens'], undefined);
});

test('the lines of the stream that cannot be read are counted with the lines of the rollout', () => {
  const result = importCodex({ rollout, stream: `${stream}not json\n{"type":"turn.started"` });
  assert.ok(result.ok);
  assert.equal(result.malformed, 3);
  assert.deepEqual(result.feeds, ['engine-log', 'codex-stream']);
});

test('a line of the rollout that was lost to the line cap leaves the prompt and the reply of the call that was being read a gap, and the calls before it and after it stay known', () => {
  const big = JSON.stringify({ timestamp: '2026-11-20T11:10:03.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'call-1', output: 'x'.repeat(5 * 1024 * 1024) } });
  const lines = rollout.split('\n');
  const at = lines.findIndex(item => item.includes('function_call_output'));
  const cut = [...lines.slice(0, at), big, ...lines.slice(at + 1)].join('\n');
  const result = importCodex({ rollout: cut, stream });
  assert.ok(result.ok);
  assert.equal(result.malformed, 2);
  assert.deepEqual(result.calls.map(call => [call.prompt.known, call.response.known]), [[true, true], [true, true], [false, false]]);
  assert.deepEqual(result.calls[2]?.prompt, gap('malformed'));
  assert.deepEqual(result.calls[1]?.response, known(''));
});

test('a rollout cut after the prompt gives the call a response that is a gap and not a known empty text, and a lost line at the end poisons the call that is open', () => {
  const lines = rollout.split('\n');
  const upToPrompt = lines.findIndex(item => item.includes('AgentMessage'));
  const cut = importCodex({ rollout: lines.slice(0, upToPrompt).join('\n') });
  assert.ok(cut.ok);
  assert.equal(cut.calls.length, 1);
  assert.deepEqual(cut.calls[0]?.prompt, known('Reply with the single word: ok'));
  assert.deepEqual(cut.calls[0]?.response, gap('not_in_feed'));
  const lost = importCodex({ rollout: [...lines.slice(0, upToPrompt), 'not json'].join('\n') });
  assert.ok(lost.ok);
  assert.deepEqual(lost.calls[0]?.prompt, gap('malformed'));
});

const ev = (payload: object) => JSON.stringify({ timestamp: '2026-11-20T11:00:00.000Z', type: 'event_msg', payload });
const started = (id: string) => ev({ type: 'task_started', turn_id: id, started_at: 1795172402 });
const said = (id: string, text: string) => ev({ type: 'item_completed', turn_id: id, item: { type: 'UserMessage', content: [{ type: 'input_text', text }] } });
const answered = (id: string, text: string) => ev({ type: 'item_completed', turn_id: id, item: { type: 'AgentMessage', content: [{ type: 'output_text', text }] } });
const used = (id: string) => ev({ type: 'token_usage_record', turn_id: id, usage: { input_tokens: 1, output_tokens: 2 } });
const ended = (id: string) => ev({ type: 'task_complete', turn_id: id });
const turn = (id: string) => [started(id), said(id, `ask ${id}`), answered(id, `answer ${id}`), used(id), ended(id)];
const states = (lines: string[]) => {
  const result = imported({ rollout: lines.join('\n') });
  return result.calls.map(item => [item.key, item.prompt.known, item.response.known]);
};

test('a lost line before the first turn is the lost start of the first call, and poisons that call only', () => {
  assert.deepEqual(states(['not json', ...turn('t1'), ...turn('t2')]), [['t1:1', false, false], ['t2:1', true, true]]);
});

test('a lost line between two turns poisons the first call of the turn after it, and not the last call of the turn before it', () => {
  assert.deepEqual(states([...turn('t1'), 'not json', ...turn('t2'), ...turn('t3')]), [['t1:1', true, true], ['t2:1', false, false], ['t3:1', true, true]]);
});

test('a lost line after the last call of a turn, before the turn ends, poisons the last call of that turn', () => {
  const lines = [started('t1'), said('t1', 'ask'), answered('t1', 'one'), used('t1'), 'not json', ended('t1'), ...turn('t2')];
  assert.deepEqual(states(lines), [['t1:1', false, false], ['t2:1', true, true]]);
});

test('a lost line inside a call poisons that call, and a later call of the same turn stays known', () => {
  const lines = [started('t1'), said('t1', 'ask'), answered('t1', 'one'), 'not json', used('t1'), answered('t1', 'two'), used('t1'), ended('t1')];
  assert.deepEqual(states(lines), [['t1:1', false, false], ['t1:2', true, true]]);
});

test('a lost line in a turn that has no call is the lost start of the first call of the next turn', () => {
  assert.deepEqual(states([started('t1'), 'not json', ended('t1'), ...turn('t2'), ...turn('t3')]), [['t2:1', false, false], ['t3:1', true, true]]);
});
