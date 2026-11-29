import { gap, isKnown, known, type Known } from './known.js';
import { tokensPerSecond, totalsOf, type TokenCounts, type Totals } from './model-call.js';
import { NO_REDACTIONS, addCounts, type RedactionCounts } from './redact.js';
import type { CallEvent, ReactionEvent, StoredEvent, TextMark, ToolEvent, TraceState } from './trace-state.js';
import type { Feed, Outcome, Route, TextRole, ToolCategory } from './vocab.js';

/**
 * The views that a reader gets. Each is made new, from the state of one trace, each time a reader asks, and it is frozen. A figure that is a total or a rate is made here and is never stored. A facts view holds the size of a text and never
 * the text, so a reader that holds no text permission cannot get it from a view.
 */

export interface ReactionView {
  readonly emoji: string;
  readonly at: number;
}

export interface ToolView {
  readonly event: number;
  readonly call: number | null;
  readonly category: ToolCategory;
  readonly name: string | null;
  readonly input: Known<TextMark> | null;
  readonly output: Known<TextMark> | null;
  readonly at: number;
  readonly redactions: RedactionCounts;
}

export interface CallView {
  readonly call: number;
  readonly engine: string;
  readonly harness: string;
  readonly session: string;
  readonly run: string;
  readonly model: Known<string>;
  readonly tokens: TokenCounts;
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
  readonly firstOutputAt: number | null;
  readonly outcome: Known<Outcome>;
  /** Made at read time from the output tokens and the time between the start and the end. */
  readonly tokensPerSecond: Known<number>;
  readonly prompt: Known<TextMark>;
  readonly response: Known<TextMark>;
  readonly reasoningChars: number | null;
  readonly redactions: RedactionCounts;
  /** The latest reaction of the person to this call, or `null`. */
  readonly reaction: ReactionView | null;
  /** How many reaction events this call has: a change and a removal each add one. */
  readonly reactionEvents: number;
  readonly tools: readonly ToolView[];
}

export interface TraceSummary {
  readonly trace: string;
  readonly engine: string;
  readonly harness: string;
  readonly session: string;
  readonly run: string;
  readonly route: Route;
  readonly feeds: readonly Feed[];
  readonly firstEventAt: number;
  readonly lastEventAt: number;
  /** The time of the last write or reaction, by the clock of the store. Retention counts from this time. */
  readonly writtenAt: number;
  /** How many model calls the trace holds. */
  readonly callCount: number;
  readonly pinned: boolean;
  /** What the importers dropped, so a reader sees that the trace is not whole: the lines that could not be read, and the calls and tool calls that a record could not hold. */
  readonly skippedLines: number;
  readonly truncatedCalls: number;
  readonly truncatedTools: number;
  readonly reactedCalls: number;
  /** How many parts of the stored strings were redacted, in all. */
  readonly redactions: number;
}

export interface KeystoneSummary extends TraceSummary {
  /** The latest reaction of each reacted call, in the order of the calls. */
  readonly reactions: readonly { readonly call: number; readonly emoji: string; readonly at: number }[];
}

export interface ModelRow {
  readonly model: string | null;
  readonly totals: Totals;
}

export interface TraceDetail extends TraceSummary {
  readonly calls: readonly CallView[];
  /** Every tool call of the trace, also those that no model call owns. */
  readonly tools: readonly ToolView[];
  readonly totals: Totals;
  /** The totals of each model of the trace. */
  readonly models: readonly ModelRow[];
}

export interface RunRow {
  readonly engine: string;
  readonly model: string | null;
  readonly totals: Totals;
}

export interface RunView {
  readonly run: string;
  readonly traces: readonly TraceSummary[];
  /** One row for each engine and model. The tokens of two engines are never added into one figure. */
  readonly rows: readonly RunRow[];
  readonly redactions: number;
}

export interface TextView {
  readonly event: number;
  /** The model call that the text belongs to: the call itself for a prompt and a reply, the call of the tool for its input and output. */
  readonly call: number | null;
  readonly role: TextRole;
  readonly text: string;
  readonly cut: boolean;
  readonly redactions: number;
}

