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

test('a copy that is older does not replace a call that is still running: a copy with fewer tokens and no end is a plain gap fill, and what differs is conflicting', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported') })] });
  const thin = call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported'), model: gap('not_in_feed'), tokens: { ...call('x').tokens, output: known(5) } });
  assert.deepEqual(store.feed.record(input({ calls: [thin] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(20));
  assert.deepEqual(view.calls[0]?.model, known('test-model'));
});

test('a call that is running and comes again with no end, no difference, and a gap that it knows, is filled in place', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported'), model: gap('not_in_feed') })] });
  const next = call('c1', { endedAt: gap('not_finished'), outcome: gap('not_reported') });
  assert.deepEqual(store.feed.record(input({ calls: [next] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.model, known('test-model'));
});

test('a newer partial copy (more output tokens, no end) replaces a partial call, and an older partial copy that comes after it changes nothing', () => {
  const { store } = made();
  const running = (output: number, text: string) => call('c1', { endedAt: gap('not_finished'), outcome: gap('not_finished'), response: known(text), tokens: { ...call('x').tokens, output: known(output) } });
  recorded(store, { calls: [running(10, 'a short')] });
  assert.deepEqual(store.feed.record(input({ calls: [running(30, 'a short reply that grew')] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [running(10, 'a short')] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [running(20, 'a short reply')] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.tokens.output, known(30));
  assert.deepEqual(value(store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'a short reply that grew']);
});

test('a copy with more output tokens and the same text is newer, and a copy with a longer text and the same tokens is newer', () => {
  const running = (output: number, text: string) => call('c1', { endedAt: gap('not_finished'), outcome: gap('not_finished'), response: known(text), tokens: { ...call('x').tokens, output: known(output) } });
  const byTokens = made();
  recorded(byTokens.store, { calls: [running(10, 'same text')] });
  assert.deepEqual(byTokens.store.feed.record(input({ calls: [running(11, 'same text')] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(byTokens.store.person.readTrace('t-session-1')).calls[0]?.tokens.output, known(11));
  const byText = made();
  recorded(byText.store, { calls: [running(10, 'same text')] });
  assert.deepEqual(byText.store.feed.record(input({ calls: [running(10, 'same text, and more')] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(byText.store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'same text, and more']);
});

test('a copy whose end is before the stored end does not replace a running call, and a copy whose end is the same or later does', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), endedAt: known(START + 5000), tokens: { ...call('x').tokens, output: known(20) } })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { endedAt: known(START + 4000), tokens: { ...call('x').tokens, output: known(20) } })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { endedAt: known(START + 5000), tokens: { ...call('x').tokens, output: known(20) } })] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.outcome, known('completed'));
});

test('a gap that is permanent is not a running call: a call with no outcome in its feed, or an outcome that was not understood, is never replaced', () => {
  for (const reason of ['not_in_feed', 'malformed'] as const) {
    const { store, time } = made();
    recorded(store, { calls: [call('c1', { outcome: gap(reason), response: known('first content') })] });
    time.advance(DAY);
    assert.deepEqual(store.feed.record(input({ calls: [call('c1', { outcome: gap(reason), response: known('other content, recorded the second time') })] })), wrote({ trace: 't-session-1', conflicting: 1 }), reason);
    assert.deepEqual(value(store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'first content']);
    assert.equal(value(store.person.readTrace('t-session-1')).writtenAt, START, reason);
  }
});

test('a call whose end is a gap is running, also when its outcome is known, and the copy that has the end replaces it', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { endedAt: gap('not_finished'), outcome: known('completed'), response: known('early') })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { response: known('the whole reply'), outcome: known('failed') })] })), wrote({ trace: 't-session-1', updated: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual(view.calls[0]?.outcome, known('failed'));
  assert.deepEqual(value(store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'the whole reply']);
});

test('a loop of two different copies of a complete call cannot keep the trace alive: nothing is written, so the age does not restart', () => {
  const { store, time } = made();
  recorded(store);
  for (let day = 1; day <= 29; day += 4) {
    time.set(START + day * DAY);
    assert.deepEqual(store.feed.record(input({ calls: [call('c1', { response: known(`copy ${day % 2}`) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  }
  time.set(START + 31 * DAY);
  assert.deepEqual(store.expire(), { removed: 1 });
});

test('a replacement takes the optional fields of the copy, the first output time and the reasoning length, and its text bytes are the bytes of what is left', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), firstOutputAt: START + 1100, reasoningChars: 5, response: known('a reply that will be replaced') })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { firstOutputAt: START + 1200, reasoningChars: 9, response: known('a reply that was replaced by a longer one') })] })), wrote({ trace: 't-session-1', updated: 1 }));
  const raw = value(store.person.rawLines('t-session-1'));
  const event = JSON.parse(raw.facts[1] as string) as Record<string, unknown>;
  assert.equal(event['firstOutputAt'], START + 1200);
  assert.equal(event['reasoningChars'], 9);
  const bytes = raw.text.reduce((sum, line) => sum + Buffer.byteLength(line, 'utf8') + 1, 0);
  assert.equal(value(store.person.status()).textBytes, bytes);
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

