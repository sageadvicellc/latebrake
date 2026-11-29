import { gap, isKnown, known, type Known } from './known.js';
import { looksLikeSecret } from '../../gauge-manifest/src/secrets.js';
import { redact } from './redact.js';
import { HOME_INSIDE } from './tools.js';
import { MAX_CALLS_PER_RECORD, MAX_EVENTS_PER_TRACE, MAX_KEY_LENGTH, MAX_TEXT_BYTES, MAX_TIME_MS, MAX_TOOLS_PER_RECORD, MAX_TRACE_BYTES, isToolDetail, type ToolDetail } from './vocab.js';
import type { CallInput, ImportOptions, ToolInput } from './feed.js';
import { fitWindow } from './window.js';

/**
 * The small readers that every importer uses. An importer reads an engine log through an allow-list: it names the keys it needs, reads each as an own data property, and ignores every other key. So an identity field of a log
 * (an account, an organization, an email, a folder, a machine name) is not copied, because no importer asks for it. Nothing here reads a key that the importer did not name.
 */

/** The most bytes of a log that an importer reads, and the longest line. A log over the first is refused. A line over the second is skipped and counted. */
export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
export const MAX_LINE_CHARS = 4 * 1024 * 1024;
/** The most lines that an importer reads. */
export const MAX_IMPORT_LINES = 2_000_000;

export type Obj = Readonly<Record<string, unknown>>;

/** The place in a list of records of a line that was over the line cap and was not read. An importer that sees it knows that text before or after it may be lost. */
export const LOST_LINE: Obj = Object.freeze({ lost: true });
/** The same, for a line that was a line of the person: its first 4 KiB hold the key `"type":"user"`. A prompt may be lost with it. */
export const LOST_USER_LINE: Obj = Object.freeze({ lost: true, user: true });
/** The same, for a line that has a type that is not `user`: it was a line of something else, and no prompt was lost with it. */
export const LOST_OTHER_LINE: Obj = Object.freeze({ lost: true, other: true });
export const isLost = (record: Obj): boolean => record === LOST_LINE || record === LOST_USER_LINE || record === LOST_OTHER_LINE;
/** A type key is `{` or `,` and then `"type":"..."` with its quotes bare: inside a string the quotes are escaped, and a text in a string is not a key. */
const USER_KEY = /[{,]\s*"type"\s*:\s*"user"/;
const ANY_KEY = /[{,]\s*"type"\s*:\s*"[^"\\]*"/;
const TYPE_SCAN = 4096;
/** What a line that was lost was, from the first 4 KiB of it. A line with no type key in them is of unknown kind. */
const kindOfLost = (line: string): Obj => { const head = line.slice(0, TYPE_SCAN); return USER_KEY.test(head) ? LOST_USER_LINE : ANY_KEY.test(head) ? LOST_OTHER_LINE : LOST_LINE; };

export const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads one own property. An inherited key (`__proto__`, `constructor`) reads as missing. */
export const own = (record: Obj | undefined, key: string): unknown => (record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined);
export const str = (record: Obj | undefined, key: string): string | undefined => { const value = own(record, key); return typeof value === 'string' ? value : undefined; };
export const obj = (record: Obj | undefined, key: string): Obj | undefined => { const value = own(record, key); return isObj(value) ? value : undefined; };
export const list = (record: Obj | undefined, key: string): readonly unknown[] | undefined => { const value = own(record, key); return Array.isArray(value) ? value : undefined; };

/** The text of a log, checked: it must be a string within the size cap. */
export function checkLog(text: unknown): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: 'request' | 'too_large' } {
  if (typeof text !== 'string') return { ok: false, reason: 'request' };
  if (text.length > MAX_IMPORT_BYTES || Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES) return { ok: false, reason: 'too_large' };
  return { ok: true, text };
}

/** Reads JSON Lines. A blank line is nothing. A line that is not JSON, is not a record, is over the line cap, or is past the most lines that an importer reads is counted as malformed. */
export function jsonLines(text: string): { readonly records: Obj[]; readonly malformed: number } {
  const records: Obj[] = [];
  let malformed = 0, read = 0;
  // A line that cannot be read is counted, and it is left in its place in the list as `LOST_LINE`, so that an importer can tell which text near it may be lost.
  const lose = (line: string): void => { malformed += 1; records.push(kindOfLost(line)); };
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    read += 1;
    if (read > MAX_IMPORT_LINES || line.length > MAX_LINE_CHARS) { lose(line); continue; }
    try {
      const value: unknown = JSON.parse(line);
      if (isObj(value)) records.push(value); else lose(line);
    } catch {
      lose(line);
    }
  }
  return { records, malformed };
}

