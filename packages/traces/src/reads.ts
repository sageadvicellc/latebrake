import { checkEngineId, checkSessionId } from '../../engine-sessions/src/request.js';
import { isRunId } from '../../jobs/src/ids.js';
import { plainRecord } from '../../relay/src/read.js';
import { isEmoji, normalizeEmoji } from './emoji.js';
import type { TraceState } from './trace-state.js';
import { DEFAULT_PAGE, MAX_PAGE, isTextRole, type InvalidReason, type TextRole } from './vocab.js';
import { detailOf, keystoneOf, reactionsOf, runView, sortSummaries, summaryOf, textOf, type KeystoneSummary, type RunView, type TextAnswer, type TraceDetail, type TraceSummary } from './views.js';

/**
 * The reads of traces, in one place. The person reads through them with no filter, and a Gauge reads through them with the engines its grants allow, so there is one reader and one set of rules for a query, a page, and a view.
 * Nothing here checks a grant: the reader of a Gauge (`reader.ts`) does that before it calls.
 */

export type Refused = { readonly ok: false; readonly code: 'GAUGE_TRACE_INVALID'; readonly reason: InvalidReason } | { readonly ok: false; readonly code: 'GAUGE_TRACE_UNKNOWN' };
export type Answer<T> = { readonly ok: true; readonly value: T } | Refused;
export interface Page<T> {
  readonly traces: readonly T[];
  /** The cursor of the next page, or `null` at the end. */
  readonly next: string | null;
}

export const invalid = (reason: InvalidReason): Refused => ({ ok: false, code: 'GAUGE_TRACE_INVALID', reason });
export const unknown = (): Refused => ({ ok: false, code: 'GAUGE_TRACE_UNKNOWN' });
export const answer = <T>(value: T): Answer<T> => ({ ok: true, value });

const TRACE_ID = /^t-[a-z0-9][a-z0-9-]{0,63}$/;
const CURSOR = /^(\d{1,16}):(t-[a-z0-9][a-z0-9-]{0,63})$/;
export const isTraceId = (value: unknown): value is string => typeof value === 'string' && TRACE_ID.test(value);

export interface ListQuery {
  readonly run?: string;
  readonly session?: string;
  readonly engine?: string;
  readonly pinned?: boolean;
  readonly emoji?: string;
  readonly limit: number;
  readonly cursor?: { readonly last: number; readonly trace: string };
}

type Parsed = { readonly ok: true; readonly query: ListQuery } | Refused;

/** Reads the query of a list: a plain record that holds only the keys that the call takes, each of its kind. No query is the empty query. */
function parseList(value: unknown, keys: readonly string[]): Parsed {
  if (value === undefined) return { ok: true, query: { limit: DEFAULT_PAGE } };
  const fields = plainRecord(value);
  if (fields === undefined || [...fields.keys()].some(key => !keys.includes(key))) return invalid('query');
  const run = fields.get('run'), session = fields.get('session'), engine = fields.get('engine'), pinned = fields.get('pinned'), emoji = fields.get('emoji'), limit = fields.get('limit'), cursor = fields.get('cursor');
  if (fields.has('run') && !isRunId(run)) return invalid('query');
  if (fields.has('session') && !checkSessionId(session).ok) return invalid('query');
  if (fields.has('engine') && !checkEngineId(engine).ok) return invalid('query');
  if (fields.has('pinned') && typeof pinned !== 'boolean') return invalid('query');
  if (fields.has('emoji') && !isEmoji(emoji)) return invalid('emoji');
  if (fields.has('limit') && !(typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE)) return invalid('limit');
  let position: { last: number; trace: string } | undefined;
  if (fields.has('cursor')) {
    const match = typeof cursor === 'string' ? CURSOR.exec(cursor) : null;
    if (match === null) return invalid('cursor');
    position = { last: Number(match[1]), trace: match[2] ?? '' };
  }
  return {
    ok: true,
    query: {
      ...(run === undefined ? {} : { run: run as string }), ...(session === undefined ? {} : { session: session as string }), ...(engine === undefined ? {} : { engine: engine as string }),
      ...(pinned === undefined ? {} : { pinned: pinned as boolean }), ...(emoji === undefined ? {} : { emoji: normalizeEmoji(emoji as string) }),
      limit: typeof limit === 'number' ? limit : DEFAULT_PAGE, ...(position === undefined ? {} : { cursor: position }),
    },
  };
}

