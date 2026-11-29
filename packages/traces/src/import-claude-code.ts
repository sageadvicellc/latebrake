import { gap, known, type Known } from './known.js';
import type { CallInput, ImportOptions, ImportResult, ToolInput } from './feed.js';
import { LOST_LINE, LOST_USER_LINE, checkLog, count, isLost, isObj, isoMs, jsonLines, limitRecord, modelName, obj, own, readOptions, str, timeFrom, usableKey, type Obj } from './feed-read.js';
import { categoryOf, toolName } from './tools.js';
import type { Outcome } from './vocab.js';

/**
 * The Claude Code importer. It reads the engine's own log, `~/.claude/projects/<project>/<session>.jsonl`, one JSON object a line (the capture check of workbench issue 701 found every required field there).
 * The log is an internal format of the engine and it changes between versions, so the importer reads only the keys named below and ignores the rest.
 *
 * What it reads: `user.message.content` (the prompt), `api-request` (`requestId`, `timestamp`, the start of a call), and `assistant` (`requestId`, `timestamp`, `isApiErrorMessage`, and `message.{id, model, content, stop_reason, usage}`).
 * It reads nothing else. The log holds the account and organization ids, the email, the folder of every entry, and a system prompt with a home path and a machine name; none of these keys is named here, so none is copied.
 *
 * A model call is the group of `assistant` lines that share one message id (the engine writes a reply over several lines). Its text is the text of its lines, its usage is the last usage, its end is the time of the last line, and its start
 * is the time of its `api-request` line. Its prompt is the text of the last message of the person before it, so a call after a tool result has the prompt that began the turn.
 */

const STOPS: ReadonlyMap<string, Outcome> = new Map<string, Outcome>([
  ['end_turn', 'completed'], ['stop_sequence', 'completed'], ['tool_use', 'completed'], ['pause_turn', 'completed'], ['max_tokens', 'truncated'], ['refusal', 'failed'],
]);

interface Group {
  readonly id: string;
  readonly prompt: string | null;
  /** True when a line was lost just before the first line of this call: the lost line may have been its prompt. */
  readonly promptLost: boolean;
  readonly requestId: string | undefined;
  model: unknown;
  /** The counts of the usage: for each key, the last good value that any line gave, or the last value when none was good. */
  usage: Record<string, unknown> | undefined;
  stop: string | undefined;
  failed: boolean;
  texts: string[];
  tools: { id: string | undefined; name: unknown; input: unknown; at: number | undefined }[];
  lastTime: Known<number>;
  /** True when a line was lost to the line cap after this call began and before the next prompt: the line may have held the rest of its reply. */
  textLost: boolean;
}

const textBlocks = (content: unknown): string[] => (Array.isArray(content) ? content.flatMap((block): string[] => (isObj(block) && own(block, 'type') === 'text' && typeof own(block, 'text') === 'string' ? [own(block, 'text') as string] : [])) : []);

const USAGE_KEYS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const;
const isGoodCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Merges the usage of one more line of a reply: a good count replaces the count before it, and a count that is missing or bad erases nothing that was good. */
function mergeUsage(before: Record<string, unknown> | undefined, line: Obj): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...before };
  for (const key of USAGE_KEYS) {
    const value = own(line, key);
    if (isGoodCount(value)) merged[key] = value;
    else if (!isGoodCount(merged[key]) && value !== undefined) merged[key] = value;
  }
  return merged;
}

/** The later of two times. A time that is known beats a gap, and a bad time (`malformed`) beats a missing one. */
function laterTime(before: Known<number>, next: Known<number>): Known<number> {
  if (before.known && next.known) return next.value > before.value ? next : before;
  if (before.known) return before;
  if (next.known) return next;
  return before.gap === 'malformed' ? before : next;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return textBlocks(content).join('\n');
}

