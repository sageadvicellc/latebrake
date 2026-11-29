import { gap, known, type Known } from './known.js';
import type { CallInput, ImportOptions, ImportResult, ToolInput } from './feed.js';
import { capped, checkLog, count, isObj, isoMs, jsonLines, modelName, obj, own, readOptions, str, timeFrom, type Obj } from './feed-read.js';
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
  readonly requestId: string | undefined;
  model: unknown;
  usage: Obj | undefined;
  stop: string | undefined;
  failed: boolean;
  texts: string[];
  tools: { id: string | undefined; name: unknown; input: unknown; at: number | undefined }[];
  lastTime: Known<number>;
}

const textBlocks = (content: unknown): string[] => (Array.isArray(content) ? content.flatMap((block): string[] => (isObj(block) && own(block, 'type') === 'text' && typeof own(block, 'text') === 'string' ? [own(block, 'text') as string] : [])) : []);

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

  for (const record of records) {
    const type = str(record, 'type');
    if (type === 'api-request') {
      const requestId = str(record, 'requestId'), time = isoMs(own(record, 'timestamp'));
      if (requestId !== undefined && time !== undefined && !starts.has(requestId)) starts.set(requestId, time);
    } else if (type === 'user') {
      if (own(record, 'isMeta') === true) continue;
      const content = own(obj(record, 'message'), 'content');
      if (typeof content === 'string') prompt = content;
      else if (Array.isArray(content)) {
        const texts = textBlocks(content);
        if (texts.length > 0) prompt = texts.join('\n');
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
      if (id === undefined) { malformed += 1; continue; }
      let group = groups.get(id);
      if (group === undefined) {
        group = { id, prompt, requestId: str(record, 'requestId'), model: undefined, usage: undefined, stop: undefined, failed: false, texts: [], tools: [], lastTime: gap('not_in_feed') };
        groups.set(id, group);
      }
      const model = own(message, 'model');
      if (group.model === undefined && model !== undefined) group.model = model;
      const usage = obj(message, 'usage');
      if (usage !== undefined) group.usage = usage;
      const stop = str(message, 'stop_reason');
      if (stop !== undefined) group.stop = stop;
      if (own(record, 'isApiErrorMessage') === true) group.failed = true;
      const time = own(record, 'timestamp');
      if (time !== undefined) group.lastTime = timeFrom(time, isoMs);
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
      prompt: !captureText ? gap('text_off') : group.prompt === null ? gap('not_in_feed') : known(group.prompt),
      response: !captureText ? gap('text_off') : group.failed ? gap('not_reported') : known(group.texts.join('\n')),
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
  const kept = capped(calls);
  const keys = new Set(kept.items.map(call => call.key));
  return { ok: true, feeds: ['engine-log'], calls: kept.items, tools: kept.capped ? tools.filter(tool => tool.call !== null && keys.has(tool.call)) : tools, malformed, capped: kept.capped };
}
