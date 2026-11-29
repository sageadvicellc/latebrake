// The words and the numbers of the traces contract, pinned by hand: a change to a set or a limit fails here on purpose, since a reason and a limit are promises to the readers of traces.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAP_NAMES, DEFAULT_PAGE, DEFAULT_RETENTION_DAYS, INVALID_REASONS, MAX_TEXT_FILE_BYTES, DEFAULT_TOOL_DETAIL, FEEDS, GAP_REASONS, MAX_EVENTS_PER_TRACE, MAX_GROUPS, MAX_KEYSTONES, MAX_KEYSTONE_BYTES, MAX_PAGE, MAX_RETENTION_DAYS, MAX_STORE_BYTES, MAX_TEXT_BYTES,
  MAX_TRACES, MAX_TRACE_BYTES, MIN_RETENTION_DAYS, OUTCOMES, REACTION_MENU, ROUTES, TEXT_ROLES, TOOL_CATEGORIES, TOOL_DETAILS, checkRetention, isGapReason, isOutcome, isToolDetail,
} from '../src/vocab.js';
import { gap, known, isKnown } from '../src/known.js';
import { isEmoji, normalizeEmoji } from '../src/emoji.js';

test('the limits are the numbers of the spec', () => {
  assert.deepEqual([DEFAULT_RETENTION_DAYS, MIN_RETENTION_DAYS, MAX_RETENTION_DAYS], [30, 1, 365]);
  assert.equal(MAX_TRACE_BYTES, 8 * 1024 * 1024);
  assert.equal(MAX_EVENTS_PER_TRACE, 200_000);
  assert.equal(MAX_STORE_BYTES, 1024 * 1024 * 1024);
  assert.equal(MAX_GROUPS, 2000);
  assert.equal(MAX_TRACES, 20_000);
  assert.equal(MAX_KEYSTONES, 500);
  assert.equal(MAX_KEYSTONE_BYTES, 256 * 1024 * 1024);
  assert.equal(MAX_TEXT_BYTES, 256 * 1024);
  assert.deepEqual([DEFAULT_PAGE, MAX_PAGE], [50, 200]);
  assert.equal(MAX_TEXT_FILE_BYTES, 64 * 1024 * 1024);
});

test('each closed set lists its words in a fixed order, and is frozen', () => {
  assert.deepEqual([...TOOL_DETAILS], ['categories', 'names', 'full']);
  assert.equal(DEFAULT_TOOL_DETAIL, 'categories');
  assert.deepEqual([...TOOL_CATEGORIES], ['read', 'write', 'edit', 'shell', 'search', 'web', 'task', 'mcp', 'other']);
  assert.deepEqual([...OUTCOMES], ['completed', 'truncated', 'failed', 'cancelled']);
  assert.deepEqual([...GAP_REASONS], ['not_in_feed', 'not_reported', 'malformed', 'lumped_in_output', 'text_off', 'text_deleted', 'not_finished', 'no_duration', 'partial']);
  assert.deepEqual([...FEEDS], ['engine-log', 'codex-stream', 'engine-adapter', 'command', 'relay', 'router']);
  assert.deepEqual([...ROUTES], ['A', 'B', 'C']);
  assert.deepEqual([...TEXT_ROLES], ['prompt', 'reply', 'tool_input', 'tool_output']);
  assert.deepEqual([...INVALID_REASONS], ['request', 'engine', 'harness', 'session', 'run', 'route', 'feeds', 'calls', 'tools', 'mismatch', 'query', 'cursor', 'limit', 'trace', 'call', 'emoji', 'retention', 'detail', 'setting']);
  assert.deepEqual([...CAP_NAMES], ['traces', 'groups', 'trace_bytes', 'trace_events', 'text_bytes', 'store_bytes', 'keystones', 'keystone_bytes']);
  for (const set of [INVALID_REASONS, CAP_NAMES, TOOL_DETAILS, TOOL_CATEGORIES, OUTCOMES, GAP_REASONS, FEEDS, ROUTES, TEXT_ROLES, REACTION_MENU]) assert.equal(Object.isFrozen(set), true);
});

test('a guard accepts the words of its set and nothing else', () => {
  assert.equal(isToolDetail('names'), true);
  assert.equal(isToolDetail('everything'), false);
  assert.equal(isToolDetail(undefined), false);
  assert.equal(isOutcome('failed'), true);
  assert.equal(isOutcome('ok'), false);
  assert.equal(isGapReason('partial'), true);
  assert.equal(isGapReason('__proto__'), false);
  assert.equal(isGapReason(3), false);
});

test('retention is a whole number of days from 1 to 365', () => {
  for (const days of [1, 30, 365]) assert.deepEqual(checkRetention(days), { ok: true, value: days });
  for (const bad of [0, 366, -1, 1.5, Number.NaN, Infinity, '30', null, undefined, {}, [30]]) assert.deepEqual(checkRetention(bad), { ok: false }, String(bad));
});

test('the reaction menu offers the four emotions in order, each a plain label and an emoji, and nothing else', () => {
  assert.deepEqual(REACTION_MENU.map(item => item.label), ['good', 'bad', 'angry', 'confused']);
  assert.deepEqual(REACTION_MENU.map(item => item.emoji), ['☺️', '\u{1F62B}', '\u{1F92C}', '\u{1F635}‍\u{1F4AB}']);
  for (const item of REACTION_MENU) {
    assert.equal(Object.isFrozen(item), true);
    assert.deepEqual(Object.keys(item), ['emoji', 'label']);
    assert.equal(isEmoji(item.emoji), true);
  }
});

test('a known value and a gap tell apart, and a gap names its reason', () => {
  const value = known(42);
  assert.deepEqual(value, { known: true, value: 42 });
  assert.equal(Object.isFrozen(value), true);
  const missing = gap('not_in_feed');
  assert.deepEqual(missing, { known: false, gap: 'not_in_feed' });
  assert.equal(Object.isFrozen(missing), true);
  assert.equal(isKnown(value), true);
  assert.equal(isKnown(missing), false);
});

test('the full picker takes any single emoji, with its modifiers, joiners, flags, and keycaps', () => {
  for (const emoji of ['\u{1F44D}', '\u{1F44D}\u{1F3FD}', '\u{1F468}‍\u{1F469}‍\u{1F467}', '\u{1F1FA}\u{1F1F8}', '1️⃣', '\u{1F635}‍\u{1F4AB}', '☺️', '☺', '❤️‍\u{1F525}', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}']) {
    assert.equal(isEmoji(emoji), true, JSON.stringify(emoji));
  }
});

test('the picker refuses text, two emoji, an emoji with other text, a control character, an empty value, and a value that is not text', () => {
  for (const bad of ['', 'a', 'ab', '1', '#', '\u{1F62B}\u{1F62B}', '\u{1F62B} ', ' \u{1F62B}', 'x\u{1F62B}', '\u0000', '\u{1F62B}\u0000', '<b>', '‍', '️', '\u{1F62B}‍', '\u{1F1FA}', '\u{1F44D}'.repeat(40), 7, null, undefined, {}, ['\u{1F62B}']]) {
    assert.equal(isEmoji(bad), false, JSON.stringify(bad));
  }
});

test('an emoji that has a text form and an emoji form is stored in one form, so the same face is counted once', () => {
  assert.equal(normalizeEmoji('☺'), '☺️');
  assert.equal(normalizeEmoji('☺️'), '☺️');
  assert.equal(normalizeEmoji('\u{1F62B}'), '\u{1F62B}');
  assert.equal(normalizeEmoji('\u{1F635}‍\u{1F4AB}'), '\u{1F635}‍\u{1F4AB}');
});
