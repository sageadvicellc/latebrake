import { looksLikeSecret } from '../../gauge-manifest/src/secrets.js';
import { checkEngineId, checkSessionId, readList } from '../../engine-sessions/src/request.js';
import { isRunId } from '../../jobs/src/ids.js';
import { hasExactly, plainRecord } from '../../relay/src/read.js';
import { gap, known, type Known } from './known.js';
import type { CallInput, ToolInput } from './feed.js';
import type { TokenCounts } from './model-call.js';
import { FEEDS, MAX_CALLS_PER_RECORD, MAX_KEY_LENGTH, MAX_TIME_MS, MAX_TOOLS_PER_RECORD, isFeed, isGapReason, isOutcome, isRoute, isToolCategory, type Feed, type InvalidReason, type Outcome, type Route } from './vocab.js';

/**
 * The record that a feed gives to the writer of the store: the ids of one session, the route, the feeds, and the calls and tool calls. It is read from own data properties, once, into a new frozen value, so a feed that changes
 * its own objects afterwards changes nothing. A refusal names the part that is wrong, and never holds a value that the feed sent.
 */

export interface RecordInput {
  readonly engine: string;
  readonly harness: string;
  readonly session: string;
  readonly run: string;
  readonly route: Route;
  readonly feeds: readonly Feed[];
  readonly calls: readonly CallInput[];
  readonly tools: readonly ToolInput[];
  /** What the importer dropped: the lines it could not read, and the calls and tool calls it left out. A trace holds the largest value that any record gave. */
  readonly skippedLines: number;
  readonly truncatedCalls: number;
  readonly truncatedTools: number;
}

export type RecordRefusal =
  | { readonly ok: false; readonly code: 'GAUGE_TRACE_INVALID'; readonly reason: InvalidReason; /** For the reasons `calls` and `tools`: the place in the list of the first item that is wrong. */ readonly index?: number }
  | { readonly ok: false; readonly code: 'GAUGE_TRACE_SECRET_FOUND'; readonly reason: 'engine' | 'harness' | 'session' | 'run' };

const invalid = (reason: InvalidReason, index?: number): RecordRefusal => (index === undefined ? { ok: false, code: 'GAUGE_TRACE_INVALID', reason } : { ok: false, code: 'GAUGE_TRACE_INVALID', reason, index });

const HARNESS = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_TIME = MAX_TIME_MS;
const MAX_KEY = MAX_KEY_LENGTH;
const MAX_TEXT_FIELD = 64 * 1024 * 1024;
const MAX_NAME = 256;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isTime = (value: unknown): value is number => isCount(value) && value <= MAX_TIME;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_TEXT_FIELD;

/** Reads a figure that may be missing: exactly `{ known: true, value }` with a value that the check accepts, or exactly `{ known: false, gap }` with a reason of the closed set. */
function readKnown<T>(value: unknown, accepts: (value: unknown) => value is T): Known<T> | undefined {
  const fields = plainRecord(value);
  if (fields === undefined) return undefined;
  if (hasExactly(fields, ['known', 'value']) && fields.get('known') === true) {
    const inner = fields.get('value');
    return accepts(inner) ? known(inner) : undefined;
  }
  if (hasExactly(fields, ['known', 'gap']) && fields.get('known') === false) {
    const reason = fields.get('gap');
    return isGapReason(reason) ? gap(reason) : undefined;
  }
  return undefined;
}

const isOutcomeValue = (value: unknown): value is Outcome => isOutcome(value);
const isModelText = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_NAME;

const CALL_KEYS = ['key', 'model', 'tokens', 'startedAt', 'endedAt', 'firstOutputAt', 'outcome', 'prompt', 'response', 'reasoningChars'] as const;
const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;
const TOOL_KEYS = ['call', 'category', 'name', 'input', 'output', 'at'] as const;

function readTokens(value: unknown): TokenCounts | undefined {
  const fields = plainRecord(value);
  if (fields === undefined || !hasExactly(fields, TOKEN_KEYS)) return undefined;
  const input = readKnown(fields.get('input'), isCount), output = readKnown(fields.get('output'), isCount), cacheRead = readKnown(fields.get('cacheRead'), isCount);
  const cacheWrite = readKnown(fields.get('cacheWrite'), isCount), reasoning = readKnown(fields.get('reasoning'), isCount);
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined || reasoning === undefined) return undefined;
  return Object.freeze({ input, output, cacheRead, cacheWrite, reasoning });
}