export interface TextAnswer {
  readonly trace: string;
  /** True when the person deleted the text of this trace. */
  readonly deleted: boolean;
  readonly texts: readonly TextView[];
}

const sumCounts = (counts: readonly RedactionCounts[]): RedactionCounts => counts.reduce(addCounts, NO_REDACTIONS);
const total = (counts: RedactionCounts): number => counts.homePath + counts.email + counts.phone + counts.token;
const isCall = (event: StoredEvent): event is CallEvent => event.kind === 'call';
const isTool = (event: StoredEvent): event is ToolEvent => event.kind === 'tool';
const isReaction = (event: StoredEvent): event is ReactionEvent => event.kind === 'reaction';

export interface LatestReaction {
  readonly emoji: string | null;
  readonly at: number;
  readonly seq: number;
  readonly events: number;
}

/** The latest reaction event of each call, and how many reaction events each call has. A removal is an event whose emoji is `null`. */
export function reactionsOf(trace: TraceState): Map<number, LatestReaction> {
  const latest = new Map<number, LatestReaction>();
  for (const event of trace.events) {
    if (!isReaction(event)) continue;
    latest.set(event.call, { emoji: event.emoji, at: event.at, seq: event.seq, events: (latest.get(event.call)?.events ?? 0) + 1 });
  }
  return latest;
}

/** How many parts of the stored strings of the trace were redacted. */
export const redactionsOf = (trace: TraceState): number => total(sumCounts(trace.events.flatMap(event => (event.kind === 'reaction' ? [] : [event.redactions]))));

export function summaryOf(trace: TraceState): TraceSummary {
  let first = Number.POSITIVE_INFINITY, last = Number.NEGATIVE_INFINITY;
  for (const event of trace.events) {
    if (event.at < first) first = event.at;
    if (event.at > last) last = event.at;
  }
  const reacted = [...reactionsOf(trace).values()].filter(item => item.emoji !== null).length;
  return Object.freeze({
    trace: trace.id, engine: trace.engine, harness: trace.harness, session: trace.session, run: trace.run, route: trace.route, feeds: Object.freeze([...trace.feeds]),
    firstEventAt: trace.events.length === 0 ? trace.createdAt : first, lastEventAt: trace.events.length === 0 ? trace.createdAt : last,
    writtenAt: trace.writtenAt, callCount: trace.events.filter(isCall).length, pinned: trace.pinned, skippedLines: trace.skippedLines, truncatedCalls: trace.truncatedCalls, truncatedTools: trace.truncatedTools, reactedCalls: reacted, redactions: redactionsOf(trace),
  });
}

export function keystoneOf(trace: TraceState): KeystoneSummary {
  const reactions = [...reactionsOf(trace).entries()]
    .flatMap(([call, item]) => (item.emoji === null ? [] : [Object.freeze({ call, emoji: item.emoji, at: item.at })]))
    .sort((left, right) => left.call - right.call);
  return Object.freeze({ ...summaryOf(trace), reactions: Object.freeze(reactions) });
}

const maskText = (trace: TraceState, mark: Known<TextMark>): Known<TextMark> => (trace.textDeleted && isKnown(mark) ? gap('text_deleted') : mark);

function toolView(trace: TraceState, event: ToolEvent): ToolView {
  return Object.freeze({
    event: event.seq, call: event.call, category: event.category, name: event.name,
    input: event.input === null ? null : maskText(trace, event.input), output: event.output === null ? null : maskText(trace, event.output), at: event.at, redactions: event.redactions,
  });
}

