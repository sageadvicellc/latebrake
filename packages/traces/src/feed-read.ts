import { gap, known, type Known } from './known.js';
import { looksLikeSecret } from '../../gauge-manifest/src/secrets.js';
import { MAX_CALLS_PER_RECORD, isToolDetail, type ToolDetail } from './vocab.js';
import type { ImportOptions } from './feed.js';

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

/** Reads JSON Lines. A blank line is nothing. A line that is not JSON, is not a record, or is over the line cap is counted as malformed. */
export function jsonLines(text: string): { readonly records: Obj[]; readonly malformed: number } {
  const records: Obj[] = [];
  let malformed = 0, read = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    read += 1;
    if (read > MAX_IMPORT_LINES) { malformed += 1; continue; }
    if (line.length > MAX_LINE_CHARS) { malformed += 1; continue; }
    try {
      const value: unknown = JSON.parse(line);
      if (isObj(value)) records.push(value); else malformed += 1;
    } catch {
      malformed += 1;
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
  return Number.isFinite(ms) ? ms : undefined;
}

/** A time that a feed gives in the field: absent is `not_in_feed`, and a value that is not a time is `malformed`. */
export function timeFrom(value: unknown, parse: (value: unknown) => number | undefined): Known<number> {
  if (value === undefined || value === null) return gap('not_in_feed');
  const ms = parse(value);
  return ms === undefined ? gap('malformed') : known(ms);
}

/** A whole number of milliseconds since the epoch that a feed gives as a number. */
export const epochMs = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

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
/** A model name: plain characters, 128 at most, and nothing that looks like a secret. A name that is not one is `malformed`, and a missing name is `not_in_feed`. */
export function modelName(value: unknown): Known<string> {
  if (value === undefined || value === null) return gap('not_in_feed');
  return typeof value === 'string' && MODEL.test(value) && !looksLikeSecret(value) ? known(value) : gap('malformed');
}

/** The options of a call, read once: the detail is one of three words, and an unknown word reads as the default, which is the safe one. */
export function readOptions(options: ImportOptions | undefined): { readonly toolDetail: ToolDetail; readonly captureText: boolean } {
  const detail: unknown = options !== undefined && isObj(options) ? own(options, 'toolDetail') : undefined;
  const capture: unknown = options !== undefined && isObj(options) ? own(options, 'captureText') : undefined;
  return { toolDetail: isToolDetail(detail) ? detail : 'categories', captureText: capture !== false };
}

/** Keeps at most the cap, and says whether anything was left out. */
export function capped<T>(items: readonly T[]): { readonly items: readonly T[]; readonly capped: boolean } {
  return items.length > MAX_CALLS_PER_RECORD ? { items: items.slice(0, MAX_CALLS_PER_RECORD), capped: true } : { items, capped: false };
}
