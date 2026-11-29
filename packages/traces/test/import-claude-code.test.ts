// The Claude Code importer reads the engine's own log (one JSON object a line) through an allow-list. The fixture is a synthetic log shaped by the capture check of workbench issue 701: it holds identity fields, a system prompt with
// personal data, and a spread of calls (a one word reply, a reply split over two lines that ends in a tool use, a cut reply, an API error, and a reply with no usage).
import test from 'node:test';
import assert from 'node:assert/strict';
import { importClaudeCode } from '../src/import-claude-code.js';
import { gap, known } from '../src/known.js';
import { fixture, identityIn } from './support.js';

const at = (iso: string): number => Date.parse(iso);
const log = fixture('claude-code.jsonl');
const imported = (options = {}) => {
  const result = importClaudeCode(log, options);
  assert.ok(result.ok);
  return result;
};

test('the log gives six model calls, in order, and counts the lines that are not JSON', () => {
  const result = imported();
  assert.deepEqual(result.calls.map(call => call.key), ['msg_1', 'msg_2', 'msg_3', 'msg_4', 'msg_5', 'msg_6']);
  assert.equal(result.malformed, 2);
  assert.deepEqual(result.feeds, ['engine-log']);
  assert.equal(result.capped, false);
});

test('a call holds the prompt, the response, the model, the tokens with the cache, the start and the end, and the outcome', () => {
  const [call] = imported().calls;
  assert.deepEqual(call, {
    key: 'msg_1',
    model: known('claude-haiku-5-5'),
    tokens: { input: known(9), output: known(4), cacheRead: known(800), cacheWrite: known(120), reasoning: gap('not_in_feed') },
    startedAt: known(at('2026-11-20T10:00:01.100Z')),
    endedAt: known(at('2026-11-20T10:00:01.950Z')),
    firstOutputAt: null,
    outcome: known('completed'),
    prompt: known('Reply with the single word: ok'),
    response: known('ok'),
    reasoningChars: null,
  });
});

test('a reply that the engine wrote over two lines is one call: the text of both lines, the last usage, and the end of the last line', () => {
  const second = imported().calls[1];
  assert.ok(second);
  assert.equal(second.key, 'msg_2');
  assert.deepEqual(second.response, known('I will read the file.'));
  assert.deepEqual(second.tokens.output, known(25));
  assert.deepEqual(second.startedAt, known(at('2026-11-20T10:00:05.100Z')));
  assert.deepEqual(second.endedAt, known(at('2026-11-20T10:00:06.100Z')));
  assert.deepEqual(second.outcome, known('completed'));
  assert.deepEqual(second.prompt, known('Read /Users/other-user/notes.txt and mail pasted.contact@example.invalid, or call +1 (555) 010-0199.'));
});

test('the prompt of a call after a tool result is the prompt of the person that began the turn', () => {
  const third = imported().calls[2];
  assert.ok(third);
  assert.deepEqual(third.prompt, known('Read /Users/other-user/notes.txt and mail pasted.contact@example.invalid, or call +1 (555) 010-0199.'));
  assert.deepEqual(third.response, known('The file has two lines.'));
});

test('the outcome follows the stop reason: a cut reply is truncated, an API error is failed, and a missing reason is a gap', () => {
  const calls = imported().calls;
  assert.deepEqual(calls[3]?.outcome, known('truncated'));
  assert.deepEqual(calls[4]?.outcome, known('failed'));
  assert.deepEqual(calls[5]?.outcome, gap('not_reported'));
});

test('an API error keeps no text of the engine: the response is a gap, and the synthetic model name is a gap too', () => {
  const error = imported().calls[4];
  assert.ok(error);
  assert.deepEqual(error.response, gap('not_reported'));
  assert.deepEqual(error.model, gap('malformed'));
  assert.deepEqual(error.tokens.cacheRead, gap('not_reported'));
  assert.deepEqual(error.tokens.input, known(0));
  assert.equal(JSON.stringify(imported()).includes('529'), false);
});

test('a reply with no usage and no request line has gaps with reasons, and never a zero', () => {
  const last = imported().calls[5];
  assert.ok(last);
  assert.deepEqual(last.tokens, { input: gap('not_in_feed'), output: gap('not_in_feed'), cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_in_feed') });
  assert.deepEqual(last.startedAt, gap('not_in_feed'));
  assert.deepEqual(last.endedAt, known(at('2026-11-20T10:00:31.000Z')));
  assert.deepEqual(last.prompt, known('One more.'));
});

test('a tool call keeps only its category at the default detail, and links to its model call', () => {
  const { tools } = imported();
  assert.deepEqual(tools, [{ call: 'msg_2', category: 'read', name: null, input: null, output: null, at: at('2026-11-20T10:00:06.100Z') }]);
});

test('the detail names adds the name of the tool, and the detail full adds its arguments and its output', () => {
  assert.deepEqual(imported({ toolDetail: 'names' }).tools, [{ call: 'msg_2', category: 'read', name: 'Read', input: null, output: null, at: at('2026-11-20T10:00:06.100Z') }]);
  assert.deepEqual(imported({ toolDetail: 'full' }).tools, [{
    call: 'msg_2', category: 'read', name: 'Read', input: '{"file_path":"/Users/other-user/notes.txt"}', output: 'line one\nline two', at: at('2026-11-20T10:00:06.100Z'),
  }]);
});

test('with text capture off no prompt or reply is read, and the gap says the text is off', () => {
  const calls = imported({ captureText: false }).calls;
  assert.equal(calls.length, 6);
  for (const call of calls) {
    assert.deepEqual(call.prompt, gap('text_off'));
    assert.deepEqual(call.response, gap('text_off'));
  }
  assert.equal(JSON.stringify(calls).includes('Reply with'), false);
});

test('no identity field of the log is copied, at any detail', () => {
  for (const toolDetail of ['categories', 'names', 'full'] as const) {
    assert.deepEqual(identityIn(imported({ toolDetail })), [], toolDetail);
  }
});

test('an empty log, and a log of no model call, give no calls and no error', () => {
  for (const text of ['', '\n\n', '{"type":"session-owner"}\n']) {
    const result = importClaudeCode(text);
    assert.deepEqual(result.ok && result.calls, []);
  }
});

test('a text that is not a string, or that is over the size cap, is refused with a reason', () => {
  assert.deepEqual(importClaudeCode(5 as unknown as string), { ok: false, reason: 'request' });
  assert.deepEqual(importClaudeCode('x'.repeat(64 * 1024 * 1024 + 1)), { ok: false, reason: 'too_large' });
});

test('a line over the line cap is skipped and counted, and the lines after it are read', () => {
  const long = `{"type":"user","message":{"role":"user","content":"${'a'.repeat(5 * 1024 * 1024)}"}}`;
  const result = importClaudeCode(`${long}\n${log}`);
  assert.ok(result.ok);
  assert.equal(result.malformed, 3);
  assert.equal(result.calls.length, 6);
});

test('a hostile log does not reach the prototype of anything', () => {
  const hostile = [
    '{"type":"assistant","__proto__":{"polluted":true},"message":{"id":"m","model":"claude-haiku-5-5","content":[{"type":"text","text":"x"}],"usage":{"__proto__":{"input_tokens":1},"constructor":{"output_tokens":5}}}}',
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"__proto__","content":"x"}]}}',
  ].join('\n');
  const result = importClaudeCode(hostile);
  assert.ok(result.ok);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.deepEqual(result.calls[0]?.tokens.input, gap('not_reported'));
  assert.deepEqual(result.calls[0]?.tokens.output, gap('not_reported'));
});