const running = (over: Parameters<typeof call>[1] = {}) => call('c1', { endedAt: gap('not_finished'), outcome: gap('not_finished'), ...over });
const withOutput = (output: number) => ({ ...call('x').tokens, output: known(output) });

test('S1: an older copy with the same secret in it is not newer: the text is compared after it is redacted, in the bytes that are stored', () => {
  const { store, time } = made();
  const secret = `key ${'AKIA'}${'ABCDEFGHIJKLMNOP'} end`;
  recorded(store, { calls: [running({ response: known(secret), tokens: withOutput(10) })] });
  time.advance(DAY);
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known(secret), tokens: withOutput(5) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.tokens.output, known(10));
  assert.equal(value(store.person.readTrace('t-session-1')).writtenAt, START, 'nothing was written, so the age did not restart');
});

test('S1b: a text of 300,000 characters that comes again is the same text, not a longer one, so an older copy with it does not replace', () => {
  const { store } = made();
  const long = 'word '.repeat(60_000);
  recorded(store, { calls: [running({ response: known(long), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known(long), tokens: withOutput(5) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.tokens.output, known(10));
});

test('S2: a copy with the same end and fewer output tokens is not newer, and what differs is conflicting', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), tokens: withOutput(30) })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { outcome: known('completed'), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.tokens.output, known(30));
});

test('S3: a copy with a later end and fewer output tokens is not newer: the rule is every field that grows, not one of them', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), endedAt: known(START + 2000), tokens: withOutput(30) })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { endedAt: known(START + 9000), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.endedAt, known(START + 2000));
});

