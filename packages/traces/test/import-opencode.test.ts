// The OpenCode importer reads the stored session (`opencode export`), which holds a superset of the stream. OpenCode counts reasoning tokens inside its output tokens and reports 0 for them, so the importer
// looks at the reasoning part: it does not turn that part into a token count (a count of characters is not a count of tokens), it records that the reasoning is lumped in the output, and how long the reasoning text is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { importOpenCode } from '../src/import-opencode.js';
import { gap, known } from '../src/known.js';
import { fixture, identityIn } from './support.js';
import { made } from './store-support.js';

const base = Date.parse('2026-11-20T12:00:00.000Z');
const session = fixture('opencode-export.json');
const imported = (options = {}, text = session) => {
  const result = importOpenCode(text, options);
  assert.ok(result.ok);
  return result;
};

test('the session gives one model call for each assistant message, in order', () => {
  const result = imported();
  assert.deepEqual(result.calls.map(call => call.key), ['msg_a1', 'msg_a2', 'msg_a3', 'msg_a4']);
  assert.equal(result.malformed, 0);
  assert.deepEqual(result.feeds, ['engine-log']);
});

test('a call holds the prompt, the reply, the model, the tokens, the times, and the outcome', () => {
  const [call] = imported().calls;
  assert.deepEqual(call, {
    key: 'msg_a1',
    model: known('gpt-oss-20b'),
    tokens: { input: known(2064), output: known(33), cacheRead: known(4), cacheWrite: known(0), reasoning: gap('lumped_in_output') },
    startedAt: known(base + 100),
    endedAt: known(base + 3100),
    firstOutputAt: base + 2500,
    outcome: known('completed'),
    prompt: known('Reply with the single word: ok'),
    response: known('ok'),
    reasoningChars: 'The user wants one word, so I answer ok.'.length,
  });
});

test('reasoning tokens read 0 in the engine, so a call with a reasoning part has the gap lumped_in_output, and a call with none has a real 0', () => {
  const calls = imported().calls;
  assert.deepEqual(calls[0]?.tokens.reasoning, gap('lumped_in_output'));
  assert.deepEqual(calls[1]?.tokens.reasoning, known(0));
  assert.equal(calls[1]?.reasoningChars, null);
});

test('reasoning tokens that the engine does report are kept as they are', () => {
  assert.deepEqual(imported().calls[3]?.tokens.reasoning, known(12));
});

test('the reasoning text is never kept: only how long it is', () => {
  assert.equal(JSON.stringify(imported()).includes('The user wants one word'), false);
});

test('the prompt of a call is the message that it answers, found by its parent, and the reply is the text parts', () => {
  const calls = imported().calls;
  assert.deepEqual(calls[1]?.prompt, known('Run ls in /Users/other-user/proj and mail pasted.contact@example.invalid'));
  assert.deepEqual(calls[3]?.prompt, calls[1]?.prompt);
  assert.deepEqual(calls[1]?.response, known('Running ls.'));
  assert.deepEqual(calls[3]?.response, known('Done.'));
});

test('a stored error is a failed call with no end time and no reply, and the text of the error is not kept', () => {
  const failed = imported().calls[2];
  assert.ok(failed);
  assert.deepEqual(failed.outcome, known('failed'));
  assert.deepEqual(failed.endedAt, gap('not_finished'));
  assert.deepEqual(failed.startedAt, known(base + 12_200));
  assert.deepEqual(failed.response, gap('not_reported'));
  assert.deepEqual(failed.tokens.output, known(0));
  assert.equal(JSON.stringify(imported()).includes('Unauthorized'), false);
  assert.equal(JSON.stringify(imported()).includes('401'), false);
});

test('the finish reason gives the outcome: a stop or a tool call completed, a length limit truncated, and a reason that is not known is malformed', () => {
  const edit = (finish: unknown) => {
    const copy = JSON.parse(session) as { messages: { info: { finish?: unknown } }[] };
    copy.messages[1]!.info.finish = finish;
    return importOpenCode(JSON.stringify(copy));
  };
  const outcomeOf = (finish: unknown) => { const result = edit(finish); assert.ok(result.ok); return result.calls[0]?.outcome; };
  assert.deepEqual(outcomeOf('stop'), known('completed'));
  assert.deepEqual(outcomeOf('tool-calls'), known('completed'));
  assert.deepEqual(outcomeOf('length'), known('truncated'));
  assert.deepEqual(outcomeOf('abort'), known('cancelled'));
  assert.deepEqual(outcomeOf('banana'), gap('malformed'));
  assert.deepEqual(outcomeOf(undefined), gap('not_reported'));
});