export function importClaudeCode(text: string, options?: ImportOptions): ImportResult {
  const log = checkLog(text);
  if (!log.ok) return log;
  const { toolDetail, captureText } = readOptions(options);
  const { records, malformed: unreadable } = jsonLines(log.text);
  let malformed = unreadable;
  const starts = new Map<string, number>();
  const groups = new Map<string, Group>();
  const results = new Map<string, string>();
  let prompt: string | null = null;
  let lastGroup: Group | undefined;
  /** True while a line that was lost has not met the line after it. What the lost line was is read from that line. */
  let lostLine = false;
  /** True when a line of the person, or a line of a kind that is not known, was among the lost lines: a prompt may be lost with it. */
  let lostUser = false;
  /** The prompt of a side chain (a helper of the engine). It is kept apart, so a helper never sets or replaces the prompt of the main chain. */
  let sidePrompt: string | null = null;

  for (const record of records) {
    if (isLost(record)) { lostLine = true; if (record === LOST_USER_LINE || record === LOST_LINE) lostUser = true; continue; }
    const type = str(record, 'type');
    if (type === 'api-request') {
      const requestId = str(record, 'requestId'), time = isoMs(own(record, 'timestamp'));
      if (requestId !== undefined && time !== undefined && !starts.has(requestId)) starts.set(requestId, time);
    } else if (type === 'user') {
      if (own(record, 'isMeta') === true) continue;
      // A lost line before a prompt of the person may have been the end of the reply before it.
      if (lostLine && lastGroup !== undefined) lastGroup.textLost = true;
      lostLine = false;
      lostUser = false;
      const side = own(record, 'isSidechain') === true;
      const content = own(obj(record, 'message'), 'content');
      if (typeof content === 'string') { if (side) sidePrompt = content; else { prompt = content; } }
      else if (Array.isArray(content)) {
        const texts = textBlocks(content);
        if (texts.length > 0) { if (side) sidePrompt = texts.join('\n'); else { prompt = texts.join('\n'); } }
        if (toolDetail === 'full') {
          for (const block of content) {
            if (!isObj(block) || own(block, 'type') !== 'tool_result') continue;
            const id = str(block, 'tool_use_id');
            if (id !== undefined && !results.has(id)) results.set(id, resultText(own(block, 'content')));
          }
        }
      }
    } else if (type === 'assistant') {
      const message = obj(record, 'message');
      const id = str(message, 'id') ?? str(record, 'requestId') ?? str(record, 'uuid');
      if (id === undefined || !usableKey(id)) { malformed += 1; continue; }
      let group = groups.get(id);
      // A lost line before a line of a reply that is open was a line of that reply. A lost line before the first line of a call may have been the start of its reply, and the prompt of it too when the lost line was a line of the person.
      const lostBefore = lostLine, lostUserBefore = lostUser;
      lostLine = false;
      lostUser = false;
      if (group !== undefined && lostBefore) group.textLost = true;
      if (group === undefined) {
        const side = own(record, 'isSidechain') === true;
        group = { id, prompt: side ? sidePrompt : prompt, promptLost: side ? false : lostBefore && lostUserBefore, requestId: str(record, 'requestId'), model: undefined, usage: undefined, stop: undefined, failed: false, texts: [], tools: [], lastTime: gap('not_in_feed'), textLost: lostBefore };
        groups.set(id, group);
      }
      lastGroup = group;
      const model = own(message, 'model');
      if (group.model === undefined && model !== undefined) group.model = model;
      const usage = obj(message, 'usage');
      if (usage !== undefined) group.usage = mergeUsage(group.usage, usage);
      const stop = str(message, 'stop_reason');
      if (stop !== undefined) group.stop = stop;
      if (own(record, 'isApiErrorMessage') === true) group.failed = true;
      const time = own(record, 'timestamp');
      if (time !== undefined) group.lastTime = laterTime(group.lastTime, timeFrom(time, isoMs));
      const content = own(message, 'content');
      group.texts.push(...textBlocks(content));
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!isObj(block) || own(block, 'type') !== 'tool_use') continue;
          group.tools.push({ id: str(block, 'id'), name: own(block, 'name'), input: own(block, 'input'), at: isoMs(time) });
        }
      }
    }
  }

  // A lost line at the end of the log may have been the end of the reply that is open.
  if (lostLine && lastGroup !== undefined) lastGroup.textLost = true;
  const calls: CallInput[] = [];
  const tools: ToolInput[] = [];
  for (const group of groups.values()) {
    const usage = group.usage;
    const start = group.requestId === undefined ? undefined : starts.get(group.requestId);
    const outcome: Known<Outcome> = group.failed ? known('failed') : group.stop === undefined ? gap('not_reported') : ((): Known<Outcome> => { const mapped = STOPS.get(group.stop); return mapped === undefined ? gap('malformed') : known(mapped); })();
    calls.push({
      key: group.id,
      model: modelName(group.model),
      tokens: {
        input: count(usage, 'input_tokens'),
        output: count(usage, 'output_tokens'),
        cacheRead: count(usage, 'cache_read_input_tokens'),
        cacheWrite: count(usage, 'cache_creation_input_tokens'),
        reasoning: gap('not_in_feed'),
      },
      startedAt: start === undefined ? gap('not_in_feed') : known(start),
      endedAt: group.lastTime,
      firstOutputAt: null,
      outcome,
      prompt: !captureText ? gap('text_off') : group.promptLost ? gap('malformed') : group.prompt === null ? gap('not_in_feed') : known(group.prompt),
      response: !captureText ? gap('text_off') : group.failed ? gap('not_reported') : group.textLost ? gap('malformed') : known(group.texts.join('\n')),
      reasoningChars: null,
    });
    for (const tool of group.tools) {
      let input: string | null = null;
      if (toolDetail === 'full' && tool.input !== undefined) input = JSON.stringify(tool.input);
      tools.push({
        call: group.id,
        category: categoryOf(tool.name),
        name: toolDetail === 'categories' ? null : toolName(tool.name),
        input,
        output: toolDetail === 'full' && tool.id !== undefined ? results.get(tool.id) ?? null : null,
        at: tool.at ?? null,
      });
    }
  }
  const kept = limitRecord(calls, tools);
  return { ok: true, feeds: ['engine-log'], calls: kept.calls, tools: kept.tools, malformed, truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools };
}
