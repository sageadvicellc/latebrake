// The capture check as a fixture test: a recorded-style log of each engine goes through its importer and the store, and the test asserts that every required field comes out (this is also the capture check of the Engine Host),
// that no identity field comes out, and that personal data that the person pasted into a prompt is redacted and counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { importClaudeCode } from '../src/import-claude-code.js';
import { importCodex } from '../src/import-codex.js';
import { importOpenCode } from '../src/import-opencode.js';
import { gap, known } from '../src/known.js';
import type { ImportOptions, ImportResult } from '../src/feed.js';
import { made } from './store-support.js';
import { fixture, identityIn } from './support.js';
import type { TraceStore } from '../src/store.js';

type Run = (options: ImportOptions) => ImportResult;
const FEEDS = {
  'claude-code': (options: ImportOptions) => importClaudeCode(fixture('claude-code.jsonl'), options),
  codex: (options: ImportOptions) => importCodex({ rollout: fixture('codex-rollout.jsonl'), stream: fixture('codex-stream.jsonl') }, options),
  opencode: (options: ImportOptions) => importOpenCode(fixture('opencode-export.json'), options),
} satisfies Record<string, Run>;

function through(engine: keyof typeof FEEDS, options: ImportOptions = {}, store?: TraceStore) {
  const target = store ?? made({ toolDetail: options.toolDetail ?? 'categories' }).store;
  const imported = FEEDS[engine](options);
  assert.ok(imported.ok);
  const done = target.feed.record({ engine, harness: 'plain-harness', session: `${engine}-session`, run: 'run-1', route: 'A', feeds: imported.feeds, calls: imported.calls, tools: imported.tools, skippedLines: imported.malformed, truncatedCalls: imported.truncatedCalls, truncatedTools: imported.truncatedTools });
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.value.trace !== null);
  return { store: target, trace: done.value.trace, imported };
}

const read = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

for (const engine of ['claude-code', 'codex', 'opencode'] as const) {
  test(`${engine}: the first call comes out with every required field, and the ids of the engine, the harness, the session, and the run`, () => {
    const { store, trace } = through(engine);
    const view = read(store.person.readTrace(trace));
    const [first] = view.calls;
    assert.ok(first);
    assert.equal(first.prompt.known && first.prompt.value.bytes > 0, true, 'prompt');
    assert.equal(first.response.known && first.response.value.bytes > 0, true, 'response');
    assert.equal(first.model.known, true, 'model');
    assert.equal(first.tokens.input.known, true, 'input tokens');
    assert.equal(first.tokens.output.known, true, 'output tokens');
    assert.equal(first.startedAt.known, true, 'start');
    assert.equal(first.endedAt.known, true, 'end');
    assert.deepEqual(first.outcome, known('completed'));
    assert.equal(first.tokensPerSecond.known, true, 'rate');
    assert.deepEqual([first.engine, first.harness, first.session, first.run], [engine, 'plain-harness', `${engine}-session`, 'run-1']);
    assert.equal(first.tokens.cacheRead.known, true, 'cache tokens, where the engine reports them');
    const text = read(store.person.readText(trace, { call: first.call }));
    assert.deepEqual(text.texts.map(item => item.text), ['Reply with the single word: ok', 'ok']);
  });

  test(`${engine}: no identity field of the log is in the stored lines, the views, or the text, at any tool detail`, () => {
    for (const toolDetail of ['categories', 'names', 'full'] as const) {
      const { store, trace } = through(engine, { toolDetail });
      const everything = [
        read(store.person.rawLines(trace)),
        read(store.person.readTrace(trace)),
        read(store.person.readText(trace, {})),
        read(store.person.readRun('run-1')),
        read(store.person.listTraces({})),
        read(store.person.status()),
      ];
      assert.deepEqual(identityIn(everything), [], `${engine} at ${toolDetail}`);
    }
  });
}