function paged<T extends TraceSummary>(items: readonly T[], query: ListQuery): Page<T> {
  const sorted = sortSummaries(items);
  const cursor = query.cursor;
  const after = cursor === undefined ? sorted : sorted.filter(item => item.lastEventAt < cursor.last || (item.lastEventAt === cursor.last && item.trace > cursor.trace));
  const shown = after.slice(0, query.limit);
  const last = shown[shown.length - 1];
  return Object.freeze({ traces: Object.freeze(shown), next: after.length > query.limit && last !== undefined ? `${last.lastEventAt}:${last.trace}` : null });
}

export interface ReadApi {
  listTraces(query?: unknown): Answer<Page<TraceSummary>>;
  readTrace(trace: unknown): Answer<TraceDetail>;
  readRun(run: unknown): Answer<RunView>;
  listKeystones(query?: unknown): Answer<Page<KeystoneSummary>>;
  readText(trace: unknown, query?: unknown): Answer<TextAnswer>;
  /** How many traces and keystones the engines of the filter hold. */
  count(): { readonly traces: number; readonly keystones: number };
}

/** The reads over the traces of the store, narrowed to the engines that `allow` lets through. */
export function createReads(traces: ReadonlyMap<string, TraceState>, allow: (engine: string) => boolean): ReadApi {
  const visible = (): TraceState[] => [...traces.values()].filter(trace => allow(trace.engine));
  const find = (id: unknown): Answer<TraceState> => {
    if (!isTraceId(id)) return invalid('trace');
    const trace = traces.get(id);
    return trace !== undefined && allow(trace.engine) ? answer(trace) : unknown();
  };
  return {
    listTraces(query) {
      const parsed = parseList(query, ['run', 'session', 'engine', 'pinned', 'cursor', 'limit']);
      if (!parsed.ok) return parsed;
      const q = parsed.query;
      const kept = visible().filter(trace => (q.run === undefined || trace.run === q.run) && (q.session === undefined || trace.session === q.session) && (q.engine === undefined || trace.engine === q.engine) && (q.pinned === undefined || trace.pinned === q.pinned));
      return answer(paged(kept.map(summaryOf), q));
    },
    readTrace(id) {
      const found = find(id);
      return found.ok ? answer(detailOf(found.value)) : found;
    },
    readRun(run) {
      if (!isRunId(run)) return invalid('run');
      const members = visible().filter(trace => trace.run === run);
      return members.length === 0 ? unknown() : answer(runView(run, members));
    },
    listKeystones(query) {
      const parsed = parseList(query, ['emoji', 'run', 'session', 'engine', 'cursor', 'limit']);
      if (!parsed.ok) return parsed;
      const q = parsed.query;
      const kept = visible().filter(trace => trace.pinned && (q.run === undefined || trace.run === q.run) && (q.session === undefined || trace.session === q.session) && (q.engine === undefined || trace.engine === q.engine)
        && (q.emoji === undefined || [...reactionsOf(trace).values()].some(item => item.emoji === q.emoji)));
      return answer(paged(kept.map(keystoneOf), q));
    },
    readText(id, query) {
      const found = find(id);
      if (!found.ok) return found;
      let call: number | undefined, role: TextRole | undefined;
      if (query !== undefined) {
        const fields = plainRecord(query);
        if (fields === undefined || [...fields.keys()].some(key => key !== 'call' && key !== 'role')) return invalid('query');
        if (fields.has('call')) {
          const value = fields.get('call');
          if (!(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)) return invalid('call');
          call = value;
        }
        if (fields.has('role')) {
          const value = fields.get('role');
          if (!isTextRole(value)) return invalid('query');
          role = value;
        }
      }
      return answer(textOf(found.value, { call, role }));
    },
    count() {
      const all = visible();
      return { traces: all.length, keystones: all.filter(trace => trace.pinned).length };
    },
  };
}

