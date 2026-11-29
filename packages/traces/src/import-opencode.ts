import { gap, known, type Known } from './known.js';
import type { CallInput, ImportOptions, ImportResult, ToolInput } from './feed.js';
import { checkLog, count, epochMs, isObj, jsonRecord, limitRecord, list, modelName, obj, own, readOptions, str, usableKey, type Obj } from './feed-read.js';
import { categoryOf, toolName } from './tools.js';
import type { Outcome } from './vocab.js';

/**
 * The OpenCode importer. It reads the stored session that `opencode export <session>` prints, one JSON document (the capture check of workbench issue 701 found every required field there, and found the stream to be a subset).
 *
 * What it reads: `messages[].info.{id, role, parentID, modelID, time.created, time.completed, finish, error.name, tokens}` and `messages[].parts[].{type, text, time.start, tool, state.input, state.output}`; and `info.model.id` of the session
 * when a message names no model. It reads nothing else. The session holds the folder, the paths, the project, the slug, the title, the version, and the permissions; none of these keys is named here, so none is copied. The text of an error is
 * not kept either: only that the call failed.
 *
 * A model call is one assistant message. Its prompt is the text of the message that it answers, found by `parentID`. A message with no parent, or with a parent that is not known, has no prompt, and the importer does not guess that the last message of the person was it. Its reply is its text parts.
 *
 * Reasoning tokens. OpenCode counts the reasoning tokens inside `tokens.output` and reports 0 in `tokens.reasoning`. A tokenizer is the only way to count tokens in the reasoning text, and the importer has none, so it does not guess a count.
 * A call with a reasoning part and a reported 0 has the gap `lumped_in_output` and the length of the reasoning text in characters (`reasoningChars`), and its `output` includes the reasoning. A call with no reasoning part and a reported 0 has a real 0.
 * A count above 0 is kept as it is. The reasoning text is never read into a trace.
 */

const FINISH: ReadonlyMap<string, Outcome> = new Map<string, Outcome>([
  ['stop', 'completed'], ['end_turn', 'completed'], ['end-turn', 'completed'], ['tool-calls', 'completed'], ['tool_calls', 'completed'],
  ['length', 'truncated'], ['max_tokens', 'truncated'], ['error', 'failed'], ['content-filter', 'failed'], ['abort', 'cancelled'], ['cancelled', 'cancelled'],
]);

const textOf = (parts: readonly unknown[] | undefined, type: string): string[] => (parts ?? []).flatMap((part): string[] => (isObj(part) && own(part, 'type') === type && typeof own(part, 'text') === 'string' ? [own(part, 'text') as string] : []));

function outcomeOf(info: Obj | undefined): Known<Outcome> {
  const error = obj(info, 'error');
  if (error !== undefined) return known(str(error, 'name') === 'MessageAbortedError' ? 'cancelled' : 'failed');
  const finish = own(info, 'finish');
  if (finish === undefined || finish === null) return gap('not_reported');
  const mapped = typeof finish === 'string' ? FINISH.get(finish) : undefined;
  return mapped === undefined ? gap('malformed') : known(mapped);
}

function reasoningOf(tokens: Obj | undefined, chars: number | null): Known<number> {
  const reported = count(tokens, 'reasoning');
  if (reported.known && reported.value === 0 && chars !== null && chars > 0) return gap('lumped_in_output');
  return reported;
}

export function importOpenCode(text: string, options?: ImportOptions): ImportResult {
  const log = checkLog(text);
  if (!log.ok) return log;
  const { toolDetail, captureText } = readOptions(options);
  const document = jsonRecord(log.text);
  if (document === undefined) return { ok: true, feeds: ['engine-log'], calls: [], tools: [], malformed: log.text.trim() === '' ? 0 : 1, truncatedCalls: 0, truncatedTools: 0 };
  const sessionModel = own(obj(obj(document, 'info'), 'model'), 'id');
  const messages = list(document, 'messages') ?? [];
  let malformed = 0;
  const users = new Map<string, string>();
  const calls: CallInput[] = [];
  const tools: ToolInput[] = [];

  for (const message of messages) {
    if (!isObj(message)) { malformed += 1; continue; }
    const info = obj(message, 'info'), parts = list(message, 'parts'), role = str(info, 'role'), id = str(info, 'id');
    if (role === 'user') {
      const prompt = textOf(parts, 'text').join('\n');
      if (id !== undefined) users.set(id, prompt);
      continue;
    }
    if (role !== 'assistant' || id === undefined) continue;
    if (!usableKey(id)) { malformed += 1; continue; }
    const parent = str(info, 'parentID');
    // The prompt is the message that the call answers, by its parent. A parent that is not known yet, or none, gives no prompt: the last message of the person is not a guess that this importer makes.
    const prompt = parent !== undefined && users.has(parent) ? users.get(parent) ?? null : null;
    const time = obj(info, 'time'), tokens = obj(info, 'tokens');
    const created = epochMs(own(time, 'created')), completed = epochMs(own(time, 'completed'));
    const reasoning = textOf(parts, 'reasoning');
    const chars = reasoning.length > 0 ? reasoning.reduce((total, part) => total + part.length, 0) : null;
    const replies = textOf(parts, 'text');
    const starts = (parts ?? []).flatMap((part): number[] => {
      if (!isObj(part)) return [];
      const type = own(part, 'type');
      const start = type === 'text' || type === 'reasoning' ? epochMs(own(obj(part, 'time'), 'start')) : undefined;
      return start === undefined ? [] : [start];
    });
    const cache = obj(tokens, 'cache');
    const error = obj(info, 'error') !== undefined;
    calls.push({
      key: id,
      model: modelName(own(info, 'modelID') ?? sessionModel),
      tokens: { input: count(tokens, 'input'), output: count(tokens, 'output'), cacheRead: count(cache, 'read'), cacheWrite: count(cache, 'write'), reasoning: reasoningOf(tokens, chars) },
      startedAt: created === undefined ? gap(own(time, 'created') === undefined ? 'not_in_feed' : 'malformed') : known(created),
      endedAt: completed === undefined ? gap(own(time, 'completed') === undefined ? 'not_finished' : 'malformed') : known(completed),
      firstOutputAt: starts.length > 0 ? Math.min(...starts) : null,
      outcome: outcomeOf(info),
      prompt: !captureText ? gap('text_off') : prompt === null ? gap('not_in_feed') : known(prompt),
      response: !captureText ? gap('text_off') : error && replies.length === 0 ? gap('not_reported') : known(replies.join('\n')),
      reasoningChars: chars,
    });
    for (const part of parts ?? []) {
      if (!isObj(part) || own(part, 'type') !== 'tool') continue;
      const name = own(part, 'tool'), state = obj(part, 'state');
      const input = own(state, 'input'), output = own(state, 'output');
      tools.push({
        call: id,
        category: categoryOf(name),
        name: toolDetail === 'categories' ? null : toolName(name),
        input: toolDetail === 'full' && input !== undefined ? JSON.stringify(input) : null,
        output: toolDetail === 'full' && typeof output === 'string' ? output : null,
        at: epochMs(own(obj(state, 'time'), 'start')) ?? null,
      });
    }
  }
  const kept = limitRecord(calls, tools);
  return { ok: true, feeds: ['engine-log'], calls: kept.calls, tools: kept.tools, malformed, truncatedCalls: kept.truncatedCalls, truncatedTools: kept.truncatedTools };
}
