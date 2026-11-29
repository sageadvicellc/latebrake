// The Claude Code importer reads the engine's own log (one JSON object a line) through an allow-list. The fixture is a synthetic log shaped by the capture check of workbench issue 701: it holds identity fields, a system prompt with
// personal data, and a spread of calls (a one word reply, a reply split over two lines that ends in a tool use, a cut reply, an API error, and a reply with no usage).
import test from 'node:test';
import assert from 'node:assert/strict';
import { importClaudeCode } from '../src/import-claude-code.js';
import { gap, known } from '../src/known.js';
import { fixture, identityIn } from './support.js';
import { made } from './store-support.js';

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
  assert.deepEqual([result.truncatedCalls, result.truncatedTools], [0, 0]);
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

const line = (record: object): string => JSON.stringify(record);
const user = (text: string) => line({ type: 'user', message: { role: 'user', content: text } });
const reply = (id: string, text: string, extra: object = {}) => line({ type: 'assistant', requestId: `r-${id}`, timestamp: '2026-11-20T10:00:05.000Z', message: { id, model: 'claude-haiku-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } }, ...extra });
const tooLong = line({ type: 'user', message: { role: 'user', content: 'a'.repeat(5 * 1024 * 1024) } });

test('a log of more calls than a record may hold keeps the newest calls, and says how many were left out', () => {
  const lines: string[] = [];
  for (let n = 0; n < 10_003; n += 1) lines.push(reply(`m${n}`, 'x'));
  const result = importClaudeCode(lines.join('\n'));
  assert.ok(result.ok);
  assert.equal(result.calls.length, 10_000);
  assert.equal(result.calls[0]?.key, 'm3');
  assert.equal(result.calls[9_999]?.key, 'm10002');
  assert.equal(result.truncatedCalls, 3);
});

const tooLongAssistant = line({ type: 'assistant', requestId: 'r-big', message: { id: 'big', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'a'.repeat(5 * 1024 * 1024) }] } });

test('a lost line before the first line of a call, that is not a line of the person, leaves the response of that call a gap, since its start was lost, and the prompt stays known', () => {
  const text = [user('the first prompt'), reply('m1', 'one'), tooLongAssistant, reply('m2', 'two'), reply('m3', 'three'), user('the second prompt'), reply('m4', 'four')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.equal(result.malformed, 1);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('the first prompt'), known('the first prompt'), known('the first prompt'), known('the second prompt')]);
  assert.deepEqual(result.calls.map(item => item.response), [known('one'), gap('malformed'), known('three'), known('four')]);
});

test('a lost line of the person before the first line of a call leaves the prompt of that call a gap as well, and the calls before it and after it stay known', () => {
  const text = [user('the first prompt'), reply('m1', 'one'), tooLong, reply('m2', 'two'), reply('m3', 'three'), user('the second prompt'), reply('m4', 'four')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.equal(result.malformed, 1);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('the first prompt'), gap('malformed'), known('the first prompt'), known('the second prompt')]);
  assert.deepEqual(result.calls.map(item => item.response), [known('one'), gap('malformed'), known('three'), known('four')]);
});

test('a lost line of the person that is followed by a call of a later reply does not poison the calls after the first one', () => {
  const text = [user('p1'), reply('m1', 'one'), tooLong, reply('m2', 'two'), reply('m3', 'three')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('p1'), gap('malformed'), known('p1')]);
});

test('a lost line of the person poisons the prompt of the next call only: a later lost line that is not a line of the person leaves the prompt of the call after it known', () => {
  const text = [user('p'), reply('m0', 'zero'), tooLong, reply('m1', 'one'), tooLongAssistant, reply('m2', 'two')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('p'), gap('malformed'), known('p')]);
  assert.deepEqual(result.calls.map(item => item.response), [known('zero'), gap('malformed'), gap('malformed')]);
});

test('a lost line inside the lines of one reply leaves the reply of that call a gap, and the prompt and the neighbours stay known', () => {
  const part = (text: string) => reply('m2', text);
  const text = [user('p1'), reply('m1', 'one'), user('p2'), part('start'), tooLong, part('end'), reply('m3', 'three')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => item.response), [known('one'), gap('malformed'), known('three')]);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('p1'), known('p2'), known('p2')]);
});

test('a lost line before a prompt of the person leaves the reply before it a gap, since the line may have been the end of it', () => {
  const text = [user('p1'), reply('m1', 'one'), reply('m0', 'zero'), tooLong, user('p2'), reply('m2', 'two')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => item.response), [known('one'), gap('malformed'), known('two')]);
  assert.deepEqual(result.calls.map(item => item.prompt), [known('p1'), known('p1'), known('p2')]);
});

test('a lost line at the end of the log leaves the reply that is open a gap: a reply that was cut by the line cap is not a known reply', () => {
  const result = importClaudeCode([user('prompt'), reply('m1', 'start of a reply'), tooLong].join('\n'));
  assert.ok(result.ok);
  assert.deepEqual(result.calls[0]?.response, gap('malformed'));
  assert.deepEqual(result.calls[0]?.prompt, known('prompt'));
});

