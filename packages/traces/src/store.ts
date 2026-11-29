import { createHash } from 'node:crypto';
import { isEmoji, normalizeEmoji } from './emoji.js';
import type { Known } from './known.js';
import { gap, isKnown, known } from './known.js';
import { modelName } from './feed-read.js';
import { toolName } from './tools.js';
import { NO_REDACTIONS, addCounts, redact, type RedactionCounts } from './redact.js';
import { checkRecord, type RecordInput, type RecordRefusal } from './record.js';
import { createReads, answer, invalid, isTraceId, unknown, type Answer, type ReadApi } from './reads.js';
import { createGaugeTraces, type GaugeAccess, type GaugeTraces } from './reader.js';
import { eventLine, factBytesOf, headerLine, lineBytes, textLine, type CallEvent, type ReactionEvent, type StoredEvent, type TextMark, type TextRecord, type ToolEvent, type TraceState } from './trace-state.js';
import {
  DEFAULT_RETENTION_DAYS, DEFAULT_TOOL_DETAIL, MAX_EVENTS_PER_TRACE, MAX_TOMBSTONES, MAX_GROUPS, MAX_KEYSTONES, MAX_KEYSTONE_BYTES, MAX_STORE_BYTES, MAX_TEXT_BYTES, MAX_TIME_MS, MAX_TEXT_FILE_BYTES, MAX_TRACES, MAX_TRACE_BYTES,
  checkRetention, isToolDetail, type CapName, type TextRole, type ToolDetail,
} from './vocab.js';
import { reactionsOf } from './views.js';
import { Tombstones, type Buried } from './tombstones.js';
import { fitWindow, type WindowCall, type WindowTool } from './window.js';
import { HEADER_ROOM, SLACK, callLineBytes, storedCallLineBytes, toolLineBytes } from './feed-read.js';
import { hasExactly, plainRecord } from '../../relay/src/read.js';

/**
 * The trace store of the contract: the writer that a feed uses, the acts of the person, the reads of the person, and the reads of a Gauge. It lives in memory and holds the rules that the Rust core will hold on disk: the lines it writes
 * (`rawLines`), the caps, the retention, the pins, and the redaction pass. Nothing here touches a file, a socket, or a clock of its own: the clock is the `now` option.
 *
 * Who may do what: `feed` writes. `person` reads everything and does every act: reaction, pin, delete, clear, and the settings. `gauge(access)` reads under the grants of a Gauge and holds no call that writes. The core calls `expire`.
 */

export interface Caps {
  readonly traces: number;
  readonly groups: number;
  readonly traceBytes: number;
  readonly traceEvents: number;
  readonly textBytes: number;
  readonly storeBytes: number;
  readonly keystones: number;
  readonly keystoneBytes: number;
  /** The most write ids that the tombstones of deleted traces hold. */
  readonly tombstones: number;
}

export const DEFAULT_CAPS: Caps = Object.freeze({
  traces: MAX_TRACES, groups: MAX_GROUPS, traceBytes: MAX_TRACE_BYTES, traceEvents: MAX_EVENTS_PER_TRACE, textBytes: MAX_TEXT_FILE_BYTES, storeBytes: MAX_STORE_BYTES, keystones: MAX_KEYSTONES, keystoneBytes: MAX_KEYSTONE_BYTES, tombstones: MAX_TOMBSTONES,
});

export interface TraceStoreOptions {
  /** The clock, in milliseconds since the epoch. */
  readonly now?: () => number;
  /** Tracing is off until the person turns it on. */
  readonly enabled?: boolean;
  readonly retentionDays?: number;
  readonly toolDetail?: ToolDetail;
  readonly captureText?: boolean;
  /** The home folders of this computer, which the redaction pass hides. */
  readonly homes?: readonly string[];
  readonly caps?: Partial<Caps>;
}

/** The seams of a test. They are not a setting and are not part of the public options: `createTraceStore` takes none. */
export interface TraceStoreSeams {
  /** The redaction pass, which a test replaces by one that throws or misbehaves. */
  readonly redactor?: typeof redact;
  /** Runs when a write is built and about to be made. A test throws here to prove that a fault of the write changes nothing. */
  readonly beforeCommit?: () => void;
}

export interface Settings {
  readonly enabled: boolean;
  readonly retentionDays: number;
  readonly toolDetail: ToolDetail;
  readonly captureText: boolean;
}

export type StoreFull = { readonly ok: false; readonly code: 'GAUGE_TRACE_STORE_FULL'; readonly reason: CapName };
const full = (reason: CapName): StoreFull => ({ ok: false, code: 'GAUGE_TRACE_STORE_FULL', reason });

export interface Recorded {
  /** The id of the trace, or `null` when tracing is off: nothing was written, so there is no trace to name. */
  readonly trace: string | null;
  /** How many events were written. */
  readonly written: number;
  /** How many calls and tool calls were already in the trace, so nothing was written for them. */
  readonly duplicates: number;
  /** How many calls came again with more known fields than the stored call, and replaced it. */
  readonly updated: number;
  /** How many calls came again with other known content than the stored call, or twice in one record. They are not written. */
  readonly conflicting: number;
  /** How many calls and tool calls the person deleted before, so nothing was written for them. */
  readonly skippedDeleted: number;
  /** How many tool calls named a call that is not in the record or in the trace, so nothing was written for them. */
  readonly orphanTools: number;
  /** How many new calls the store left out because the trace had no room for them (the oldest new calls go first), as the importer counts `truncatedCalls`. They are also in the header. */
  readonly truncatedCalls: number;
  /** How many new tool calls the store left out for the same reason. */
  readonly truncatedTools: number;
  /** The lines that the importer of this record could not read. A record with no calls writes nothing, and says this. */
  readonly skippedLines: number;
  /** True once, on the first record of a trace after tombstones of it were dropped: what the person deleted may have come back. */
  readonly tombstoneLost: boolean;
  /** True when tracing is off, so nothing was written. */
  readonly off: boolean;
}
export type StoreFault = { readonly ok: false; readonly code: 'GAUGE_TRACE_INTERNAL'; readonly reason: 'calls' | 'tools' | 'write'; readonly index: number };
export type RecordAnswer = { readonly ok: true; readonly value: Recorded } | RecordRefusal | StoreFull | StoreFault;

