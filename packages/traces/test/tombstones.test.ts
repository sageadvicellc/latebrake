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

test('a trace that is buried again drops the sorted copy that a lookup made of its old ids, so no lookup answers from an old copy', () => {
  const tombs = new Tombstones(3);
  tombs.bury('e', 't-a', ids(1, 4));
  assert.equal(tombs.has('e', 't-a', id(1)), true, 'the lookup makes a sorted copy');
  tombs.bury('e', 't-a', ids(4, 7));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => tombs.has('e', 't-a', id(n))), [false, false, false, true, true, true]);
});

test('lookups in more traces than the sorted copies that are kept are right, and an evicted trace that is buried again is looked up in its new ids', () => {
  const tombs = new Tombstones(1_000);
  for (let n = 0; n < 20; n += 1) tombs.bury('e', `t-${n}`, ids(n * 10, n * 10 + 3));
  for (let round = 0; round < 3; round += 1) for (let n = 0; n < 20; n += 1) {
    assert.equal(tombs.has('e', `t-${n}`, id(n * 10 + 2)), true, `t-${n}`);
    assert.equal(tombs.has('e', `t-${n}`, id(n * 10 + 3)), false, `t-${n}`);
  }
  const small = new Tombstones(4);
  small.bury('e', 't-a', ids(1, 4));
  assert.equal(small.has('e', 't-a', id(1)), true);
  small.bury('e', 't-b', ids(10, 14));
  assert.equal(small.has('e', 't-a', id(1)), false, 'a was evicted');
  small.bury('e', 't-a', ids(20, 22));
  assert.deepEqual([1, 2, 20, 21].map(n => small.has('e', 't-a', id(n))), [false, false, true, true]);
});

test('a trace that is buried again over its own ids counts each id once', () => {
  const tombs = new Tombstones(100);
  tombs.bury('e', 't-a', ids(1, 4));
  tombs.bury('e', 't-a', ids(2, 5));
  assert.equal(tombs.size, 4);
  assert.deepEqual(tombs.bury('e', 't-a', ids(1, 6)), { dropped: 0, traces: [] });
  assert.equal(tombs.size, 5);
});

test('the sorted copies that lookups make are at most 8, and the copy of a trace goes when the trace is evicted', () => {
  const tombs = new Tombstones(1_000);
  for (let n = 0; n < 20; n += 1) { tombs.bury('e', `t-${n}`, ids(n * 10, n * 10 + 3)); tombs.has('e', `t-${n}`, id(n * 10)); }
  assert.equal(tombs.cachedCopies, 8);
  const small = new Tombstones(4);
  small.bury('e', 't-a', ids(1, 4));
  small.has('e', 't-a', id(1));
  assert.equal(small.cachedCopies, 1);
  small.bury('e', 't-b', ids(10, 14));
  assert.equal(small.cachedCopies, 0, 'a was evicted, and its copy went with it');
});