test('claude-code and opencode: personal data that the person pasted into a prompt is redacted and counted, and none of it is stored', () => {
  for (const engine of ['claude-code', 'opencode'] as const) {
    const { store, trace } = through(engine);
    const raw = JSON.stringify(read(store.person.rawLines(trace)));
    for (const leaked of ['pasted.contact', 'other-user', '010-0199']) assert.equal(raw.includes(leaked), false, `${engine}: ${leaked}`);
    const text = read(store.person.readText(trace, {})).texts.map(item => item.text).join('\n');
    assert.match(text, /~\/(?:notes\.txt|proj)/);
    assert.match(text, /\[redacted\]/);
    assert.ok(read(store.person.readTrace(trace)).redactions >= 2, engine);
  }
});

test('claude-code: the tool call is stored by category, with the name and the text only when the person allows them', () => {
  const byDetail = (toolDetail: 'categories' | 'names' | 'full') => {
    const { store, trace } = through('claude-code', { toolDetail });
    return { store, trace, tools: read(store.person.readTrace(trace)).tools, text: read(store.person.readText(trace, {})).texts };
  };
  const categories = byDetail('categories');
  assert.deepEqual(categories.tools.map(item => [item.category, item.name, item.input]), [['read', null, null]]);
  assert.equal(categories.text.some(item => item.role.startsWith('tool')), false);
  assert.deepEqual(byDetail('names').tools.map(item => item.name), ['Read']);
  const full = byDetail('full');
  assert.deepEqual(full.text.filter(item => item.role.startsWith('tool')).map(item => [item.role, item.text]), [['tool_input', '{"file_path":"~/notes.txt"}'], ['tool_output', 'line one\nline two']]);
});

test('claude-code: a call with no usage and no request line comes out with gaps that have reasons, and the rate is a gap too', () => {
  const { store, trace } = through('claude-code');
  const last = read(store.person.readTrace(trace)).calls.at(-1);
  assert.ok(last);
  assert.deepEqual(last.tokens.output, gap('not_in_feed'));
  assert.deepEqual(last.startedAt, gap('not_in_feed'));
  assert.deepEqual(last.outcome, gap('not_reported'));
  assert.deepEqual(last.tokensPerSecond, gap('not_in_feed'));
});

test('codex: the trace records both feeds, and the outcome comes from the stream', () => {
  const { store, trace } = through('codex');
  const view = read(store.person.readTrace(trace));
  assert.deepEqual(view.feeds, ['engine-log', 'codex-stream']);
  assert.deepEqual(view.calls.map(item => item.outcome), [known('completed'), known('completed'), known('completed')]);
});

test('opencode: the reasoning is lumped in the output, so the reasoning tokens are a gap with that reason, and the rate uses the output', () => {
  const { store, trace } = through('opencode');
  const [first] = read(store.person.readTrace(trace)).calls;
  assert.deepEqual(first?.tokens.reasoning, gap('lumped_in_output'));
  assert.equal(first?.reasoningChars, 40);
  assert.deepEqual(first?.tokensPerSecond, known(33 / 3));
  assert.equal(JSON.stringify(read(store.person.rawLines(trace))).includes('The user wants one word'), false);
});

test('importing the same log again writes nothing new, so a repeat import is safe', () => {
  for (const engine of ['claude-code', 'codex', 'opencode'] as const) {
    const first = through(engine);
    const imported = FEEDS[engine]({});
    assert.ok(imported.ok);
    const again = first.store.feed.record({ engine, harness: 'plain-harness', session: `${engine}-session`, run: 'run-1', route: 'A', feeds: imported.feeds, calls: imported.calls, tools: imported.tools, skippedLines: imported.malformed, truncatedCalls: imported.truncatedCalls, truncatedTools: imported.truncatedTools });
    assert.ok(again.ok);
    assert.equal(again.value.written, 0, engine);
    assert.ok(again.value.duplicates > 0, engine);
  }
});

test('claude-code: the lines that could not be read are in the header and in the summary, so a reader sees that data was dropped', () => {
  const { store, trace } = through('claude-code');
  const summary = read(store.person.readTrace(trace));
  assert.deepEqual([summary.skippedLines, summary.truncatedCalls, summary.truncatedTools], [2, 0, 0]);
  const header = JSON.parse(read(store.person.rawLines(trace)).facts[0] ?? '') as Record<string, unknown>;
  assert.deepEqual([header['skippedLines'], header['truncatedCalls'], header['truncatedTools']], [2, 0, 0]);
  assert.equal(read(store.person.listTraces({})).traces[0]?.skippedLines, 2);
});