export function callViews(trace: TraceState): CallView[] {
  const reactions = reactionsOf(trace);
  const byCall = new Map<number, ToolView[]>();
  for (const event of trace.events) {
    if (!isTool(event) || event.call === null) continue;
    const view = toolView(trace, event);
    const list = byCall.get(event.call);
    if (list === undefined) byCall.set(event.call, [view]); else list.push(view);
  }
  return trace.events.filter(isCall).map(event => {
    const reaction = reactions.get(event.seq);
    return Object.freeze({
      call: event.seq, engine: trace.engine, harness: trace.harness, session: trace.session, run: trace.run,
      model: event.model, tokens: event.tokens, startedAt: event.startedAt, endedAt: event.endedAt, firstOutputAt: event.firstOutputAt, outcome: event.outcome,
      tokensPerSecond: tokensPerSecond(event), prompt: maskText(trace, event.prompt), response: maskText(trace, event.response), reasoningChars: event.reasoningChars,
      redactions: event.redactions,
      reaction: reaction === undefined || reaction.emoji === null ? null : Object.freeze({ emoji: reaction.emoji, at: reaction.at }),
      reactionEvents: reaction?.events ?? 0,
      tools: Object.freeze(byCall.get(event.seq) ?? []),
    });
  });
}

const compareNames = (left: string | null, right: string | null): number => (left === right ? 0 : left === null ? 1 : right === null ? -1 : left < right ? -1 : 1);
const modelOf = (call: CallView): string | null => (isKnown(call.model) ? call.model.value : null);

/** The totals of calls, one row for each model: the models in order of their name, and the calls with no known model last. */
export function modelRows(calls: readonly CallView[]): ModelRow[] {
  const groups = new Map<string | null, CallView[]>();
  for (const call of calls) {
    const name = modelOf(call);
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [call]); else group.push(call);
  }
  return [...groups.entries()].sort(([left], [right]) => compareNames(left, right)).map(([model, items]) => Object.freeze({ model, totals: totalsOf(items) }));
}

export function detailOf(trace: TraceState): TraceDetail {
  const calls = callViews(trace);
  return Object.freeze({
    ...summaryOf(trace), calls: Object.freeze(calls), tools: Object.freeze(trace.events.filter(isTool).map(tool => toolView(trace, tool))),
    totals: totalsOf(calls), models: Object.freeze(modelRows(calls)),
  });
}

/** Newest first by the last event, then by id. */
export const sortSummaries = <T extends TraceSummary>(items: readonly T[]): T[] =>
  [...items].sort((left, right) => (left.lastEventAt === right.lastEventAt ? (left.trace < right.trace ? -1 : left.trace > right.trace ? 1 : 0) : right.lastEventAt - left.lastEventAt));

export function runView(run: string, traces: readonly TraceState[]): RunView {
  const rows = new Map<string, { engine: string; model: string | null; calls: CallView[] }>();
  for (const trace of traces) {
    for (const call of callViews(trace)) {
      const key = JSON.stringify([trace.engine, modelOf(call)]);
      const row = rows.get(key) ?? { engine: trace.engine, model: modelOf(call), calls: [] };
      row.calls.push(call);
      rows.set(key, row);
    }
  }
  const ordered = [...rows.values()].sort((left, right) => (left.engine === right.engine ? compareNames(left.model, right.model) : left.engine < right.engine ? -1 : 1));
  return Object.freeze({
    run, traces: Object.freeze(sortSummaries(traces.map(summaryOf))),
    rows: Object.freeze(ordered.map(row => Object.freeze({ engine: row.engine, model: row.model, totals: totalsOf(row.calls) }))),
    redactions: traces.reduce((sum, trace) => sum + redactionsOf(trace), 0),
  });
}

export function textOf(trace: TraceState, query: { readonly call?: number | undefined; readonly role?: TextRole | undefined }): TextAnswer {
  const callOf = new Map<number, number | null>();
  for (const event of trace.events) {
    if (event.kind === 'call') callOf.set(event.seq, event.seq);
    else if (event.kind === 'tool') callOf.set(event.seq, event.call);
  }
  const texts = trace.textDeleted ? [] : trace.texts
    .map(record => ({ call: callOf.get(record.event) ?? null, record }))
    .filter(item => (query.call === undefined || item.call === query.call) && (query.role === undefined || item.record.role === query.role))
    .map(item => Object.freeze({ event: item.record.event, call: item.call, role: item.record.role, text: item.record.text, cut: item.record.cut, redactions: item.record.redactions }));
  return Object.freeze({ trace: trace.id, deleted: trace.textDeleted, texts: Object.freeze(texts) });
}