test('a line that is not JSON, or not a record, and so has no type, is a lost line of unknown kind: the prompt and the response of the call that follows it are both a gap', () => {
  for (const bad of ['not json at all', '[1,2]', '"text"', '{"parentUuid":"x"']) {
    const before = importClaudeCode([user('p'), reply('m1', 'one'), bad, reply('m2', 'two')].join('\n'));
    assert.ok(before.ok);
    assert.deepEqual(before.calls.map(item => item.prompt), [known('p'), gap('malformed')], bad);
    assert.deepEqual(before.calls.map(item => item.response), [known('one'), gap('malformed')], bad);
    const end = importClaudeCode([user('p'), reply('m1', 'one'), bad].join('\n'));
    assert.ok(end.ok);
    assert.deepEqual(end.calls[0]?.response, gap('malformed'), bad);
  }
});

test('a lost line that says that it is a line of a reply poisons the response of the call that follows it, and not its prompt', () => {
  const before = importClaudeCode([user('p'), reply('m1', 'one'), '{"type":"assistant"', reply('m2', 'two')].join('\n'));
  assert.ok(before.ok);
  assert.deepEqual(before.calls.map(item => item.prompt), [known('p'), known('p')]);
  assert.deepEqual(before.calls.map(item => item.response), [known('one'), gap('malformed')]);
});

test('the type of a lost line is found in its first 4 KiB, as a key, and not as text inside a string', () => {
  const padding = 'x'.repeat(1_000);
  const farUser = `{"parentUuid":"${padding}","type":"user","message":{"content":"${'y'.repeat(5 * 1024 * 1024)}"}}`;
  const a = importClaudeCode([user('p'), reply('m1', 'one'), farUser, reply('m2', 'two')].join('\n'));
  assert.ok(a.ok);
  assert.deepEqual(a.calls.map(item => item.prompt), [known('p'), gap('malformed')], 'a type key at 1,000 characters is found');
  const inString = `{"type":"assistant","message":{"content":[{"type":"text","text":"he wrote \\"type\\":\\"user\\" in it ${'z'.repeat(5 * 1024 * 1024)}"}]}}`;
  const b = importClaudeCode([user('p'), reply('m1', 'one'), inString, reply('m2', 'two')].join('\n'));
  assert.ok(b.ok);
  assert.deepEqual(b.calls.map(item => item.prompt), [known('p'), known('p')], 'text inside a string is not a type key');
  assert.deepEqual(b.calls.map(item => item.response), [known('one'), gap('malformed')]);
  const farAssistant = `{"parentUuid":"${'x'.repeat(1_000)}","type":"assistant","message":{"content":"${'y'.repeat(5 * 1024 * 1024)}"}}`;
  const d = importClaudeCode([user('p'), reply('m1', 'one'), farAssistant, reply('m2', 'two')].join('\n'));
  assert.ok(d.ok);
  assert.deepEqual(d.calls.map(item => item.prompt), [known('p'), known('p')], 'a type key at 1,000 characters is found, and an assistant line takes no prompt');
  const farther = `{"parentUuid":"${'x'.repeat(5_000)}","type":"user","message":{"content":"${'y'.repeat(5 * 1024 * 1024)}"}}`;
  const c = importClaudeCode([user('p'), reply('m1', 'one'), farther, reply('m2', 'two')].join('\n'));
  assert.ok(c.ok);
  assert.deepEqual(c.calls.map(item => item.prompt), [known('p'), gap('malformed')], 'a line whose type is not found in 4 KiB is of unknown kind, and both are a gap');
  assert.deepEqual(c.calls.map(item => item.response), [known('one'), gap('malformed')]);
});

test('a call whose id is longer than the store allows is skipped and counted, and the record is still accepted', () => {
  const text = [user('prompt'), reply('x'.repeat(300), 'too long an id'), reply('m2', 'fine')].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => item.key), ['m2']);
  assert.equal(result.malformed, 1);
  const { store } = made();
  const done = store.feed.record({ engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: result.feeds, calls: result.calls, tools: result.tools, skippedLines: result.malformed, truncatedCalls: result.truncatedCalls, truncatedTools: result.truncatedTools });
  assert.equal(done.ok, true);
});

test('a log with 100,001 tool calls is cut to the newest that fit a trace, says so, and the record is accepted at the default caps', () => {
  const lines = [user('prompt')];
  for (let n = 0; n < 100_001; n += 1) lines.push(line({ type: 'assistant', requestId: 'r', timestamp: '2026-11-20T10:00:05.000Z', message: { id: 'm1', model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: `t${n}`, name: 'Read', input: {} }], usage: { input_tokens: 1, output_tokens: 2 } } }));
  const result = importClaudeCode(lines.join('\n'));
  assert.ok(result.ok);
  assert.equal(result.calls.length, 1);
  assert.ok(result.tools.length > 1_000 && result.tools.length < 100_000);
  assert.equal(result.truncatedTools, 100_001 - result.tools.length);
  const { store } = made();
  const done = store.feed.record({ engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: result.feeds, calls: result.calls, tools: result.tools, skippedLines: 0, truncatedCalls: 0, truncatedTools: result.truncatedTools });
  assert.equal(done.ok, true);
});