/** What the pass of redaction threw, kept as the cause. */
class RedactionFailure extends Error {
  constructor(readonly redactionCause: unknown) { super('the redaction pass failed'); }
}

export interface PersonStatus extends Settings {
  readonly traces: number;
  readonly runs: number;
  readonly keystones: number;
  readonly redactions: number;
  readonly textDeletedTraces: number;
  /** The bytes of the fact lines, and of the text lines. */
  readonly bytes: number;
  readonly textBytes: number;
}

export interface Reacted {
  readonly trace: string;
  readonly call: number;
  /** The emoji now, or `null` for a removal. */
  readonly emoji: string | null;
  /** The sequence number of the latest reaction event of the call, or `null` when it has none. */
  readonly seq: number | null;
  /** False when the call already had this reaction, so nothing was written. */
  readonly changed: boolean;
}

type Done<T> = { readonly ok: true; readonly value: T };
type SetRefusal = { readonly ok: false; readonly code: 'GAUGE_TRACE_INVALID'; readonly reason: 'retention' | 'detail' | 'setting' };

export interface Person extends ReadApi {
  settings(): Settings;
  status(): Answer<PersonStatus>;
  setEnabled(enabled: boolean): Done<{ readonly enabled: boolean }> | SetRefusal;
  setRetention(days: number): Done<{ readonly retentionDays: number }> | SetRefusal;
  setToolDetail(detail: ToolDetail): Done<{ readonly toolDetail: ToolDetail }> | SetRefusal;
  setCaptureText(capture: boolean): Done<{ readonly captureText: boolean }> | SetRefusal;
  /** The person reacts to a model call. A new emoji is a new event, and the latest counts. The first reaction pins the trace. */
  react(request: { readonly trace: string; readonly call: number; readonly emoji: string }): Answer<Reacted> | StoreFull;
  /** The person removes a reaction. It is a new event, and the trace stays pinned. */
  removeReaction(request: { readonly trace: string; readonly call: number }): Answer<Reacted> | StoreFull;
  unpin(trace: string): Answer<{ readonly trace: string; readonly pinned: false }>;
  deleteTrace(trace: string): Answer<{ readonly removed: 1; readonly tombstonesDropped: number; readonly tombstonesDroppedTraces: readonly string[] }>;
  /** Deletes the text of one trace, or of every trace when no trace is given. The facts stay. */
  deleteText(trace?: string | undefined): Answer<{ readonly traces: number }>;
  clear(): Answer<{ readonly removed: number; readonly tombstonesDropped: number; readonly tombstonesDroppedTraces: readonly string[] }>;
  /** The lines of the files, as a program that reads the files would see them: the header and the events, and the text records. */
  rawLines(trace: string): Answer<{ readonly facts: readonly string[]; readonly text: readonly string[] }>;
}

export interface TraceStore {
  readonly feed: { record(input: RecordInput): RecordAnswer };
  readonly person: Person;
  gauge(access: GaugeAccess): GaugeTraces;
  /** Retention: removes the traces whose last event is older than the retention period, except the pinned ones. The core runs it. */
  expire(): { readonly removed: number };
}

const DAY = 86_400_000;
const FUTURE_MS = 5 * 60 * 1000;
const RAW_TEXT_LIMIT = 16 * 1024 * 1024;
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Cuts a text to the cap in bytes, on the edge of a character. */
function cutText(text: string): { readonly text: string; readonly cut: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= MAX_TEXT_BYTES) return { text, cut: false };
  let end = MAX_TEXT_BYTES;
  // A byte that starts with the bits 10 continues a character, so the cut moves back to the start of that character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString('utf8'), cut: true };
}

/** The key of the feed that a record speaks for: the engine log, whenever the record holds it (a joined stream is still the log of the engine), and else the feeds of the record in sorted order, so the order in the record does not matter. */
const feedKey = (feeds: readonly string[]): string => (feeds.includes('engine-log') ? 'engine-log' : [...new Set(feeds)].sort().join('+'));

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

function readCaps(given: Partial<Caps> | undefined): Caps {
  const caps: Record<string, number> = { ...DEFAULT_CAPS };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!Object.hasOwn(DEFAULT_CAPS, name) || !positive(value)) throw new TypeError(`traces: the cap ${name} is a whole number of 1 or more`);
    caps[name] = value;
  }
  return Object.freeze(caps) as unknown as Caps;
}

export function createTraceStore(options: TraceStoreOptions = {}): TraceStore {
  return build(options, {});
}

/** @internal Only for the tests of this package: the store with its seams. It is not exported by the index. */
export function createTraceStoreWithSeams(options: TraceStoreOptions, seams: TraceStoreSeams): TraceStore {
  return build(options, seams);
}

