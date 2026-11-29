import { gap, known, type Known } from './known.js';
import type { CallInput, ImportOptions, ImportResult, ToolInput } from './feed.js';
import { checkLog, isLost, count, epochMs, isObj, isoMs, jsonLines, limitRecord, list, modelName, obj, own, readOptions, str, usableKey, type Obj } from './feed-read.js';
import { categoryOf, toolName } from './tools.js';
import { MAX_TIME_MS, type Feed, type Outcome } from './vocab.js';

/**
 * The Codex importer. Codex has two feeds, and the importer reads both. The rollout log, `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<id>.jsonl`, holds the prompt, the reply, the model, the tokens, and the times, and it holds no outcome
 * (the capture check of workbench issue 701 found no status or error key). The `--json` stream of `codex exec` holds the outcome. The importer joins them: the stream must be of the same thread as the rollout, and the nth turn
 * of the stream is the nth turn of the rollout. A trace records both feeds.
 *
 * What it reads from the rollout: `session_meta.payload.id` (to match the stream, never kept), `turn_context.payload.model`, and under `event_msg`: `task_started` (`turn_id`, `started_at`), `item_completed` (`turn_id`, `completed_at_ms`,
 * `item.type`, and `item.content[].text`), `token_usage_record` (`turn_id` and `usage`), `task_complete` (`time_to_first_token_ms`), and `turn_aborted`; and under `response_item`: `function_call`, `custom_tool_call`, `local_shell_call`,
 * `web_search_call`, and their outputs. It reads nothing else. The rollout holds the creator's user and account ids, the folder of several entries, the plan and the limit of the account, and the time zone; none of these keys is named here.
 * From the stream it reads `thread_id` and the type of each turn event. It keeps no text of an error.
 *
 * A model call is one usage record. Its prompt is the message of the person that began the turn, its reply is the reply items since the last usage record, and its tokens are the record. The rollout times each item and not each request,
 * so a call starts where the turn started (the first call) or where the call before it ended, and ends with its last reply item, or at its usage record when it had no reply. The last call of a turn takes the outcome of the turn. A call that
 * another call follows in the same turn has completed, because the engine went on. A turn that the engine aborted is cancelled.
 */

interface ToolDraft { readonly callId: string | undefined; readonly name: unknown; readonly input: string | undefined; readonly at: number | undefined }
interface Draft {
  readonly key: string;
  readonly model: unknown;
  readonly usage: Obj | undefined;
  readonly response: string;
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
  readonly tools: readonly ToolDraft[];
  lost: boolean;
  /** True when the call was closed with no usage record and no reply: the reply is not in the feed, and is not an empty reply. */
  readonly cut: boolean;
  firstOutputAt: number | null;
}
interface Turn {
  readonly id: string;
  readonly start: Known<number>;
  cursor: Known<number>;
  prompt: string | null;
  ttft: number | undefined;
  aborted: boolean;
  /** True when a line of the rollout was lost while the next call of this turn was being read, so its prompt or reply may be missing. It is read by the call that it falls in, and no other. */
  lost: boolean;
  replies: string[];
  replyEnd: number | undefined;
  tools: ToolDraft[];
  readonly calls: Draft[];
}

const contentTexts = (item: Obj | undefined): string[] => (list(item, 'content') ?? []).flatMap((part): string[] => (isObj(part) && typeof own(part, 'text') === 'string' ? [own(part, 'text') as string] : []));
const TOOL_ITEMS: ReadonlySet<string> = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call']);
const OUTPUT_ITEMS: ReadonlySet<string> = new Set(['function_call_output', 'custom_tool_output', 'custom_tool_call_output']);

function outputText(payload: Obj | undefined): string | undefined {
  const output = own(payload, 'output');
  if (typeof output === 'string') return output;
  return isObj(output) && typeof own(output, 'content') === 'string' ? (own(output, 'content') as string) : undefined;
}

/** The outcome of each turn of the stream, in order. A turn with no end is `not_finished`. */
function readStream(text: string): { readonly thread: string | undefined; readonly turns: readonly Known<Outcome>[]; readonly malformed: number } {
  const turns: Known<Outcome>[] = [];
  let thread: string | undefined, open = false;
  const lines = jsonLines(text);
  for (const record of lines.records) {
    const type = str(record, 'type');
    if (type === 'thread.started') thread = str(record, 'thread_id');
    else if (type === 'turn.started') { turns.push(gap('not_finished')); open = true; }
    else if (type === 'turn.completed' || type === 'turn.failed') {
      const outcome = known<Outcome>(type === 'turn.completed' ? 'completed' : 'failed');
      if (open) turns[turns.length - 1] = outcome; else turns.push(outcome);
      open = false;
    }
  }
  return { thread, turns, malformed: lines.malformed };
}

