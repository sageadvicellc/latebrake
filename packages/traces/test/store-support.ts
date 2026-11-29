// Helpers for the tests of the store: a clock that a test moves, a call and a record with plain defaults, and a Gauge access that a test sets.
import { gap, known } from '../src/known.js';
import type { CallInput, ToolInput } from '../src/feed.js';
import type { RecordInput } from '../src/record.js';
import type { Recorded } from '../src/store.js';
import { createTraceStoreWithSeams, type TraceStore, type TraceStoreOptions, type TraceStoreSeams } from '../src/store.js';
import type { GaugeAccess, TracesPermission } from '../src/reader.js';
import type { GrantReason } from '../../gauge-manifest/src/permissions.js';

export const DAY = 86_400_000;
export const START = Date.parse('2026-11-25T00:00:00.000Z');

export function clock(start = START) {
  let now = start;
  return { now: () => now, set: (ms: number) => { now = ms; }, advance: (ms: number) => { now += ms; } };
}

export const call = (key: string, over: Partial<CallInput> = {}): CallInput => ({
  key,
  model: known('test-model'),
  tokens: { input: known(10), output: known(20), cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_in_feed') },
  startedAt: known(START + 1000),
  endedAt: known(START + 3000),
  firstOutputAt: null,
  outcome: known('completed'),
  prompt: known('hello'),
  response: known('world'),
  reasoningChars: null,
  ...over,
});

export const tool = (over: Partial<ToolInput> = {}): ToolInput => ({ call: 'c1', category: 'read', name: 'Read', input: '{"file_path":"a.txt"}', output: 'text of a', at: START + 2000, ...over });

export const input = (over: Partial<RecordInput> = {}): RecordInput => ({
  engine: 'claude-code', harness: 'plain-harness', session: 'session-1', run: 'run-1', route: 'A', feeds: ['engine-log'], calls: [call('c1')], tools: [], skippedLines: 0, truncatedCalls: 0, truncatedTools: 0, ...over,
});

export function made(options: Partial<TraceStoreOptions> & Partial<TraceStoreSeams> = {}) {
  const time = clock();
  const { redactor, beforeCommit, ...rest } = options;
  const store = createTraceStoreWithSeams({ now: time.now, enabled: true, ...rest }, { ...(redactor === undefined ? {} : { redactor }), ...(beforeCommit === undefined ? {} : { beforeCommit }) });
  return { store, time };
}

/** Records one input and gives the id of its trace. */
export function recorded(store: TraceStore, over: Partial<RecordInput> = {}): string {
  const result = store.feed.record(input(over));
  if (!result.ok) throw new Error(`record refused: ${result.code}`);
  if (result.value.trace === null) throw new Error('the record named no trace');
  return result.value.trace;
}

export interface AccessOptions {
  readonly engines?: readonly string[];
  readonly facts?: readonly string[];
  readonly text?: readonly string[];
  readonly reason?: GrantReason;
}

/** A Gauge access that holds the given permissions for the given engines. It counts the checks that were made. */
export function access(options: AccessOptions = {}): GaugeAccess & { readonly checks: [TracesPermission, string][] } {
  const engines = options.engines ?? ['claude-code', 'codex', 'opencode'];
  const facts = new Set(options.facts ?? []);
  const text = new Set(options.text ?? []);
  const checks: [TracesPermission, string][] = [];
  return {
    engines,
    checks,
    check(permission, engine) {
      checks.push([permission, engine]);
      const held = permission === 'traces.facts' ? facts.has(engine) : text.has(engine);
      if (!held) return options.reason === undefined ? { ok: false } : { ok: false, reason: options.reason };
      return { ok: true };
    },
  };
}

/** The answer of a record, with the counts that a test does not name at 0. */
export const wrote = (over: Partial<Recorded> & { readonly trace: string | null }): { readonly ok: true; readonly value: Recorded } => ({
  ok: true, value: { written: 0, duplicates: 0, updated: 0, conflicting: 0, skippedDeleted: 0, orphanTools: 0, truncatedCalls: 0, truncatedTools: 0, skippedLines: 0, tombstoneLost: false, off: false, ...over },
});