function build(options: TraceStoreOptions, seams: TraceStoreSeams): TraceStore {
  const clock = options.now ?? Date.now;
  const settings = {
    enabled: options.enabled ?? false,
    retentionDays: options.retentionDays ?? DEFAULT_RETENTION_DAYS,
    toolDetail: options.toolDetail ?? DEFAULT_TOOL_DETAIL,
    captureText: options.captureText ?? true,
  };
  if (typeof settings.enabled !== 'boolean' || typeof settings.captureText !== 'boolean' || !isToolDetail(settings.toolDetail) || !checkRetention(settings.retentionDays).ok) throw new TypeError('traces: a setting of the store is not of its kind');
  const caps = readCaps(options.caps);
  const homes = options.homes ?? [];
  const rawRedactor = seams.redactor ?? redact;
  /** The pass, where a size failure (a `RangeError`) or a failure of a pattern (a `SyntaxError`) is a `RedactionFailure`. Any other throw is a fault of the store, and passes as it is. */
  const redactor: typeof redact = (text, opts) => {
    try { return rawRedactor(text, opts); } catch (cause) {
      if (cause instanceof RangeError || cause instanceof SyntaxError) throw new RedactionFailure(cause);
      throw cause;
    }
  };
  const traces = new Map<string, TraceState>();
  /** The write ids of the traces that the person deleted, by engine and trace. A feed that writes a deleted call again is skipped. Expiry leaves none. */
  const tombstones = new Tombstones(caps.tombstones);
  /** Buries a trace. Gives how many write ids of the tombstones had to be dropped to keep their cap, and the traces that lost some. */
  const bury = (trace: TraceState): Buried => tombstones.bury(trace.engine, trace.id, trace.events.flatMap(event => (event.kind === 'reaction' ? [] : [event.write])));
  const now = (): number => Math.floor(clock());

  const bytesOf = (trace: TraceState): number => factBytesOf(trace) + trace.textBytes;
  const keystones = (): TraceState[] => [...traces.values()].filter(trace => trace.pinned);
  /** The bytes of every trace, and how many traces each run has. They change with each write, so a write does not walk the other traces. */
  let totalBytes = 0;
  const runs = new Map<string, number>();
  const join = (trace: TraceState): void => { runs.set(trace.run, (runs.get(trace.run) ?? 0) + 1); };
  /** Takes a trace out of the store, and out of the totals. */
  function remove(id: string): TraceState | undefined {
    const trace = traces.get(id);
    if (trace === undefined) return undefined;
    traces.delete(id);
    totalBytes -= bytesOf(trace);
    const left = (runs.get(trace.run) ?? 1) - 1;
    if (left <= 0) runs.delete(trace.run); else runs.set(trace.run, left);
    return trace;
  }
  const expiredAt = (): number => now() - settings.retentionDays * DAY;
  const expirable = (except?: string): TraceState[] => { const edge = expiredAt(); return [...traces.values()].filter(trace => !trace.pinned && trace.id !== except && trace.writtenAt < edge); };

  function expire(except?: string): { removed: number } {
    const gone = expirable(except);
    for (const trace of gone) remove(trace.id);
    return { removed: gone.length };
  }

  /**
   * The cap that a write would pass, or `undefined`. It changes nothing. `reclaim` is true when the store is over its size cap and the traces that retention would remove make room: the caller then runs retention, after it has
   * decided to write, so a write that is refused changes nothing.
   */
  function overCap(trace: TraceState, events: number, factBytes: number, textBytes: number, existing: TraceState | undefined): { readonly over?: CapName; readonly reclaim: boolean } {
    if (events > caps.traceEvents) return { over: 'trace_events', reclaim: false };
    if (factBytes > caps.traceBytes) return { over: 'trace_bytes', reclaim: false };
    if (textBytes > caps.textBytes) return { over: 'text_bytes', reclaim: false };
    const mine = factBytes + textBytes;
    const others = totalBytes - (existing === undefined ? 0 : bytesOf(existing));
    let reclaim = false;
    if (others + mine > caps.storeBytes) {
      const freed = expirable(trace.id).reduce((sum, item) => sum + bytesOf(item), 0);
      if (others - freed + mine > caps.storeBytes) return { over: 'store_bytes', reclaim: false };
      reclaim = true;
    }
    if (trace.pinned) {
      const others2 = keystones().filter(item => item.id !== trace.id).reduce((sum, item) => sum + bytesOf(item), 0);
      if (others2 + mine > caps.keystoneBytes) return { over: 'keystone_bytes', reclaim: false };
    }
    return { reclaim };
  }

  /** The write of one record. A throw that nothing below catches is a fault of the store, and `feed.record` gives it as `GAUGE_TRACE_INTERNAL`. */
  function recordNow(raw: RecordInput): RecordAnswer {
      if (!settings.enabled) {
        return { ok: true, value: { trace: null, written: 0, duplicates: 0, updated: 0, conflicting: 0, skippedDeleted: 0, orphanTools: 0, truncatedCalls: 0, truncatedTools: 0, skippedLines: 0, tombstoneLost: false, off: true } };
      }
      const checked = checkRecord(raw);
      if (!checked.ok) return checked;
      const input = checked.value;
      const id = `t-${input.session}`;
      const existing = traces.get(id);
      if (existing !== undefined && (existing.engine !== input.engine || existing.harness !== input.harness || existing.run !== input.run || existing.route !== input.route)) return { ok: false, code: 'GAUGE_TRACE_INVALID', reason: 'mismatch' };
      if (existing === undefined) {
        if (traces.size >= caps.traces) return full('traces');
        if (!runs.has(input.run) && runs.size >= caps.groups) return full('groups');
      }
      const at0 = now();
      /** A time of a feed that gives an event its time is kept at five minutes after the clock at the most (the record check holds it at 0 or more), so no engine log can make a trace live longer or sort it into the future. The times of the call itself stay as the feed gave them. */
      const clampTime = (time: number): number => Math.min(time, at0 + FUTURE_MS);
      const draft: TraceState = existing ?? {
        id, engine: input.engine, harness: input.harness, session: input.session, run: input.run, route: input.route, createdAt: at0, writtenAt: at0, feeds: [], droppedBy: new Map(), skippedLines: 0, truncatedCalls: 0, truncatedTools: 0, events: [], texts: [], writes: new Map(),
        nextSeq: 1, nextTextSeq: 1, pinned: false, textDeleted: false, eventBytes: 0, textBytes: 0,
      };
      const events: StoredEvent[] = [], texts: TextRecord[] = [], writes = new Map<string, number>();
      let seq = draft.nextSeq, textSeq = draft.nextTextSeq, duplicates = 0, skippedDeleted = 0, skippedDeletedTools = 0, orphanTools = 0, callsInRecord = 0, toolsInRecord = 0, eventBytes = 0, textBytes = 0;
      const buriedWrite = (write: string): boolean => tombstones.has(input.engine, id, write);
      const seen = (write: string): number | undefined => draft.writes.get(write) ?? writes.get(write);

      interface PreparedText { readonly mark: Known<TextMark>; readonly counts: RedactionCounts; readonly record?: { readonly text: string; readonly cut: boolean; readonly redactions: number } }
      /** Makes the mark of one text and the record that would hold it, and writes nothing. The text is redacted whole, then cut. */
      const prepareText = (field: Known<string>): PreparedText => {
        if (draft.textDeleted) return { mark: isKnown(field) ? gap('text_deleted') : field, counts: NO_REDACTIONS };
        if (!settings.captureText) return { mark: gap('text_off'), counts: NO_REDACTIONS };
        if (!isKnown(field)) return { mark: field, counts: NO_REDACTIONS };
        const redacted = redactor(field.value.length > RAW_TEXT_LIMIT ? field.value.slice(0, RAW_TEXT_LIMIT) : field.value, { homes });
        const cut = cutText(redacted.text);
        const size = Buffer.byteLength(cut.text, 'utf8');
        const mark = known(Object.freeze({ bytes: size, cut: cut.cut }));
        return size > 0 ? { mark, counts: redacted.counts, record: { text: cut.text, cut: cut.cut, redactions: redacted.total } } : { mark, counts: redacted.counts };
      };
      /** Writes the record of a prepared text, for an event. */
      const emitText = (prepared: PreparedText, event: number, at: number, role: TextRole): void => {
        if (prepared.record === undefined) return;
        const record: TextRecord = { seq: textSeq, at, event, role, ...prepared.record };
        textSeq += 1;
        texts.push(record);
        textBytes += lineBytes(textLine(record));
      };
      /** The texts that the window already made, by the place of the item in the record. A text is made once, and an item that is left out never keeps one. */
      const made_ = new Map<string, PreparedText>();
      const prep = (key: string, field: Known<string>): PreparedText => { let item = made_.get(key); if (item === undefined) { item = prepareText(field); made_.set(key, item); } return item; };
      const textMark = (field: Known<string>, event: number, at: number, role: TextRole, key?: string): { mark: Known<TextMark>; counts: RedactionCounts } => {
        const prepared = key === undefined ? prepareText(field) : prep(key, field);
        emitText(prepared, event, at, role);
        return prepared;
      };
      const push = (event: StoredEvent): void => { events.push(Object.freeze(event)); eventBytes += lineBytes(eventLine(event)); };
      const replacements = new Map<number, CallEvent>();
      let updated = 0, conflicting = 0, textIndex: Map<number, TextRecord[]> | undefined;
      const textsOf = (event: number): TextRecord[] => {
        if (textIndex === undefined) {
          textIndex = new Map();
          for (const record of draft.texts) { const list = textIndex.get(record.event); if (list === undefined) textIndex.set(record.event, [record]); else list.push(record); }
        }
        return textIndex.get(event) ?? [];
      };

      const removedTexts = new Set<TextRecord>();
      /**
       * A call that came again. A call is provisional while its end is a gap, or its outcome is the gap `not_finished` or `not_reported`: it was read while it ran. A copy that is newer replaces a provisional call, in its place and with
       * its number: each field that the copy knows is taken from the copy, and each field that it does not know stays. Any other copy is read by this rule: a known field stays, a gap that the copy knows is filled, and two known values
       * that differ are a conflict that writes nothing of the call. A call with nothing to add is a duplicate.
       */
      const again = (stored: CallEvent, call: RecordInput['calls'][number], index: number): 'same' | 'updated' | 'conflicting' | 'updated and conflicting' => {
        // A call is running when its end is a gap, or when its outcome is a gap that says it is not over: `not_finished` or `not_reported`. A gap that is permanent (`not_in_feed`, or an outcome that was not understood) is not.
        const provisional = !isKnown(stored.endedAt) || (!isKnown(stored.outcome) && (stored.outcome.gap === 'not_finished' || stored.outcome.gap === 'not_reported'));
        // The texts of the copy are redacted and cut once, and compared with the stored ones in the unit that is stored: bytes of the text as it is written.
        const preparedPrompt = prep(`c${index}p`, call.prompt), preparedResponse = prep(`c${index}r`, call.response);
        // A copy is newer when no field that grows is smaller, and one of them is larger: its end is the same or later, and its output tokens are not fewer, and its texts are not smaller, and at least one of them is more. A field that
        // one of the two does not know is not compared. Only a newer copy replaces a running call, so an older copy that comes late changes nothing, and a copy that is the same as the stored call fills what is missing and no more.
        const order = (old: number | undefined, incoming: number | undefined): -1 | 0 | 1 => (old === undefined || incoming === undefined ? 0 : incoming > old ? 1 : incoming < old ? -1 : 0);
        const grew = (old: Known<number>, incoming: Known<number>): -1 | 0 | 1 => (!isKnown(old) && isKnown(incoming) ? 1 : order(isKnown(old) ? old.value : undefined, isKnown(incoming) ? incoming.value : undefined));
        // A text that redaction made smaller is not smaller: a reply that was cut in the middle of an address (`someone@exa`) and comes whole (`someone@example.com`) is redacted to fewer bytes. Where the copy has more redactions in
        // a text than the stored text has, the text is read as larger.
        const redactionsOf = (role: TextRole, prepared: PreparedText): [number, number] => [textsOf(stored.seq).find(record => record.role === role)?.redactions ?? 0, prepared.counts.homePath + prepared.counts.email + prepared.counts.phone + prepared.counts.token];
        const bytesGrew = (old: Known<TextMark>, role: TextRole, prepared: PreparedText): -1 | 0 | 1 => {
          const incoming = prepared.mark;
          if (!isKnown(old) && isKnown(incoming)) return 1;
          const move = order(isKnown(old) ? old.value.bytes : undefined, isKnown(incoming) ? incoming.value.bytes : undefined);
          if (move >= 0) return move;
          const [was, now] = redactionsOf(role, prepared);
          return now > was ? 1 : move;
        };
        const moves = [grew(stored.endedAt, call.endedAt), grew(stored.tokens.output, call.tokens.output), bytesGrew(stored.prompt, 'prompt', preparedPrompt), bytesGrew(stored.response, 'reply', preparedResponse)];
        // An end that moves back while the output tokens and the reply grow is a clock that is skewed, and it is read as growth, for a call that is running. Fewer tokens, or a reply that is not larger, is not.
        const tie = moves.every(move => move === 0);
        if (provisional && moves[0] === -1 && moves[1] === 1 && (moves[2] as number) >= 0 && moves[3] === 1) moves[0] = 0;
        const newer = moves.every(move => move >= 0) && moves.some(move => move > 0);
        const replace = provisional && newer;
        let filled = false, conflict = false, differs = false;
        const pick = <T>(old: Known<T>, incoming: Known<T>): Known<T> => {
          if (!isKnown(incoming)) return old;
          if (!isKnown(old)) { filled = true; return incoming; }
          if (old.value === incoming.value) return old;
          if (replace) { filled = true; return incoming; }
          differs = true;
          return old;
        };
        const optional = (old: number | null, incoming: number | null): number | null => {
          if (incoming === null) return old;
          if (old === null) { filled = true; return incoming; }
          if (old === incoming) return old;
          if (replace) { filled = true; return incoming; }
          differs = true;
          return old;
        };
        const model = pick(stored.model, isKnown(call.model) ? modelName(call.model.value) : call.model);
        const tokens = Object.freeze({
          input: pick(stored.tokens.input, call.tokens.input), output: pick(stored.tokens.output, call.tokens.output), cacheRead: pick(stored.tokens.cacheRead, call.tokens.cacheRead),
          cacheWrite: pick(stored.tokens.cacheWrite, call.tokens.cacheWrite), reasoning: pick(stored.tokens.reasoning, call.tokens.reasoning),
        });
        const startedAt = pick(stored.startedAt, call.startedAt), endedAt = pick(stored.endedAt, call.endedAt), outcome = pick(stored.outcome, call.outcome);
        const firstOutputAt = optional(stored.firstOutputAt, call.firstOutputAt), reasoningChars = optional(stored.reasoningChars, call.reasoningChars);
        let counts = stored.redactions;
        const fresh: { role: TextRole; prepared: PreparedText }[] = [];
        const text = (old: Known<TextMark>, field: Known<string>, role: TextRole): Known<TextMark> => {
          const prepared = role === 'prompt' ? preparedPrompt : preparedResponse;
          if (!isKnown(prepared.mark)) return old;
          if (!isKnown(old)) { filled = true; counts = addCounts(counts, prepared.counts); fresh.push({ role, prepared }); return prepared.mark; }
          const kept = textsOf(stored.seq).find(record => record.role === role);
          const same = prepared.record === undefined ? old.value.bytes === 0 : kept !== undefined && kept.text === prepared.record.text && kept.cut === prepared.record.cut;
          if (same) return old;
          if (!replace) { differs = true; return old; }
          filled = true;
          if (kept !== undefined) removedTexts.add(kept);
          counts = addCounts(counts, prepared.counts);
          fresh.push({ role, prepared });
          return prepared.mark;
        };
        const prompt = text(stored.prompt, call.prompt, 'prompt'), response = text(stored.response, call.response, 'reply');
        // A copy that is not a replacement is vetoed whole by a field that differs. A copy that is a tie with a running call is not: it fills the gaps, and the field that differs is reported as a conflict.
        if (differs && !(tie && provisional && filled)) return 'conflicting';
        if (!filled) return 'same';
        const at = isKnown(endedAt) ? clampTime(endedAt.value) : isKnown(startedAt) ? clampTime(startedAt.value) : stored.at;
        const next: CallEvent = { ...stored, at, model, tokens, startedAt, endedAt, firstOutputAt, outcome, prompt, response, reasoningChars, redactions: counts };
        eventBytes += lineBytes(eventLine(next)) - lineBytes(eventLine(stored));
        replacements.set(stored.seq, Object.freeze(next));
        for (const item of fresh) emitText(item.prepared, stored.seq, at, item.role);
        for (const old of removedTexts) if (old.event === stored.seq) { textBytes -= lineBytes(textLine(old)); }
        return differs ? 'updated and conflicting' : 'updated';
      };

      const where: { part: 'calls' | 'tools'; index: number } = { part: 'calls', index: 0 };
      const touched = new Set<string>();
      // What the window left out, as the loops below read it.
      let keepCall: boolean[] = [], keepTool: boolean[] = [], trimmedCalls = 0, trimmedTools = 0;
      try {
      // The room that the trace has left. A call or a tool call that is new takes room, and the newest of the new ones that fit are kept: a trace that merely grew is not refused for its size. A copy of a call that is stored is an
      // update, and its room is taken first. The slack is kept free for the updates of later records and for the reactions of the person. The facts, the text, the store, and the events each have a room.
      const slack = Math.min(SLACK, Math.floor(caps.traceBytes / 16)), textSlack = Math.min(4 * SLACK, Math.floor(caps.textBytes / 16));
      const callWrites = input.calls.map(item => hash(`call:${item.key}`));
      const toolWrites: string[] = [];
      const ordinalOf = new Map<string, number>();
      for (const item of input.tools) {
        const ordinal = (ordinalOf.get(item.call ?? '') ?? 0) + 1;
        ordinalOf.set(item.call ?? '', ordinal);
        toolWrites.push(hash(`tool:${item.call === null ? '' : `c:${item.call}`}:${ordinal}`));
      }
      const textOf = (record: { readonly role: TextRole; readonly text: string; readonly cut: boolean; readonly redactions: number } | undefined): number =>
        (record === undefined ? 0 : lineBytes(textLine({ seq: MAX_EVENTS_PER_TRACE, at: MAX_TIME_MS, event: MAX_EVENTS_PER_TRACE, ...record })));
      const textCost = (item: PreparedText, role: TextRole): number => (item.record === undefined ? 0 : textOf({ role, ...item.record }));
      const asField = (text: string | null): Known<string> => (text === null ? gap('not_in_feed') : known(text));
      let factsLeft = caps.traceBytes - (existing === undefined ? HEADER_ROOM : factBytesOf(existing)) - slack;
      let textLeft = caps.textBytes - draft.textBytes - textSlack;
      let storeLeft = caps.storeBytes - totalBytes;
      const inCalls = new Set<string>();
      const callWindow: WindowCall[] = input.calls.map((item, index) => {
        const write = callWrites[index] as string;
        if (buriedWrite(write) || inCalls.has(write)) return { key: item.key, fresh: false, cost: () => ({ facts: 0, text: 0 }) };
        inCalls.add(write);
        const at = draft.writes.get(write);
        if (at !== undefined) {
          // A copy of a stored call asks for what it would add to the stored lines, and a copy that is the same asks for nothing.
          const stored = draft.events[at - 1];
          if (stored?.kind === 'call') {
            where.part = 'calls'; where.index = index;
            const promptNow = prep(`c${index}p`, item.prompt), responseNow = prep(`c${index}r`, item.response);
            const facts = Math.max(0, storedCallLineBytes({ ...item, prompt: promptNow.mark, response: responseNow.mark }) - storedCallLineBytes(stored));
            const was = textsOf(stored.seq).reduce((sum, record) => sum + textOf(record), 0);
            const text = Math.max(0, textCost(promptNow, 'prompt') + textCost(responseNow, 'reply') - was);
            factsLeft -= facts; textLeft -= text; storeLeft -= facts + text;
          }
          return { key: item.key, fresh: false, cost: () => ({ facts: 0, text: 0 }) };
        }
        return { key: item.key, fresh: true, cost: () => { where.part = 'calls'; where.index = index; return { facts: callLineBytes(item), text: textCost(prep(`c${index}p`, item.prompt), 'prompt') + textCost(prep(`c${index}r`, item.response), 'reply') }; } };
      });
      const toolWindow: WindowTool[] = input.tools.map((item, index) => {
        const write = toolWrites[index] as string;
        const callWrite = item.call === null ? undefined : hash(`call:${item.call}`);
        const buried = buriedWrite(write) || (callWrite !== undefined && buriedWrite(callWrite));
        const owned = callWrite === undefined || draft.writes.has(callWrite) || inCalls.has(callWrite);
        if (buried || draft.writes.has(write) || !owned) return { call: item.call, fresh: false, cost: () => ({ facts: 0, text: 0 }) };
        return {
          call: item.call, fresh: true,
          cost: () => {
            where.part = 'tools'; where.index = index;
            const full = settings.toolDetail === 'full';
            return { facts: toolLineBytes(item, settings.toolDetail), text: full ? textCost(prep(`t${index}i`, asField(item.input)), 'tool_input') + textCost(prep(`t${index}o`, asField(item.output)), 'tool_output') : 0 };
          },
        };
      });
      const reclaimable = (): number => expirable(id).reduce((sum, trace) => sum + bytesOf(trace), 0);
      const window = fitWindow(callWindow, toolWindow, { facts: factsLeft, text: textLeft, store: storeLeft, events: caps.traceEvents - draft.events.length, more: reclaimable });
      keepCall = window.calls;
      keepTool = window.tools;
      trimmedCalls = callWindow.reduce((sum, item, index) => sum + (item.fresh && keepCall[index] !== true ? 1 : 0), 0);
      trimmedTools = toolWindow.reduce((sum, item, index) => sum + (item.fresh && keepTool[index] !== true ? 1 : 0), 0);
      // The text of an item that was left out is not kept.
      for (const key of [...made_.keys()]) {
        const index = Number(key.slice(1, -1));
        if (key.startsWith('c') ? callWindow[index]?.fresh === true && keepCall[index] !== true : toolWindow[index]?.fresh === true && keepTool[index] !== true) made_.delete(key);
      }
      for (const [index, call] of input.calls.entries()) {
        where.index = index;
        const write = callWrites[index] as string;
        if (buriedWrite(write)) { skippedDeleted += 1; continue; }
        if (touched.has(write)) { conflicting += 1; continue; }
        touched.add(write);
        const found = draft.writes.get(write);
        if (found === undefined && keepCall[index] !== true) continue;
        if (found !== undefined) {
          const stored = draft.events[found - 1];
          if (stored?.kind !== 'call') { conflicting += 1; continue; }
          callsInRecord += 1;
          const verdict = again(stored, call, index);
          if (verdict === 'same') duplicates += 1; else if (verdict === 'updated') updated += 1; else if (verdict === 'updated and conflicting') { updated += 1; conflicting += 1; } else conflicting += 1;
          continue;
        }
        const at = clampTime(isKnown(call.endedAt) ? call.endedAt.value : isKnown(call.startedAt) ? call.startedAt.value : at0);
        const number = seq;
        seq += 1;
        const prompt = textMark(call.prompt, number, at, 'prompt', `c${index}p`), response = textMark(call.response, number, at, 'reply', `c${index}r`);
        const model: Known<string> = isKnown(call.model) ? modelName(call.model.value) : call.model;
        writes.set(write, number);
        push({
          kind: 'call', seq: number, write, at, model, tokens: call.tokens, startedAt: call.startedAt, endedAt: call.endedAt, firstOutputAt: call.firstOutputAt, outcome: call.outcome,
          prompt: prompt.mark, response: response.mark, reasoningChars: call.reasoningChars, redactions: addCounts(prompt.counts, response.counts),
        } satisfies CallEvent);
      }
      const ordinals = new Map<string, number>();
      where.part = 'tools';
      for (const [index, tool] of input.tools.entries()) {
        where.index = index;
        const ordinal = (ordinals.get(tool.call ?? '') ?? 0) + 1;
        ordinals.set(tool.call ?? '', ordinal);
        const write = toolWrites[index] as string;
        const callWrite = tool.call === null ? undefined : hash(`call:${tool.call}`);
        // A tool call of a call that was deleted is skipped with it, also when the tool call itself is new.
        if (buriedWrite(write) || (callWrite !== undefined && buriedWrite(callWrite))) { skippedDeleted += 1; skippedDeletedTools += 1; continue; }
        if (seen(write) !== undefined) { duplicates += 1; toolsInRecord += 1; continue; }
        if (keepTool[index] !== true) continue;
        const owner = callWrite === undefined ? undefined : seen(callWrite);
        // A tool call that names a call that is nowhere is not written as a tool call of no call.
        if (callWrite !== undefined && owner === undefined) { orphanTools += 1; continue; }
        // The sequence number of an event is its place in the file, counted from 1, so the owner is found by its place.
        const callEvent = owner === undefined ? undefined : owner <= draft.events.length ? draft.events[owner - 1] : events[owner - 1 - draft.events.length];
        const at = clampTime(tool.at ?? (callEvent?.at ?? at0));
        const number = seq;
        seq += 1;
        let counts = NO_REDACTIONS;
        let name: string | null = null;
        if (settings.toolDetail !== 'categories' && tool.name !== null) {
          const named = toolName(tool.name);
          const cleaned = named === null ? undefined : redactor(named, { homes });
          if (cleaned !== undefined && cleaned.total === 0) name = named;
          else if (cleaned !== undefined) counts = addCounts(counts, cleaned.counts);
        }
        let inputMark: Known<TextMark> | null = null, outputMark: Known<TextMark> | null = null;
        if (settings.toolDetail === 'full') {
          const asInput = tool.input === null ? gap('not_in_feed') : known(tool.input), asOutput = tool.output === null ? gap('not_in_feed') : known(tool.output);
          const a = textMark(asInput, number, at, 'tool_input', `t${index}i`), b = textMark(asOutput, number, at, 'tool_output', `t${index}o`);
          inputMark = a.mark;
          outputMark = b.mark;
          counts = addCounts(counts, addCounts(a.counts, b.counts));
        }
        writes.set(write, number);
        push({ kind: 'tool', seq: number, write, at, call: owner ?? null, category: tool.category, name, input: inputMark, output: outputMark, redactions: counts } satisfies ToolEvent);
      }
      } catch (cause) {
        // Nothing was written, since the store changes only below. A failure of the pass of redaction is an invalid record; any other fault is the store's own.
        if (cause instanceof RedactionFailure) return { ok: false, code: 'GAUGE_TRACE_INVALID', reason: where.part, index: where.index };
        return { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: where.part, index: where.index };
      }
      // What an importer dropped: the latest value of each feed, where the feed of a record is the engine log when the record holds it, and else its feeds in sorted order, added over the feeds. A complete read after a half-written one
      // therefore shows none. For the engine log, what is dropped is the real gap of the trace: the calls and tool calls of the log that are not stored, never counting those that are.
      const feeds = [...new Set([...draft.feeds, ...input.feeds])];
      const feedName = feedKey(input.feeds);
      let storedCalls = events.filter(event => event.kind === 'call').length, storedTools = events.filter(event => event.kind === 'tool').length;
      for (const event of draft.events) { if (event.kind === 'call') storedCalls += 1; else if (event.kind === 'tool') storedTools += 1; }
      // The calls that the importer cut are a gap only where they are not stored: a stored call that this record does not hold is one that the importer cut, and the stored calls make up for the cut.
      const newCalls = events.filter(event => event.kind === 'call').length, newTools = events.length - newCalls - events.filter(event => event.kind === 'reaction').length;
      const gapCalls = feedName === 'engine-log' ? trimmedCalls + Math.max(0, input.truncatedCalls - Math.max(0, storedCalls - callsInRecord - newCalls)) : input.truncatedCalls + trimmedCalls;
      const gapTools = feedName === 'engine-log' ? trimmedTools + Math.max(0, input.truncatedTools - Math.max(0, storedTools - toolsInRecord - newTools)) : input.truncatedTools + trimmedTools;
      const droppedBy = new Map(draft.droppedBy).set(feedName, { skippedLines: input.skippedLines, truncatedCalls: gapCalls, truncatedTools: gapTools });
      const dropped = { skippedLines: 0, truncatedCalls: 0, truncatedTools: 0 };
      for (const each of droppedBy.values()) { dropped.skippedLines += each.skippedLines; dropped.truncatedCalls += each.truncatedCalls; dropped.truncatedTools += each.truncatedTools; }
      const headerChanged = feeds.length !== draft.feeds.length || dropped.skippedLines !== draft.skippedLines || dropped.truncatedCalls !== draft.truncatedCalls || dropped.truncatedTools !== draft.truncatedTools;
      const counts = { updated, conflicting, skippedDeleted, orphanTools, truncatedCalls: trimmedCalls, truncatedTools: trimmedTools, skippedLines: input.skippedLines, off: false };
      // Nothing was written and there is no trace: no trace is made, and none is named.
      if (events.length === 0 && replacements.size === 0 && existing === undefined) return { ok: true, value: { trace: null, written: 0, duplicates, ...counts, tombstoneLost: tombstones.wasLost(input.engine, id) } };
      if (events.length === 0 && replacements.size === 0 && existing !== undefined && !headerChanged) return { ok: true, value: { trace: id, written: 0, duplicates, ...counts, tombstoneLost: tombstones.wasLost(input.engine, id) } };

      const projected: TraceState = { ...draft, feeds, ...dropped, eventBytes: draft.eventBytes + eventBytes, textBytes: draft.textBytes + textBytes };
      const room = overCap(projected, draft.events.length + events.length, factBytesOf(projected), projected.textBytes, existing);
      if (room.over !== undefined) return full(room.over);

      // The write is whole: nothing above changed the store. What can throw is built first, with no change to the trace, and then the trace is changed by plain assignments.
      const nextEvents = draft.events.slice();
      for (const [number, event] of replacements) nextEvents[number - 1] = event;
      for (const event of events) nextEvents.push(event);
      const nextTexts = removedTexts.size > 0 ? draft.texts.filter(record => !removedTexts.has(record)) : draft.texts.slice();
      for (const record of texts) nextTexts.push(record);
      const nextWrites = new Map(draft.writes);
      for (const [write, number] of writes) nextWrites.set(write, number);
      seams.beforeCommit?.();
      // A store that is full runs retention now, and only now.
      if (room.reclaim) expire(id);
      const before = existing === undefined ? 0 : bytesOf(draft);
      draft.feeds = feeds;
      draft.droppedBy = droppedBy;
      Object.assign(draft, dropped);
      if (events.length > 0 || replacements.size > 0) draft.writtenAt = at0;
      draft.events = nextEvents;
      draft.texts = nextTexts;
      draft.writes = nextWrites;
      draft.nextSeq = seq;
      draft.nextTextSeq = textSeq;
      draft.eventBytes += eventBytes;
      draft.textBytes += textBytes;
      totalBytes += bytesOf(draft) - before;
      if (existing === undefined) join(draft);
      traces.set(id, draft);
      return { ok: true, value: { trace: id, written: events.length, duplicates, ...counts, tombstoneLost: events.length > 0 || replacements.size > 0 ? tombstones.takeLost(input.engine, id) : tombstones.wasLost(input.engine, id) } };
  }

  const feed = {
    record(raw: RecordInput): RecordAnswer {
      try { return recordNow(raw); } catch { return { ok: false, code: 'GAUGE_TRACE_INTERNAL', reason: 'write', index: 0 }; }
    },
  };

  const readsFor = (allow: (engine: string) => boolean): ReadApi => createReads(traces, allow);
  const everything = readsFor(() => true);

  const setting = <K extends keyof Settings>(key: K, value: Settings[K]): void => { (settings as Settings)[key] = value; };
  const flag = (value: unknown): value is boolean => typeof value === 'boolean';
  const refuseSet = (reason: 'retention' | 'detail' | 'setting'): SetRefusal => ({ ok: false, code: 'GAUGE_TRACE_INVALID', reason });

  function pointOf(request: unknown, keys: readonly string[]): Answer<{ trace: TraceState; call: number }> | { readonly ok: false; readonly code: 'GAUGE_TRACE_INVALID'; readonly reason: 'request' } {
    const fields = plainRecord(request);
    if (fields === undefined || !hasExactly(fields, keys)) return invalid('request');
    const id = fields.get('trace'), call = fields.get('call');
    if (!isTraceId(id)) return invalid('trace');
    if (keys.includes('emoji') && !isEmoji(fields.get('emoji'))) return invalid('emoji');
    if (!positive(call)) return invalid('call');
    const trace = traces.get(id);
    if (trace === undefined) return unknown();
    if (trace.events[call - 1]?.kind !== 'call') return invalid('call');
    return answer({ trace, call });
  }

  function change(request: unknown, keys: readonly string[], emoji: (fields: Map<string, unknown>) => string | null): Answer<Reacted> | StoreFull {
    const point = pointOf(request, keys);
    if (!point.ok) return point;
    const { trace, call } = point.value;
    const wanted = emoji(plainRecord(request) ?? new Map());
    const latest = reactionsOf(trace).get(call);
    if ((latest?.emoji ?? null) === wanted) {
      // The same emoji after an unpin pins the trace again, and writes no event.
      if (wanted !== null && !trace.pinned) {
        if (keystones().length >= caps.keystones) return full('keystones');
        const room = overCap({ ...trace, pinned: true }, trace.events.length, factBytesOf(trace), trace.textBytes, trace);
        if (room.over !== undefined) return full(room.over);
        trace.pinned = true;
      }
      return answer({ trace: trace.id, call, emoji: wanted, seq: latest?.seq ?? null, changed: false });
    }
    const seq = trace.nextSeq;
    const event: ReactionEvent = { kind: 'reaction', seq, write: hash(`reaction:${trace.id}:${seq}`), at: now(), call, emoji: wanted };
    const added = lineBytes(eventLine(event));
    const projected = { ...trace, eventBytes: trace.eventBytes + added, pinned: trace.pinned || wanted !== null };
    if (!trace.pinned && wanted !== null) {
      if (keystones().length >= caps.keystones) return full('keystones');
    }
    const checked = overCap(projected, trace.events.length + 1, factBytesOf(projected), trace.textBytes, trace);
    if (checked.over !== undefined) return full(checked.over);
    if (checked.reclaim) expire(trace.id);
    totalBytes += added;
    trace.events.push(Object.freeze(event));
    trace.writes.set(event.write, seq);
    trace.nextSeq = seq + 1;
    trace.eventBytes += added;
    trace.writtenAt = event.at;
    if (wanted !== null) trace.pinned = true;
    return answer({ trace: trace.id, call, emoji: wanted, seq, changed: true });
  }

  const person: Person = {
    ...everything,
    settings: () => Object.freeze({ ...settings }),
    status: () => {
      const all = [...traces.values()];
      return answer(Object.freeze({
        ...settings, traces: all.length, runs: runs.size, keystones: keystones().length,
        redactions: all.reduce((sum, trace) => sum + trace.events.reduce((inner, event) => inner + (event.kind === 'reaction' ? 0 : event.redactions.homePath + event.redactions.email + event.redactions.phone + event.redactions.token), 0), 0),
        textDeletedTraces: all.filter(trace => trace.textDeleted).length,
        bytes: all.reduce((sum, trace) => sum + factBytesOf(trace), 0), textBytes: all.reduce((sum, trace) => sum + trace.textBytes, 0),
      }));
    },
    setEnabled: value => { if (!flag(value)) return refuseSet('setting'); setting('enabled', value); return { ok: true, value: { enabled: value } }; },
    setRetention: value => { const checked = checkRetention(value); if (!checked.ok) return refuseSet('retention'); setting('retentionDays', checked.value); return { ok: true, value: { retentionDays: checked.value } }; },
    setToolDetail: value => { if (!isToolDetail(value)) return refuseSet('detail'); setting('toolDetail', value); return { ok: true, value: { toolDetail: value } }; },
    setCaptureText: value => { if (!flag(value)) return refuseSet('setting'); setting('captureText', value); return { ok: true, value: { captureText: value } }; },
    react: request => change(request, ['trace', 'call', 'emoji'], fields => normalizeEmoji(fields.get('emoji') as string)),
    removeReaction: request => change(request, ['trace', 'call'], () => null),
    unpin: id => {
      if (!isTraceId(id)) return invalid('trace');
      const trace = traces.get(id);
      if (trace === undefined) return unknown();
      // A trace that was pinned for a long time gets a fresh retention from the day of the unpin. A trace that was not pinned keeps its age.
      if (trace.pinned) trace.writtenAt = now();
      trace.pinned = false;
      return answer({ trace: id, pinned: false as const });
    },
    deleteTrace: id => {
      if (!isTraceId(id)) return invalid('trace');
      const gone = traces.get(id);
      if (gone === undefined) return unknown();
      const buried = bury(gone);
      remove(id);
      return answer({ removed: 1 as const, tombstonesDropped: buried.dropped, tombstonesDroppedTraces: Object.freeze(buried.traces) });
    },
    deleteText: id => {
      let targets: TraceState[];
      if (id === undefined) targets = [...traces.values()];
      else {
        if (!isTraceId(id)) return invalid('trace');
        const trace = traces.get(id);
        if (trace === undefined) return unknown();
        targets = [trace];
      }
      let count = 0;
      for (const trace of targets) {
        if (trace.textDeleted) continue;
        trace.textDeleted = true;
        trace.texts.length = 0;
        totalBytes -= trace.textBytes;
        trace.textBytes = 0;
        count += 1;
      }
      return answer({ traces: count });
    },
    clear: () => {
      const removed = traces.size;
      let tombstonesDropped = 0;
      const names: string[] = [];
      for (const trace of traces.values()) {
        const buried = bury(trace);
        tombstonesDropped += buried.dropped;
        for (const name of buried.traces) if (names.length < 20 && !names.includes(name)) names.push(name);
      }
      traces.clear();
      totalBytes = 0;
      runs.clear();
      return answer({ removed, tombstonesDropped, tombstonesDroppedTraces: Object.freeze(names) });
    },
    rawLines: id => {
      if (!isTraceId(id)) return invalid('trace');
      const trace = traces.get(id);
      if (trace === undefined) return unknown();
      return answer({ facts: Object.freeze([headerLine(trace), ...trace.events.map(eventLine)]), text: Object.freeze(trace.texts.map(textLine)) });
    },
  };

  const gaugeSettings = () => ({ enabled: settings.enabled, retentionDays: settings.retentionDays });
  return Object.freeze({
    feed: Object.freeze(feed),
    person: Object.freeze(person),
    gauge: (access: GaugeAccess): GaugeTraces => createGaugeTraces(readsFor, gaugeSettings, access),
    expire: () => expire(),
  });
}