function readCall(value: unknown): CallInput | undefined {
  const fields = plainRecord(value);
  if (fields === undefined || !hasExactly(fields, CALL_KEYS)) return undefined;
  const key = fields.get('key'), first = fields.get('firstOutputAt'), chars = fields.get('reasoningChars');
  if (typeof key !== 'string' || key.length < 1 || key.length > MAX_KEY) return undefined;
  if (first !== null && !isTime(first)) return undefined;
  if (chars !== null && !isCount(chars)) return undefined;
  const model = readKnown(fields.get('model'), isModelText), tokens = readTokens(fields.get('tokens'));
  const startedAt = readKnown(fields.get('startedAt'), isTime), endedAt = readKnown(fields.get('endedAt'), isTime);
  const outcome = readKnown(fields.get('outcome'), isOutcomeValue), prompt = readKnown(fields.get('prompt'), isText), response = readKnown(fields.get('response'), isText);
  if (model === undefined || tokens === undefined || startedAt === undefined || endedAt === undefined || outcome === undefined || prompt === undefined || response === undefined) return undefined;
  return Object.freeze({ key, model, tokens, startedAt, endedAt, firstOutputAt: first, outcome, prompt, response, reasoningChars: chars });
}

function readTool(value: unknown): ToolInput | undefined {
  const fields = plainRecord(value);
  if (fields === undefined || !hasExactly(fields, TOOL_KEYS)) return undefined;
  const call = fields.get('call'), category = fields.get('category'), name = fields.get('name'), input = fields.get('input'), output = fields.get('output'), at = fields.get('at');
  if (call !== null && (typeof call !== 'string' || call.length < 1 || call.length > MAX_KEY)) return undefined;
  if (!isToolCategory(category)) return undefined;
  if (name !== null && !isModelText(name)) return undefined;
  if ((input !== null && !isText(input)) || (output !== null && !isText(output))) return undefined;
  if (at !== null && !isTime(at)) return undefined;
  return Object.freeze({ call, category, name, input, output, at });
}

const RECORD_KEYS = ['engine', 'harness', 'session', 'run', 'route', 'feeds', 'calls', 'tools', 'skippedLines', 'truncatedCalls', 'truncatedTools'] as const;

/** Checks a record. The order of the first refusal: the shape, the ids, the secret scan of the ids, the route, the feeds, the calls, the tool calls. */
export function checkRecord(value: unknown): { readonly ok: true; readonly value: RecordInput } | RecordRefusal {
  const fields = plainRecord(value);
  if (fields === undefined || !hasExactly(fields, RECORD_KEYS)) return invalid('request');
  const engine = fields.get('engine'), harness = fields.get('harness'), session = fields.get('session'), run = fields.get('run'), route = fields.get('route');
  if (!checkEngineId(engine).ok || typeof engine !== 'string') return invalid('engine');
  if (typeof harness !== 'string' || !HARNESS.test(harness)) return invalid('harness');
  if (!checkSessionId(session).ok || typeof session !== 'string') return invalid('session');
  if (!isRunId(run) || typeof run !== 'string') return invalid('run');
  for (const [field, id] of [['engine', engine], ['harness', harness], ['session', session], ['run', run]] as const) {
    if (looksLikeSecret(id)) return { ok: false, code: 'GAUGE_TRACE_SECRET_FOUND', reason: field };
  }
  if (!isRoute(route)) return invalid('route');
  const skippedLines = fields.get('skippedLines'), truncatedCalls = fields.get('truncatedCalls'), truncatedTools = fields.get('truncatedTools');
  if (!isCount(skippedLines) || !isCount(truncatedCalls) || !isCount(truncatedTools)) return invalid('request');
  const feedList = readList(fields.get('feeds'), FEEDS.length);
  if (feedList === undefined || feedList.length === 0 || !feedList.every(isFeed) || new Set(feedList).size !== feedList.length) return invalid('feeds');
  const callList = readList(fields.get('calls'), MAX_CALLS_PER_RECORD);
  if (callList === undefined) return invalid('calls');
  const calls: CallInput[] = [];
  for (const [index, item] of callList.entries()) {
    const call = readCall(item);
    if (call === undefined) return invalid('calls', index);
    calls.push(call);
  }
  const toolList = readList(fields.get('tools'), MAX_TOOLS_PER_RECORD);
  if (toolList === undefined) return invalid('tools');
  const tools: ToolInput[] = [];
  for (const [index, item] of toolList.entries()) {
    const tool = readTool(item);
    if (tool === undefined) return invalid('tools', index);
    tools.push(tool);
  }
  return { ok: true, value: Object.freeze({ engine, harness, session, run, route, feeds: Object.freeze([...(feedList as Feed[])]), calls: Object.freeze(calls), tools: Object.freeze(tools), skippedLines, truncatedCalls, truncatedTools }) };
}