test('a copy with a shorter text and more tokens is not newer either', () => {
  const { store } = made();
  recorded(store, { calls: [running({ response: known('a long reply, and more of it'), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known('short'), tokens: withOutput(20) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
});

test('a legitimate growth, with a later end, more tokens, and a longer text, replaces the running call, and a tie fills a gap and replaces nothing', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), endedAt: known(START + 2000), tokens: withOutput(10), response: known('start') })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { endedAt: known(START + 3000), tokens: withOutput(25), response: known('start and the end of it') })] })), wrote({ trace: 't-session-1', updated: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual([view.calls[0]?.endedAt, view.calls[0]?.tokens.output, view.calls[0]?.outcome], [known(START + 3000), known(25), known('completed')]);
  const tie = made();
  recorded(tie.store, { calls: [call('c1', { outcome: gap('not_reported'), tokens: withOutput(10), model: gap('not_in_feed') })] });
  assert.deepEqual(tie.store.feed.record(input({ calls: [call('c1', { outcome: known('completed'), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(tie.store.person.readTrace('t-session-1')).calls[0]?.model, known('test-model'));
});

test('a tie fills the gaps of a running call and replaces nothing: a field that differs is a conflict', () => {
  const { store } = made();
  recorded(store, { calls: [running({ model: known('model-a'), tokens: withOutput(10), response: known('same') })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ model: known('model-b'), tokens: withOutput(10), response: known('same') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.model, known('model-a'));
});

test('an earlier end is enough to make a copy older, whatever the tokens', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), endedAt: known(START + 5000), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { endedAt: known(START + 4000), tokens: withOutput(50) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
});

test('a shorter prompt is enough to make a copy older, whatever the tokens', () => {
  const { store } = made();
  recorded(store, { calls: [running({ prompt: known('a long prompt, and more of it'), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ prompt: known('short'), tokens: withOutput(50) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
});

test('an end that the stored call did not have is growth by itself: the copy with the end replaces the running call', () => {
  const { store } = made();
  recorded(store, { calls: [running({ model: known('model-a'), tokens: withOutput(10), response: known('same') })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { model: known('model-b'), tokens: withOutput(10), response: known('same') })] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.model, known('model-b'));
});

test('D2: a running call that was stored with a partial reply that ends in half an address, and then comes whole, is replaced although redaction made the text smaller', () => {
  const half = 'a reply to someone.longname@exa';
  const whole = 'a reply to someone.longname@example.com';
  const byEnd = made();
  recorded(byEnd.store, { calls: [running({ response: known(half), tokens: withOutput(10) })] });
  assert.deepEqual(byEnd.store.feed.record(input({ calls: [call('c1', { response: known(whole), tokens: withOutput(12) })] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(byEnd.store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'a reply to [redacted]']);
  const alone = made();
  recorded(alone.store, { calls: [running({ response: known(half), tokens: withOutput(10) })] });
  assert.deepEqual(alone.store.feed.record(input({ calls: [running({ response: known(whole), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', updated: 1 }), 'with no other field that grows, the longer text is growth');
});

test('D2: a text that truly shrinks is still older, and a text that shrinks by a redaction that it adds is larger', () => {
  const { store } = made();
  recorded(store, { calls: [running({ response: known('a long reply, and more of it'), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known('a long'), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  // A text that shrinks and holds a redaction that the stored text did not hold counts as larger, since the redaction hid what it had.
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known('a long reply to someone.longname@example.com'), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', updated: 1 }));
});

test('D3: an end that moves back, with more output tokens and a longer reply, is growth for a running call (a clock that is skewed), and fewer tokens or a shorter reply is not', () => {
  const stored = () => call('c1', { outcome: gap('not_reported'), endedAt: known(START + 5000), tokens: withOutput(10), response: known('start') });
  const back = (over: Parameters<typeof call>[1]) => call('c1', { endedAt: known(START + 4000), ...over });
  const grew = made();
  recorded(grew.store, { calls: [stored()] });
  assert.deepEqual(grew.store.feed.record(input({ calls: [back({ tokens: withOutput(25), response: known('start and more of it') })] })), wrote({ trace: 't-session-1', updated: 1 }));
  assert.deepEqual(value(grew.store.person.readTrace('t-session-1')).calls[0]?.endedAt, known(START + 4000));
  const fewer = made();
  recorded(fewer.store, { calls: [stored()] });
  assert.deepEqual(fewer.store.feed.record(input({ calls: [back({ tokens: withOutput(5), response: known('start and more of it') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const shorter = made();
  recorded(shorter.store, { calls: [stored()] });
  assert.deepEqual(shorter.store.feed.record(input({ calls: [back({ tokens: withOutput(25), response: known('st') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const same = made();
  recorded(same.store, { calls: [stored()] });
  assert.deepEqual(same.store.feed.record(input({ calls: [back({ tokens: withOutput(25), response: known('start') })] })), wrote({ trace: 't-session-1', conflicting: 1 }), 'with no more text, an earlier end is older');
});

test('D4: a tie with another known field that differs fills the gaps, and reports the field that differs as a conflict', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { outcome: gap('not_reported'), tokens: { ...call('x').tokens, input: known(10), output: known(10) } })] });
  const done = store.feed.record(input({ calls: [call('c1', { outcome: known('completed'), tokens: { ...call('x').tokens, input: known(12), output: known(10) } })] }));
  assert.deepEqual(done, wrote({ trace: 't-session-1', updated: 1, conflicting: 1 }));
  const view = value(store.person.readTrace('t-session-1'));
  assert.deepEqual([view.calls[0]?.outcome, view.calls[0]?.tokens.input], [known('completed'), known(10)]);
});

test('D5: a tie whose text differs in the same number of bytes fills the gap of the model, and keeps the stored text', () => {
  const { store } = made();
  recorded(store, { calls: [running({ model: gap('not_in_feed'), response: known('aaaa'), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [running({ response: known('bbbb'), tokens: withOutput(10) })] })), wrote({ trace: 't-session-1', updated: 1, conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.model, known('test-model'));
  assert.deepEqual(value(store.person.readText('t-session-1', { call: 1 })).texts.map(item => item.text), ['hello', 'aaaa']);
});

test('a complete call that differs is never filled in part: nothing of it is written', () => {
  const { store } = made();
  recorded(store, { calls: [call('c1', { model: gap('not_in_feed'), tokens: withOutput(10) })] });
  assert.deepEqual(store.feed.record(input({ calls: [call('c1', { model: known('test-model'), tokens: withOutput(11) })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  assert.deepEqual(value(store.person.readTrace('t-session-1')).calls[0]?.model, gap('not_in_feed'));
});

test('D3: a skewed end is growth only when the tokens and the reply grow, and the prompt is not smaller', () => {
  const stored = () => call('c1', { outcome: gap('not_reported'), endedAt: known(START + 5000), tokens: withOutput(10), response: known('start'), prompt: known('a prompt of some size') });
  const back = (over: Parameters<typeof call>[1]) => call('c1', { endedAt: known(START + 4000), prompt: known('a prompt of some size'), ...over });
  const sameTokens = made();
  recorded(sameTokens.store, { calls: [stored()] });
  assert.deepEqual(sameTokens.store.feed.record(input({ calls: [back({ tokens: withOutput(10), response: known('start and more of it') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
  const smallPrompt = made();
  recorded(smallPrompt.store, { calls: [stored()] });
  assert.deepEqual(smallPrompt.store.feed.record(input({ calls: [back({ tokens: withOutput(25), response: known('start and more of it'), prompt: known('a prompt') })] })), wrote({ trace: 't-session-1', conflicting: 1 }));
});
