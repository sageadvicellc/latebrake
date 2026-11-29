import { gap, isKnown, known, type Known } from './known.js';
import type { GapReason } from './vocab.js';

/**
 * The figures of a model call, and what is computed from them at read time. A total and a rate are never stored: they are made from the counts and the times each time a reader asks, so no stored figure
 * can fall out of step with the calls it sums. A figure that a source did not give is a gap with a reason, and no sum, total, or rate turns a gap into a number.
 */

/**
 * The token counts of one model call. `cacheRead` and `cacheWrite` are the cache counts, where an engine reports them. `reasoning` is the reasoning tokens where an engine reports them apart: OpenCode counts them inside `output`
 * and reports 0 for them, so its `reasoning` is the gap `lumped_in_output`, and its `output` includes the reasoning.
 */
export interface TokenCounts {
  readonly input: Known<number>;
  readonly output: Known<number>;
  readonly cacheRead: Known<number>;
  readonly cacheWrite: Known<number>;
  readonly reasoning: Known<number>;
}

/** What a rate or a total needs of a call: its token counts and its start and end, in milliseconds since the epoch. */
export interface TimedCall {
  readonly tokens: TokenCounts;
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
}

const usable = (value: number): boolean => Number.isFinite(value) && value >= 0;

/** The time between the start and the end of a call, in milliseconds. A gap says why it is missing, and `no_duration` says the end is not after the start. */
export function durationMs(call: Pick<TimedCall, 'startedAt' | 'endedAt'>): Known<number> {
  if (!isKnown(call.startedAt)) return call.startedAt;
  if (!isKnown(call.endedAt)) return call.endedAt;
  if (!usable(call.startedAt.value) || !usable(call.endedAt.value)) return gap('malformed');
  const span = call.endedAt.value - call.startedAt.value;
  return span > 0 ? known(span) : gap('no_duration');
}

/** The output tokens over the seconds between the start and the end. Computed here, at read time, and stored nowhere. A figure that is missing gives a gap with its reason, in the order output, start, end. */
export function tokensPerSecond(call: TimedCall): Known<number> {
  const output = call.tokens.output;
  if (!isKnown(output)) return output;
  if (!usable(output.value)) return gap('malformed');
  const span = durationMs(call);
  if (!isKnown(span)) return span;
  return known(output.value / (span.value / 1000));
}

/** The one reason for a list of gaps: the reason they share, or `partial` when they differ. */
function reasonOf(reasons: readonly GapReason[]): GapReason {
  const first = reasons[0];
  return first !== undefined && reasons.every(reason => reason === first) ? first : 'partial';
}

/** The sum of figures. It is known only when every figure is known. The sum of no figure is 0. A gap has the reason that every gap shares, or `partial`. */
export function sumKnown(figures: readonly Known<number>[]): Known<number> {
  let total = 0;
  const reasons: GapReason[] = [];
  for (const figure of figures) {
    if (isKnown(figure)) {
      if (!usable(figure.value)) reasons.push('malformed');
      else total += figure.value;
    } else reasons.push(figure.gap);
  }
  return reasons.length === 0 ? known(total) : gap(reasonOf(reasons));
}

/** The totals of a list of calls. `tokensPerSecond` is the summed output over the summed time, which holds for calls that run one after the other. */
export interface Totals {
  readonly calls: number;
  readonly input: Known<number>;
  readonly output: Known<number>;
  readonly cacheRead: Known<number>;
  readonly cacheWrite: Known<number>;
  readonly reasoning: Known<number>;
  readonly tokensPerSecond: Known<number>;
}

/** Totals over calls, made at read time. Every count is a sum that is known only when every call has it. */
export function totalsOf(calls: readonly TimedCall[]): Totals {
  const output = sumKnown(calls.map(call => call.tokens.output));
  const time = sumKnown(calls.map(call => durationMs(call)));
  let rate: Known<number>;
  if (isKnown(output) && isKnown(time)) rate = time.value > 0 ? known(output.value / (time.value / 1000)) : gap('no_duration');
  else rate = gap(reasonOf([output, time].flatMap(figure => (isKnown(figure) ? [] : [figure.gap]))));
  return Object.freeze({
    calls: calls.length,
    input: sumKnown(calls.map(call => call.tokens.input)),
    output,
    cacheRead: sumKnown(calls.map(call => call.tokens.cacheRead)),
    cacheWrite: sumKnown(calls.map(call => call.tokens.cacheWrite)),
    reasoning: sumKnown(calls.map(call => call.tokens.reasoning)),
    tokensPerSecond: rate,
  });
}
