// The tombstones of deleted traces: compact, bounded, newest kept, and honest about what they dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Tombstones } from '../src/tombstones.js';

const id = (n: number): string => n.toString(16).padStart(13, '0').padEnd(32, '0');
const ids = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => id(from + index));

test('a write id is found in its trace of its engine, and in no other', () => {
  const tombs = new Tombstones(100);
  assert.deepEqual(tombs.bury('claude-code', 't-a', ids(1, 4)), { dropped: 0, traces: [] });
  for (const n of [1, 2, 3]) assert.equal(tombs.has('claude-code', 't-a', id(n)), true);
  assert.equal(tombs.has('claude-code', 't-a', id(4)), false);
  assert.equal(tombs.has('codex', 't-a', id(1)), false);
  assert.equal(tombs.has('claude-code', 't-b', id(1)), false);
});

test('over the cap the oldest trace goes first, whole, and the answer names it', () => {
  const tombs = new Tombstones(5);
  tombs.bury('e', 't-a', ids(1, 3));
  tombs.bury('e', 't-b', ids(10, 12));
  assert.deepEqual(tombs.bury('e', 't-c', ids(20, 23)), { dropped: 2, traces: ['t-a'] });
  assert.equal(tombs.has('e', 't-a', id(1)), false);
  assert.equal(tombs.has('e', 't-b', id(10)), true);
  assert.equal(tombs.has('e', 't-c', id(22)), true);
  assert.equal(tombs.size, 5);
  assert.deepEqual(tombs.bury('e', 't-d', ids(30, 34)), { dropped: 5, traces: ['t-b', 't-c'] });
  assert.equal(tombs.size, 4);
  assert.equal(tombs.has('e', 't-d', id(33)), true);
});

test('one trace with more write ids than the cap keeps the newest, and is named as one that lost some', () => {
  const tombs = new Tombstones(3);
  assert.deepEqual(tombs.bury('e', 't-a', ids(1, 6)), { dropped: 2, traces: ['t-a'] });
  assert.deepEqual([1, 2, 3, 4, 5].map(n => tombs.has('e', 't-a', id(n))), [false, false, true, true, true]);
});

test('a trace that is buried again with the ids of the old burial too keeps the newest of all, not the lowest ids', () => {
  const tombs = new Tombstones(4);
  // The first burial holds ids that sort high, and the second holds ids that sort low.
  tombs.bury('e', 't-a', [id(900), id(901)]);
  assert.deepEqual(tombs.bury('e', 't-a', [id(1), id(2), id(3)]), { dropped: 1, traces: ['t-a'] });
  assert.deepEqual([1, 2, 3, 900, 901].map(n => tombs.has('e', 't-a', id(n))), [true, true, true, false, true]);
  const other = new Tombstones(4);
  other.bury('e', 't-a', [id(900), id(901), id(902)]);
  other.bury('e', 't-a', [id(1), id(2)]);
  assert.deepEqual([900, 901, 902, 1, 2].map(n => other.has('e', 't-a', id(n))), [false, true, true, true, true]);
});

test('the names of the traces that lost ids are at most 20, and a trace that lost ids is told once', () => {
  const tombs = new Tombstones(25);
  for (let n = 0; n < 40; n += 1) tombs.bury('e', `t-${n}`, ids(n * 10, n * 10 + 1));
  const answer = tombs.bury('e', 't-big', ids(1000, 1025));
  // 15 of them went one by one as the store filled, and the 25 that were left go for the big one.
  assert.equal(answer.dropped, 25);
  assert.equal(answer.traces.length, 20);
  assert.deepEqual(answer.traces.slice(0, 2), ['t-15', 't-16']);
  assert.equal(tombs.takeLost('e', 't-0'), true);
  assert.equal(tombs.takeLost('e', 't-0'), false);
  assert.equal(tombs.takeLost('e', 't-39'), true);
  assert.equal(tombs.takeLost('e', 't-big'), false);
  assert.equal(tombs.takeLost('other', 't-1'), false);
});

test('a trace that is buried whole again is not told as one that lost ids', () => {
  const tombs = new Tombstones(2);
  tombs.bury('e', 't-a', ids(1, 3));
  tombs.bury('e', 't-b', ids(5, 7));
  assert.equal(tombs.takeLost('e', 't-a'), true);
  tombs.bury('e', 't-a', ids(1, 3));
  assert.equal(tombs.takeLost('e', 't-a'), false);
});