/** Reads a whole JSON text that holds one record. */
export function jsonRecord(text: string): Obj | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObj(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** An ISO 8601 time with a zone, as milliseconds since the epoch. Any other text, and a time that does not exist, is `undefined`. */
export function isoMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms >= 0 && ms <= MAX_TIME_MS ? ms : undefined;
}

/** A time that a feed gives in the field: absent is `not_in_feed`, and a value that is not a time is `malformed`. */
export function timeFrom(value: unknown, parse: (value: unknown) => number | undefined): Known<number> {
  if (value === undefined || value === null) return gap('not_in_feed');
  const ms = parse(value);
  return ms === undefined ? gap('malformed') : known(ms);
}

/** A whole number of milliseconds since the epoch that a feed gives as a number, from 0 to the last moment of year 9999. */
export const epochMs = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIME_MS ? value : undefined);

/** True when an id that a log gives can be the key of a call in the store: 1 to 256 characters. */
export const usableKey = (value: string): boolean => value.length >= 1 && value.length <= MAX_KEY_LENGTH;

/**
 * A count in a record of counts. No record is `not_in_feed`. A record with no such key, or a null, is `not_reported`: the engine has the figure and gave no value. Anything that is not a whole number of 0 or more is `malformed`.
 */
export function count(record: Obj | undefined, key: string): Known<number> {
  if (record === undefined) return gap('not_in_feed');
  const value = own(record, key);
  if (value === undefined || value === null) return gap('not_reported');
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? known(value) : gap('malformed');
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
/** A model name: plain characters, 128 at most, and nothing that looks like a secret or that the redaction pass would change (an email, a home path). A name that is not one is `malformed`, and a missing name is `not_in_feed`. */
export function modelName(value: unknown): Known<string> {
  if (value === undefined || value === null) return gap('not_in_feed');
  return typeof value === 'string' && MODEL.test(value) && !HOME_INSIDE.test(value) && !looksLikeSecret(value) && redact(value).total === 0 ? known(value) : gap('malformed');
}

/** The options of a call, read once: the detail is one of three words, and an unknown word reads as the default, which is the safe one. */
export function readOptions(options: ImportOptions | undefined): { readonly toolDetail: ToolDetail; readonly captureText: boolean } {
  const detail: unknown = options !== undefined && isObj(options) ? own(options, 'toolDetail') : undefined;
  const capture: unknown = options !== undefined && isObj(options) ? own(options, 'captureText') : undefined;
  return { toolDetail: isToolDetail(detail) ? detail : 'categories', captureText: capture !== false };
}

/** What a trace file keeps free: 2 KiB for a header that is not written yet, and 16 KiB for the updates of later records and the reactions of the person. The store and the importers use the same numbers. */
export const HEADER_ROOM = 2048;
export const SLACK = 16 * 1024;
/** The room that a record may take in a trace file: the byte cap of a trace, less the header and the slack. */
export const RECORD_BYTE_BUDGET = MAX_TRACE_BYTES - HEADER_ROOM - SLACK;
/** The counts of what the pass replaced, as three digits each: the line of a text with more than that is larger than the estimate, and the 16 KiB that the budget leaves covers it. */
const WORST_REDACTIONS = Object.freeze({ homePath: 999, email: 999, phone: 999, token: 999 });
/** The mark of a text, as the store would write it: its size, up to the cap of one text. */
const textMark = (size: number): unknown => ({ known: true, value: { bytes: Math.min(size, MAX_TEXT_BYTES), cut: size > MAX_TEXT_BYTES } });
const markOf = (field: Known<string>): unknown => (isKnown(field) ? textMark(field.value.length) : field);
const WRITE = '0'.repeat(32);

/** The parts of the line of a call that the estimate reads: a call that is given, or a call that is stored. */
interface CallParts {
  readonly model: Known<string>;
  readonly tokens: CallInput['tokens'];
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
  readonly firstOutputAt: number | null;
  readonly outcome: CallInput['outcome'];
  readonly prompt: unknown;
  readonly response: unknown;
  readonly reasoningChars: number | null;
}

const callLine = (call: CallParts): number => {
  const line = JSON.stringify({ v: 1, seq: MAX_EVENTS_PER_TRACE, write: WRITE, at: MAX_TIME_MS, kind: 'call', model: call.model, tokens: call.tokens, startedAt: call.startedAt, endedAt: call.endedAt, firstOutputAt: call.firstOutputAt, outcome: call.outcome, prompt: call.prompt, response: call.response, reasoningChars: call.reasoningChars, redactions: WORST_REDACTIONS });
  return line.length + 1;
};

/** The most bytes that the line of a call in the trace file takes, from the call itself: its figures as they are, and its two texts as the mark of their length. The line is a line of facts, so no text is in it. */
export function callLineBytes(call: CallInput): number {
  return callLine({ ...call, prompt: markOf(call.prompt), response: markOf(call.response) });
}

/** The same estimate for a call that is stored, with the marks that it has. A copy that is the same as the stored call has the same estimate, so it asks for no room. */
export function storedCallLineBytes(event: { readonly model: Known<string>; readonly tokens: CallInput['tokens']; readonly startedAt: Known<number>; readonly endedAt: Known<number>; readonly firstOutputAt: number | null; readonly outcome: CallInput['outcome']; readonly prompt: unknown; readonly response: unknown; readonly reasoningChars: number | null }): number {
  return callLine(event);
}

/**
 * The most bytes that the line of a tool call takes: its name, and a mark for each text that it has. An importer gives a name and a text only at the detail that the setting allows, so with no `detail` the call is read as it
 * stands. The store gives the detail that it applies: `categories` writes no name and no mark, `names` writes the name, and `full` writes a mark for each text, a gap when the call has none.
 */
export function toolLineBytes(tool: ToolInput, detail?: ToolDetail): number {
  const gapMark = { known: false, gap: 'not_in_feed' };
  const mark = (text: string | null): unknown => (detail === 'categories' || detail === 'names' ? null : text === null ? (detail === 'full' ? gapMark : null) : textMark(text.length));
  const name = detail === 'categories' ? null : tool.name;
  const line = JSON.stringify({ v: 1, seq: MAX_EVENTS_PER_TRACE, write: WRITE, at: MAX_TIME_MS, kind: 'tool', call: MAX_EVENTS_PER_TRACE, category: tool.category, name, input: mark(tool.input), output: mark(tool.output), redactions: WORST_REDACTIONS });
  return line.length + 1;
}

/**
 * Keeps a record within its limits and says what was left out. A record holds at most `MAX_CALLS_PER_RECORD` calls and `MAX_TOOLS_PER_RECORD` tool calls, and its lines fit the byte cap of a trace (`RECORD_BYTE_BUDGET`), so that a long log is
 * written whole as far as the store can hold it, and is never refused for its size. The newest are kept, since the end of a log is the part that a reader of a running session wants: calls are taken from the newest back, each with its
 * tool calls, until the budget is spent. A call that does not fit is left out with its tool calls, and so is every call before it. The newest call is always kept, with as many of its newest tool calls as fit. The tool calls with no call
 * take what is left. What was cut is counted in `truncatedCalls` and `truncatedTools`.
 */
export function limitRecord(calls: readonly CallInput[], tools: readonly ToolInput[]): { readonly calls: readonly CallInput[]; readonly tools: readonly ToolInput[]; readonly truncatedCalls: number; readonly truncatedTools: number } {
  const newestCalls = calls.length > MAX_CALLS_PER_RECORD ? calls.slice(calls.length - MAX_CALLS_PER_RECORD) : calls;
  const keys = new Set(newestCalls.map(call => call.key));
  const owned = tools.filter(tool => tool.call === null || keys.has(tool.call));
  const newestTools = owned.length > MAX_TOOLS_PER_RECORD ? owned.slice(owned.length - MAX_TOOLS_PER_RECORD) : owned;
  const kept = fitWindow(newestCalls.map(call => ({ key: call.key, fresh: true, cost: () => ({ facts: callLineBytes(call), text: 0 }) })), newestTools.map(tool => ({ call: tool.call, fresh: true, cost: () => ({ facts: toolLineBytes(tool), text: 0 }) })), { facts: RECORD_BYTE_BUDGET, text: Number.POSITIVE_INFINITY, store: Number.POSITIVE_INFINITY, events: Number.POSITIVE_INFINITY });
  const outCalls = newestCalls.filter((_, index) => kept.calls[index] === true);
  const outTools = newestTools.filter((_, index) => kept.tools[index] === true);
  return { calls: outCalls, tools: outTools, truncatedCalls: calls.length - outCalls.length, truncatedTools: tools.length - outTools.length };
}