test('a log of 9,000 calls with a tool call each is cut to the newest that fit a trace, says so, and the record is accepted at the default caps', () => {
  const lines = [user('prompt')];
  for (let n = 0; n < 9_000; n += 1) lines.push(line({ type: 'assistant', requestId: `r${n}`, timestamp: '2026-11-20T10:00:05.000Z', message: { id: `m${n}`, model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: `t${n}`, name: 'Read', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 2 } } }));
  const result = importClaudeCode(lines.join('\n'));
  assert.ok(result.ok);
  assert.ok(result.calls.length > 1_000 && result.calls.length <= 9_000);
  assert.equal(result.truncatedCalls, 9_000 - result.calls.length);
  assert.equal(result.tools.length, result.calls.length);
  const { store } = made();
  const done = store.feed.record({ engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: result.feeds, calls: result.calls, tools: result.tools, skippedLines: 0, truncatedCalls: result.truncatedCalls, truncatedTools: result.truncatedTools });
  assert.equal(done.ok, true);
});

test('a time in the log that the store cannot hold is a gap, and the record is accepted', () => {
  const text = [user('prompt'), line({ type: 'assistant', requestId: 'r', timestamp: '0001-01-01T00:00:00Z', message: { id: 'm1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } } })].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls[0]?.endedAt, gap('malformed'));
});

test('a user line of a side chain with its text in blocks gives the prompt of the helper, and leaves the prompt of the main chain as it was', () => {
  const side = (record: object) => line({ ...record, isSidechain: true });
  const text = [
    user('the main prompt'),
    side({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'the helper task' }, { type: 'text', text: 'and a second part' }] } }),
    side({ type: 'assistant', requestId: 'rs', timestamp: '2026-11-20T10:00:05.000Z', message: { id: 'side-1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'helper reply' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } } }),
    reply('main-1', 'main reply'),
  ].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => [item.key, item.prompt]), [['side-1', known('the helper task\nand a second part')], ['main-1', known('the main prompt')]]);
});

test('a line of a side chain (a helper of the engine) never sets or replaces the prompt of the main chain, and its own calls carry their own prompt', () => {
  const side = (record: object) => line({ ...record, isSidechain: true });
  const text = [
    user('the main prompt'),
    side({ type: 'user', message: { role: 'user', content: 'the helper task' } }),
    side({ type: 'assistant', requestId: 'rs', timestamp: '2026-11-20T10:00:05.000Z', message: { id: 'side-1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'helper reply' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } } }),
    reply('main-1', 'main reply'),
  ].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls.map(item => [item.key, item.prompt]), [['side-1', known('the helper task')], ['main-1', known('the main prompt')]]);
});

test('a helper call with no prompt of its own has a gap, and never the prompt of the main chain', () => {
  const text = [user('the main prompt'), line({ type: 'assistant', isSidechain: true, requestId: 'rs', timestamp: '2026-11-20T10:00:05.000Z', message: { id: 'side-1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'helper reply' }], usage: { input_tokens: 1, output_tokens: 2 } } })].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  assert.deepEqual(result.calls[0]?.prompt, gap('not_in_feed'));
});

test('a reply over several lines keeps the last good value of each count, and the latest end time of any line, and a bad later line erases nothing', () => {
  const part = (time: string, usage: unknown, content: object[] = [{ type: 'text', text: 'x' }]) => line({ type: 'assistant', requestId: 'r', timestamp: time, message: { id: 'm1', model: 'claude-haiku-5-5', content, ...(usage === undefined ? {} : { usage }) } });
  const text = [
    user('prompt'),
    part('2026-11-20T10:00:09.000Z', { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 7 }),
    part('2026-11-20T10:00:06.000Z', { input_tokens: null, output_tokens: 'bad', cache_read_input_tokens: 8 }),
    part('not a time', undefined),
    part('2026-11-20T10:00:07.000Z', { output_tokens: 25 }),
  ].join('\n');
  const result = importClaudeCode(text);
  assert.ok(result.ok);
  const [first] = result.calls;
  assert.deepEqual(first?.tokens.input, known(50));
  assert.deepEqual(first?.tokens.output, known(25));
  assert.deepEqual(first?.tokens.cacheRead, known(8));
  assert.deepEqual(first?.tokens.cacheWrite, gap('not_reported'));
  assert.deepEqual(first?.endedAt, known(Date.parse('2026-11-20T10:00:09.000Z')));
});

test('a count that was never good keeps the reason of the last value: malformed for a bad one, not reported for none', () => {
  const part = (usage: unknown) => line({ type: 'assistant', requestId: 'r', timestamp: '2026-11-20T10:00:09.000Z', message: { id: 'm1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'x' }], usage } });
  const result = importClaudeCode([user('p'), part({ input_tokens: 'bad' }), part({ input_tokens: -4 })].join('\n'));
  assert.ok(result.ok);
  assert.deepEqual(result.calls[0]?.tokens.input, gap('malformed'));
  assert.deepEqual(result.calls[0]?.tokens.output, gap('not_reported'));
});
