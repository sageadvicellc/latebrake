import type { Known } from './known.js';
import type { TokenCounts } from './model-call.js';
import type { RedactionCounts } from './redact.js';
import type { Feed, Outcome, Route, TextRole, ToolCategory } from './vocab.js';

/**
 * What the store holds for one trace, and the lines that it would write. A trace is one session. It is a header, and then events in the order they were written: a model call, a tool call, or a reaction. The text of calls
 * is in a file of its own. The lines are JSON, one a line, with the keys in a fixed order, so that any tool can read them. A total, a rate, and a count that can be made from the lines are never in them.
 */

export interface TextMark {
  readonly bytes: number;
  readonly cut: boolean;
}

export interface CallEvent {
  readonly kind: 'call';
  readonly seq: number;
  readonly write: string;
  readonly at: number;
  readonly model: Known<string>;
  readonly tokens: TokenCounts;
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
  readonly firstOutputAt: number | null;
  readonly outcome: Known<Outcome>;
  readonly prompt: Known<TextMark>;
  readonly response: Known<TextMark>;
  readonly reasoningChars: number | null;
  readonly redactions: RedactionCounts;
}

export interface ToolEvent {
  readonly kind: 'tool';
  readonly seq: number;
  readonly write: string;
  readonly at: number;
  /** The sequence number of the model call that made it, or `null`. */
  readonly call: number | null;
  readonly category: ToolCategory;
  readonly name: string | null;
  /** At the detail `full`, the mark of the text, or the gap that says why there is none. At a lower detail, `null`: the text is not kept. */
  readonly input: Known<TextMark> | null;
  readonly output: Known<TextMark> | null;
  readonly redactions: RedactionCounts;
}

export interface ReactionEvent {
  readonly kind: 'reaction';
  readonly seq: number;
  readonly write: string;
  readonly at: number;
  readonly call: number;
  /** The emoji, or `null` when the person removed the reaction. */
  readonly emoji: string | null;
}

export type StoredEvent = CallEvent | ToolEvent | ReactionEvent;

export interface TextRecord {
  readonly seq: number;
  readonly at: number;
  readonly event: number;
  readonly role: TextRole;
  readonly text: string;
  readonly cut: boolean;
  readonly redactions: number;
}

export interface TraceState {
  readonly id: string;
  readonly engine: string;
  readonly harness: string;
  readonly session: string;
  readonly run: string;
  readonly route: Route;
  readonly createdAt: number;
  /** The time of the last write or reaction, by the clock of the store. Retention counts from it, and never from a time that an engine log gave. */
  writtenAt: number;
  feeds: Feed[];
  /** What the importers dropped: the latest value of each feed, added over the feeds. `droppedBy` holds the latest value of each feed. A hole between two reads is not shown. */
  droppedBy: Map<string, { readonly skippedLines: number; readonly truncatedCalls: number; readonly truncatedTools: number }>;
  skippedLines: number;
  truncatedCalls: number;
  truncatedTools: number;
  readonly events: StoredEvent[];
  texts: TextRecord[];
  /** The write id of each event that a feed wrote, and the sequence number of its event. */
  readonly writes: Map<string, number>;
  nextSeq: number;
  nextTextSeq: number;
  pinned: boolean;
  textDeleted: boolean;
  /** Bytes of the event lines of the fact file, with a line feed after each line. The header line is counted by `bytesOf`, since a feed that joins changes it. */
  eventBytes: number;
  textBytes: number;
}

export const FORMAT = 'bowerloom/trace/v1';

export const headerLine = (trace: Pick<TraceState, 'id' | 'engine' | 'harness' | 'session' | 'run' | 'route' | 'feeds' | 'createdAt' | 'skippedLines' | 'truncatedCalls' | 'truncatedTools'>): string =>
  JSON.stringify({
    format: FORMAT, id: trace.id, engine: trace.engine, harness: trace.harness, session: trace.session, run: trace.run, route: trace.route, feeds: trace.feeds,
    skippedLines: trace.skippedLines, truncatedCalls: trace.truncatedCalls, truncatedTools: trace.truncatedTools, createdAt: trace.createdAt,
  });

export function eventLine(event: StoredEvent): string {
  if (event.kind === 'call') {
    return JSON.stringify({
      v: 1, seq: event.seq, write: event.write, at: event.at, kind: event.kind, model: event.model, tokens: event.tokens, startedAt: event.startedAt, endedAt: event.endedAt,
      firstOutputAt: event.firstOutputAt, outcome: event.outcome, prompt: event.prompt, response: event.response, reasoningChars: event.reasoningChars, redactions: event.redactions,
    });
  }
  if (event.kind === 'tool') {
    return JSON.stringify({ v: 1, seq: event.seq, write: event.write, at: event.at, kind: event.kind, call: event.call, category: event.category, name: event.name, input: event.input, output: event.output, redactions: event.redactions });
  }
  return JSON.stringify({ v: 1, seq: event.seq, write: event.write, at: event.at, kind: event.kind, call: event.call, emoji: event.emoji });
}

export const textLine = (record: TextRecord): string =>
  JSON.stringify({ v: 1, seq: record.seq, at: record.at, event: record.event, role: record.role, text: record.text, cut: record.cut, redactions: record.redactions });

/** The bytes of a line in the file: its UTF-8 bytes and the line feed after it. */
export const lineBytes = (line: string): number => Buffer.byteLength(line, 'utf8') + 1;

/** The bytes that a trace takes in the store: its header, its event lines, and its text lines. */
export const factBytesOf = (trace: Pick<TraceState, 'id' | 'engine' | 'harness' | 'session' | 'run' | 'route' | 'feeds' | 'createdAt' | 'eventBytes' | 'skippedLines' | 'truncatedCalls' | 'truncatedTools'>): number => lineBytes(headerLine(trace)) + trace.eventBytes;
