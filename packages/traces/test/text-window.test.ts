// The text file and the store have a room too. A record that brings more text than fits is written for its newest calls, and what is left out is counted: a session that grew is never refused for its size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { known } from '../src/known.js';
import { limitRecord } from '../src/feed-read.js';
import { MAX_TEXT_FILE_BYTES } from '../src/vocab.js';
import { call, input, made, START, tool } from './store-support.js';

const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

/** A text of `size` characters that holds no secret shape and differs from call to call. */
const words = (size: number, seed: number): string => `w${seed} `.repeat(Math.ceil(size / (String(seed).length + 2))).slice(0, size);

const start = (item: { readonly startedAt: { readonly known: boolean } }): number => { const at = item.startedAt as { known: true; value: number } | { known: false }; return at.known ? at.value : -1; };
const textBytes = (store: ReturnType<typeof made>['store']): number => value(store.person.status()).textBytes;

test('200 calls with prompts of 256 KiB, and then a log of 300: the text file takes the newest that fit and the record is not refused', () => {
  const { store } = made();
  const calls = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => call(`c${from + index}`, { startedAt: known(START + from + index), prompt: known(words(300_000, from + index)), response: known('r') }));
  const first = value(store.feed.record(input({ calls: calls(0, 200) })));
  assert.equal(first.written, 200);
  const second = store.feed.record(input({ calls: calls(0, 300) }));
  assert.ok(second.ok, JSON.stringify(second));
  assert.ok(second.ok && second.value.truncatedCalls > 0, 'some of the new calls did not fit');
  assert.ok(second.ok && second.value.written + second.value.truncatedCalls === 100);
  assert.ok(textBytes(store) <= MAX_TEXT_FILE_BYTES);
  const view = value(store.person.readTrace('t-session-1'));
  assert.equal(start(view.calls.at(-1) as never), START + 299, 'the newest call is there');
  assert.equal(view.truncatedCalls, 300 - view.calls.length, 'the header counts the calls that are not stored');
});

test('a log of 40 turns with a prompt of 100 KB that 50 calls of the turn repeat is windowed by its text, and counted', () => {
  const { store } = made();
  const prompts = Array.from({ length: 40 }, (_, turn) => words(100_000, turn));
  const calls = Array.from({ length: 2_000 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), prompt: known(prompts[Math.floor(index / 50)] as string), response: known('r') }));
  const kept = limitRecord(calls, []);
  const done = store.feed.record(input({ calls: [...kept.calls], truncatedCalls: kept.truncatedCalls }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.written > 100 && done.value.written < 2_000);
  assert.ok(textBytes(store) <= MAX_TEXT_FILE_BYTES);
  assert.equal(value(store.person.readTrace('t-session-1')).truncatedCalls, 2_000 - value(store.person.readTrace('t-session-1')).calls.length);
});

test('2,500 calls with 1,500 email addresses each are written, and the redaction of them is counted', () => {
  const { store } = made();
  const text = Array.from({ length: 1_500 }, (_, index) => `u${index}@example.invalid`).join(' ');
  const calls = Array.from({ length: 2_500 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), prompt: known(text), response: known('r') }));
  const started = Date.now();
  const done = store.feed.record(input({ calls }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(Date.now() - started < 60_000, `took ${Date.now() - started} ms`);
  const view = value(store.person.readTrace('t-session-1'));
  assert.ok(view.calls.length > 0);
  assert.equal(view.calls[0]?.redactions.email, 1_500);
  assert.ok(textBytes(store) <= MAX_TEXT_FILE_BYTES);
});

test('the byte cap of the store limits a record in the same way: the newest calls that fit are written, and the rest is counted', () => {
  const { store } = made({ caps: { storeBytes: 400_000 } });
  const calls = Array.from({ length: 200 }, (_, index) => call(`c${index}`, { startedAt: known(START + index), prompt: known(words(4_000, index)) }));
  const done = store.feed.record(input({ calls, tools: calls.slice(-10).map(item => tool({ call: item.key })) }));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.truncatedCalls > 0 && done.value.written > 10);
  const view = value(store.person.readTrace('t-session-1'));
  assert.equal(start(view.calls.at(-1) as never), START + 199);
  assert.ok(view.tools.length > 0, 'the tool calls of the newest calls are there');
  assert.ok(value(store.person.status()).bytes <= 400_000);
});

test('a full store frees room by retention before it leaves a call out', () => {
  const { store, time } = made({ caps: { storeBytes: 120_000 } });
  const big = (session: string, seed: number) => input({ session, calls: Array.from({ length: 20 }, (_, index) => call(`c${index}`, { prompt: known(words(4_000, seed + index)) })) });
  assert.ok(store.feed.record(big('old', 0)).ok);
  time.advance(31 * 86_400_000);
  const done = store.feed.record(big('new', 100));
  assert.ok(done.ok, JSON.stringify(done));
  assert.ok(done.ok && done.value.truncatedCalls === 0 && done.value.written === 20);
  assert.equal(store.person.readTrace('t-old').ok, false);
});

test('a text of a trace that grows is never refused for its size: a log that grows again and again, with a text in each call, is written each time', () => {
  const { store } = made({ caps: { textBytes: 3_000_000 } });
  for (const size of [100, 250, 400, 700]) {
    const done = store.feed.record(input({ calls: Array.from({ length: size }, (_, index) => call(`c${index}`, { startedAt: known(START + index), prompt: known(words(20_000, index)) })) }));
    assert.ok(done.ok, `${size}: ${JSON.stringify(done)}`);
  }
  assert.ok(textBytes(store) <= 3_000_000);
});