test('a tool part keeps its category at the default, its name at names, and its input and output at full', () => {
  assert.deepEqual(imported().tools, [{ call: 'msg_a2', category: 'shell', name: null, input: null, output: null, at: null }]);
  assert.deepEqual(imported({ toolDetail: 'names' }).tools, [{ call: 'msg_a2', category: 'shell', name: 'bash', input: null, output: null, at: null }]);
  assert.deepEqual(imported({ toolDetail: 'full' }).tools, [{ call: 'msg_a2', category: 'shell', name: 'bash', input: '{"command":"ls /Users/other-user/proj"}', output: 'a.txt\nb.txt', at: null }]);
});

test('with text capture off no text is read', () => {
  for (const call of imported({ captureText: false }).calls) {
    assert.deepEqual(call.prompt, gap('text_off'));
    assert.deepEqual(call.response, gap('text_off'));
  }
});

test('no identity field of the session is copied: not the folder, the project, the slug, the title, the version, or the session id', () => {
  for (const toolDetail of ['categories', 'names', 'full'] as const) assert.deepEqual(identityIn(imported({ toolDetail })), [], toolDetail);
});

test('a text that is not JSON gives no call and one malformed line, and a text that is not text or is too large is refused', () => {
  const result = importOpenCode('not json');
  assert.ok(result.ok);
  assert.deepEqual([result.calls, result.malformed], [[], 1]);
  const empty = importOpenCode('{}');
  assert.ok(empty.ok);
  assert.deepEqual(empty.calls, []);
  assert.deepEqual(importOpenCode(7 as unknown as string), { ok: false, reason: 'request' });
  assert.deepEqual(importOpenCode('x'.repeat(64 * 1024 * 1024 + 1)), { ok: false, reason: 'too_large' });
});

test('a hostile session does not reach a prototype, and a message that is not a record is skipped and counted', () => {
  const hostile = '{"messages":[5,{"info":{"id":"m","role":"assistant","tokens":{"__proto__":{"input":9},"output":1}},"parts":[{"type":"text","text":"x"}]}]}';
  const result = importOpenCode(hostile);
  assert.ok(result.ok);
  assert.equal(result.malformed, 1);
  assert.deepEqual(result.calls[0]?.tokens.input, gap('not_reported'));
  assert.deepEqual(result.calls[0]?.tokens.output, known(1));
});

test('a time in the session that the store cannot hold is a gap, and the record is accepted', () => {
  const copy = JSON.parse(session) as { messages: { info: { time: Record<string, number> } }[] };
  copy.messages[1]!.info.time['completed'] = 9e15;
  copy.messages[1]!.info.time['created'] = -5;
  const result = importOpenCode(JSON.stringify(copy));
  assert.ok(result.ok);
  assert.deepEqual(result.calls[0]?.endedAt, gap('malformed'));
  assert.deepEqual(result.calls[0]?.startedAt, gap('malformed'));
  const { store } = made();
  const done = store.feed.record({ engine: 'opencode', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: result.feeds, calls: result.calls, tools: result.tools, skippedLines: 0, truncatedCalls: 0, truncatedTools: 0 });
  assert.equal(done.ok, true);
});

test('an assistant message whose id is longer than the store allows is skipped and counted', () => {
  const copy = JSON.parse(session) as { messages: { info: { id: string } }[] };
  copy.messages[1]!.info.id = 'm'.repeat(300);
  const result = importOpenCode(JSON.stringify(copy));
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(call => call.key), ['msg_a2', 'msg_a3', 'msg_a4']);
  assert.equal(result.malformed, 1);
});

test('a parent that does not resolve gives a gap and never the last user message, also when the user message comes after the reply', () => {
  const user = (id: string, text: string) => ({ info: { id, role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text }] });
  const assistant = (id: string, parentID?: string) => ({ info: { id, role: 'assistant', ...(parentID === undefined ? {} : { parentID }), modelID: 'm', time: { created: 2, completed: 3 }, finish: 'stop', tokens: { input: 1, output: 1, cache: { read: 0, write: 0 }, reasoning: 0 } }, parts: [{ type: 'text', text: 'reply' }] });
  const messages = [user('u1', 'first'), assistant('a1', 'u9'), assistant('a2', 'u2'), user('u2', 'second'), assistant('a3'), assistant('a4', 'u1')];
  const result = importOpenCode(JSON.stringify({ messages }));
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(call => [call.key, call.prompt]), [['a1', gap('not_in_feed')], ['a2', gap('not_in_feed')], ['a3', gap('not_in_feed')], ['a4', known('first')]]);
});