export function importCodex(input: { readonly rollout: string; readonly stream?: string | undefined }, options?: ImportOptions): ImportResult {
  if (!isObj(input)) return { ok: false, reason: 'request' };
  const rolloutText = own(input, 'rollout'), streamText = own(input, 'stream');
  if (typeof rolloutText !== 'string' || (streamText !== undefined && typeof streamText !== 'string')) return { ok: false, reason: 'request' };
  const rolloutLog = checkLog(rolloutText);
  if (!rolloutLog.ok) return rolloutLog;
  const streamLog = streamText === undefined ? undefined : checkLog(streamText);
  if (streamLog !== undefined && !streamLog.ok) return streamLog;
  const { toolDetail, captureText } = readOptions(options);
  const { records, malformed } = jsonLines(rolloutLog.text);

  const turns: Turn[] = [];
  const outputs = new Map<string, string>();
  const state: { current: Turn | null } = { current: null };
  let model: unknown, session: string | undefined;
  /** A line was lost where no turn was open, so it is the start of the first call of the next turn. */
  let pending = false;

  const open = (id: string | undefined, start: Known<number>): Turn => {
    const turn: Turn = { id: id !== undefined && usableKey(id) && id.length <= 200 ? id : `turn-${turns.length + 1}`, start, cursor: start, prompt: null, ttft: undefined, aborted: false, lost: false, replies: [], replyEnd: undefined, tools: [], calls: [] };
    turn.lost = pending;
    pending = false;
    turns.push(turn);
    state.current = turn;
    return turn;
  };
  const ensure = (id: string | undefined): Turn => state.current ?? open(id, gap('not_in_feed'));
  const finish = (turn: Turn, usage: Obj | undefined, time: number | undefined): void => {
    const endedAt: Known<number> = turn.replyEnd !== undefined ? known(turn.replyEnd) : time !== undefined ? known(time) : gap('not_in_feed');
    turn.calls.push({ key: `${turn.id}:${turn.calls.length + 1}`, model, usage, response: turn.replies.join('\n'), startedAt: turn.cursor, endedAt, tools: turn.tools, lost: turn.lost, cut: usage === undefined && turn.replies.length === 0, firstOutputAt: null });
    turn.lost = false;
    if (endedAt.known) turn.cursor = endedAt;
    turn.replies = [];
    turn.replyEnd = undefined;
    turn.tools = [];
  };
  /** Closes what is left of a turn when it ends: a reply or a tool call that no usage record followed becomes a call with no usage. */
  const close = (turn: Turn, time: number | undefined): void => {
    if (turn.replies.length > 0 || turn.tools.length > 0 || (turn.calls.length === 0 && turn.prompt !== null)) finish(turn, undefined, time);
    // A line that was lost after the last call of a turn may have been the end of that call.
    const last = turn.calls.at(-1);
    if (turn.lost && last !== undefined) { last.lost = true; turn.lost = false; } else if (turn.lost) { pending = true; turn.lost = false; }
  };

  for (const record of records) {
    if (isLost(record)) {
      // A lost line belongs to the call that it falls in: the call that the next usage record closes. Where no turn is open, it is the start of the next call.
      if (state.current !== null) state.current.lost = true; else pending = true;
      continue;
    }
    const type = str(record, 'type'), payload = obj(record, 'payload'), kind = str(payload, 'type'), time = isoMs(own(record, 'timestamp'));
    if (type === 'session_meta') {
      session = str(payload, 'id');
    } else if (type === 'turn_context') {
      const name = own(payload, 'model');
      if (name !== undefined) model = name;
    } else if (type === 'event_msg') {
      if (kind === 'task_started') {
        if (state.current !== null) close(state.current, time);
        const seconds = own(payload, 'started_at');
        open(str(payload, 'turn_id'), typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? (Math.round(seconds * 1000) <= MAX_TIME_MS ? known(Math.round(seconds * 1000)) : gap('malformed')) : gap('not_in_feed'));
      } else if (kind === 'item_completed') {
        const turn = ensure(str(payload, 'turn_id'));
        const item = obj(payload, 'item'), itemType = str(item, 'type');
        if (itemType === 'UserMessage') turn.prompt = contentTexts(item).join('\n');
        else if (itemType === 'AgentMessage') {
          turn.replies.push(contentTexts(item).join('\n'));
          const end = epochMs(own(payload, 'completed_at_ms'));
          if (end !== undefined) turn.replyEnd = Math.max(turn.replyEnd ?? 0, end);
        }
      } else if (kind === 'token_usage_record') {
        finish(ensure(str(payload, 'turn_id')), obj(payload, 'usage') ?? undefined, time);
      } else if (kind === 'task_complete') {
        const turn = state.current;
        if (turn !== null) {
          const ttft = own(payload, 'time_to_first_token_ms');
          if (typeof ttft === 'number' && Number.isFinite(ttft) && ttft >= 0) turn.ttft = ttft;
          close(turn, time);
          state.current = null;
        }
      } else if (kind === 'turn_aborted') {
        const turn = state.current;
        if (turn !== null) {
          turn.aborted = true;
          close(turn, time);
          state.current = null;
        }
      }
    } else if (type === 'response_item') {
      if (kind !== undefined && TOOL_ITEMS.has(kind)) {
        const argument = own(payload, 'arguments') ?? own(payload, 'input');
        ensure(undefined).tools.push({ callId: str(payload, 'call_id'), name: own(payload, 'name') ?? kind, input: typeof argument === 'string' ? argument : undefined, at: time });
      } else if (kind !== undefined && OUTPUT_ITEMS.has(kind) && toolDetail === 'full') {
        const id = str(payload, 'call_id'), text = outputText(payload);
        if (id !== undefined && text !== undefined && !outputs.has(id)) outputs.set(id, text);
      }
    }
  }
  if (state.current !== null) close(state.current, undefined);

  const stream = streamLog === undefined ? undefined : readStream(streamLog.text);
  // The nth turn of the stream is the nth turn of the rollout only when both have the same number of turns. A stream that is cut short, or that holds more, cannot be lined up, so it is not joined.
  const joined = stream !== undefined && stream.thread !== undefined && session !== undefined && stream.thread === session && stream.turns.length === turns.length;
  const feeds: Feed[] = joined ? ['engine-log', 'codex-stream'] : ['engine-log'];
  const outcomeOf = (turn: Turn, index: number): Known<Outcome> => {
    if (turn.aborted) return known('cancelled');
    if (stream === undefined) return gap('not_in_feed');
    if (!joined) return gap('malformed');
    // The streams are joined only when both hold the same number of turns, so a turn that is not there is a fault of this importer, and it says so.
    const outcome = stream.turns[index];
    if (outcome === undefined) throw new RangeError(`codex: the stream has no turn ${index} though it was joined`);
    return outcome;
  };

  const calls: CallInput[] = [];
  const tools: ToolInput[] = [];
  turns.forEach((turn, index) => {
    turn.calls.forEach((draft, place) => {
      const first = place === 0;
      const start = draft.startedAt;
      calls.push({
        key: draft.key,
        model: modelName(draft.model),
        tokens: {
          input: count(draft.usage, 'input_tokens'),
          output: count(draft.usage, 'output_tokens'),
          cacheRead: count(draft.usage, 'cached_input_tokens'),
          cacheWrite: count(draft.usage, 'cache_write_input_tokens'),
          reasoning: count(draft.usage, 'reasoning_output_tokens'),
        },
        startedAt: start,
        endedAt: draft.endedAt,
        firstOutputAt: first && turn.ttft !== undefined && start.known && start.value + turn.ttft <= MAX_TIME_MS ? start.value + turn.ttft : null,
        outcome: place === turn.calls.length - 1 ? outcomeOf(turn, index) : known('completed'),
        prompt: !captureText ? gap('text_off') : draft.lost ? gap('malformed') : turn.prompt === null ? gap('not_in_feed') : known(turn.prompt),
        response: !captureText ? gap('text_off') : draft.lost ? gap('malformed') : draft.cut ? gap('not_in_feed') : known(draft.response),
        reasoningChars: null,
      });
      for (const tool of draft.tools) {
        tools.push({
          call: draft.key,
          category: categoryOf(tool.name),
          name: toolDetail === 'categories' ? null : toolName(tool.name),
          input: toolDetail === 'full' ? tool.input ?? null : null,
          output: toolDetail === 'full' && tool.callId !== undefined ? outputs.get(tool.callId) ?? null : null,
          at: tool.at ?? null,
        });
      }
    });
  });
  const kept = limitRecord(calls, tools);
  return { ok: true, feeds, calls: kept.calls, tools: kept.tools, malformed: malformed + (stream?.malformed ?? 0), truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools };
}
