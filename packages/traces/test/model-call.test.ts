// The figures of a model call that are computed at read time: the rate, the duration, and the totals. A figure that a source did not give stays a gap, and no total or rate turns a gap into a number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { durationMs, sumKnown, tokensPerSecond, totalsOf, type TimedCall } from '../src/model-call.js';
import { gap, known } from '../src/known.js';

const call = (output: ReturnType<typeof known<number>> | ReturnType<typeof gap>, startedAt: ReturnType<typeof known<number>> | ReturnType<typeof gap>, endedAt: ReturnType<typeof known<number>> | ReturnType<typeof gap>, rest: Partial<TimedCall['tokens']> = {}): TimedCall => ({
  tokens: { input: known(10), output, cacheRead: gap('not_in_feed'), cacheWrite: gap('not_in_feed'), reasoning: gap('not_reported'), ...rest },
  startedAt,
  endedAt,
});

test('tokens per second is the output tokens over the seconds between the start and the end', () => {
  assert.deepEqual(tokensPerSecond(call(known(40), known(1000), known(3000))), known(20));
  assert.deepEqual(tokensPerSecond(call(known(33), known(1_000), known(1_500))), known(66));
  assert.deepEqual(tokensPerSecond(call(known(0), known(1000), known(3000))), known(0));
});

test('a rate with a figure missing is a gap with the reason of the missing figure, in the order output, start, end', () => {
  assert.deepEqual(tokensPerSecond(call(gap('not_reported'), known(1000), known(3000))), gap('not_reported'));
  assert.deepEqual(tokensPerSecond(call(known(40), gap('not_in_feed'), known(3000))), gap('not_in_feed'));
  assert.deepEqual(tokensPerSecond(call(known(40), known(1000), gap('not_finished'))), gap('not_finished'));
  assert.deepEqual(tokensPerSecond(call(gap('malformed'), gap('not_in_feed'), gap('not_finished'))), gap('malformed'));
});

test('a call that ends at or before its start has no rate, and no rate is ever negative, infinite, or not a number', () => {
  assert.deepEqual(tokensPerSecond(call(known(40), known(3000), known(3000))), gap('no_duration'));
  assert.deepEqual(tokensPerSecond(call(known(40), known(3000), known(1000))), gap('no_duration'));
  for (const bad of [Number.NaN, Infinity, -5]) assert.deepEqual(tokensPerSecond(call(known(bad), known(1000), known(3000))), gap('malformed'));
  assert.deepEqual(tokensPerSecond(call(known(40), known(Number.NaN), known(3000))), gap('malformed'));
});

test('the duration is the end minus the start, or a gap with the reason', () => {
  assert.deepEqual(durationMs(call(known(1), known(1000), known(3500))), known(2500));
  assert.deepEqual(durationMs(call(known(1), gap('not_in_feed'), known(3500))), gap('not_in_feed'));
  assert.deepEqual(durationMs(call(known(1), known(5), known(5))), gap('no_duration'));
});

test('a sum is known only when every figure is known', () => {
  assert.deepEqual(sumKnown([known(1), known(2), known(3)]), known(6));
  assert.deepEqual(sumKnown([]), known(0));
  assert.deepEqual(sumKnown([known(1), gap('not_reported')]), gap('not_reported'));
  assert.deepEqual(sumKnown([gap('not_in_feed'), gap('not_in_feed')]), gap('not_in_feed'));
  assert.deepEqual(sumKnown([gap('not_in_feed'), gap('not_reported')]), gap('partial'));
  assert.deepEqual(sumKnown([known(4), gap('not_in_feed'), gap('malformed')]), gap('partial'));
});

test('the totals of several calls add each count, and the rate comes from the summed output and the summed time', () => {
  const totals = totalsOf([
    call(known(40), known(0), known(2000), { input: known(100), cacheRead: known(7) }),
    call(known(60), known(5000), known(8000), { input: known(200), cacheRead: known(3) }),
  ]);
  assert.deepEqual(totals, {
    calls: 2,
    input: known(300), output: known(100), cacheRead: known(10), cacheWrite: gap('not_in_feed'), reasoning: gap('not_reported'),
    tokensPerSecond: known(20),
  });
  assert.equal(Object.isFrozen(totals), true);
});

test('a total with one gap is a gap, so a sum never hides a missing figure', () => {
  const totals = totalsOf([
    call(known(40), known(0), known(2000)),
    call(gap('malformed'), known(5000), known(8000)),
    call(known(10), known(9000), gap('not_finished')),
  ]);
  assert.deepEqual(totals.output, gap('malformed'));
  assert.deepEqual(totals.tokensPerSecond, gap('partial'));
  assert.equal(totals.calls, 3);
});

test('the totals of no call are zero calls and zero figures, and no rate', () => {
  const totals = totalsOf([]);
  assert.equal(totals.calls, 0);
  assert.deepEqual(totals.input, known(0));
  assert.deepEqual(totals.tokensPerSecond, gap('no_duration'));
});
