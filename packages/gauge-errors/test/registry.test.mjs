// The Gauge error registry: one list of stable refusal codes, a check for equal codes, and a guard against codes that already exist in the product.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {
  GAUGE_CODES, GAUGE_ERRORS, GAUGE_MEANINGS, codeNameProblems, collidingCodes, duplicateCodes, isGaugeCode,
} from '../../../dist/packages/gauge-errors/src/index.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/existing-code-literals.json', import.meta.url), 'utf8'));
const existing = new Set(fixture.digests);
const digest = text => createHash('sha256').update(text).digest('hex');

// The stable codes. A removed or renamed code fails here on purpose: a code is a promise to Gauge authors.
const STABLE = [
  'GAUGE_MANIFEST_INVALID', 'GAUGE_MANIFEST_TOO_LARGE', 'GAUGE_PATH_UNSAFE', 'GAUGE_SECRET_FOUND', 'GAUGE_API_UNSUPPORTED',
  'UNKNOWN_GAUGE', 'GAUGE_EXISTS', 'GAUGE_PROTECTED', 'GAUGE_REMOVE_INCOMPLETE', 'GAUGE_NAME_RESERVED', 'GAUGE_VERSION_NOT_NEWER',
  'GAUGE_GRANT_MISSING', 'GAUGE_GRANT_STALE', 'GAUGE_TRACES_OWN_STEP', 'GAUGE_AUDIT_FAILED',
  'GAUGE_LAYOUT_INVALID',
  'GAUGE_PLAN_NOT_APPROVED', 'GAUGE_PLAN_CHANGED',
  'ENGINE_NOT_FOUND', 'ENGINE_REQUEST_INVALID', 'MODEL_NOT_FOR_ENGINE', 'ENGINE_LIMIT', 'ENGINE_PAIR_BUSY', 'ENGINE_FOLDER_SHARED',
  'ENGINE_START_FAILED', 'ENGINE_SESSION_UNKNOWN', 'ENGINE_SESSION_ENDED', 'ENGINE_STOP_TIMEOUT',
  'GAUGE_JOB_INVALID', 'GAUGE_JOB_UNKNOWN', 'GAUGE_JOB_LIMIT', 'GAUGE_JOB_NOT_INTERACTIVE', 'GAUGE_RUN_UNKNOWN', 'GAUGE_RUN_ROLLBACK_FAILED',
  'GAUGE_ROUTE_INVALID', 'GAUGE_ROUTE_UNKNOWN', 'GAUGE_MESSAGE_INVALID', 'GAUGE_MESSAGE_TOO_LARGE', 'GAUGE_MESSAGE_SECRET_FOUND', 'GAUGE_MESSAGE_UNKNOWN', 'GAUGE_MESSAGE_NOT_ACCEPTED',
  'GAUGE_RELAY_UNAUTHENTICATED', 'GAUGE_RELAY_RECEIPT_INVALID', 'GAUGE_RELAY_LOOP_CAP', 'GAUGE_RELAY_MESSAGE_CAP', 'GAUGE_RELAY_QUEUE_FULL', 'GAUGE_RELAY_RECEIVER_GONE', 'GAUGE_RELAY_CLOSED', 'GAUGE_RELAY_ROUTE_PAUSED', 'GAUGE_RELAY_SESSION_ENDED',
  'GAUGE_TRACE_INVALID', 'GAUGE_TRACE_UNKNOWN', 'GAUGE_TRACE_SECRET_FOUND', 'GAUGE_TRACE_STORE_FULL', 'GAUGE_TRACE_INTERNAL',
];

test('the registry lists the stable codes, each once, in a fixed order', () => {
  assert.deepEqual([...GAUGE_CODES], STABLE);
});

test('the registry is frozen, so no caller can add or change a code', () => {
  assert.equal(Object.isFrozen(GAUGE_ERRORS), true);
  assert.equal(Object.isFrozen(GAUGE_CODES), true);
  assert.equal(Object.isFrozen(GAUGE_MEANINGS), true);
  for (const entry of GAUGE_ERRORS) assert.equal(Object.isFrozen(entry), true, entry.code);
});

test('every code has a one-line meaning that ends in a full stop', () => {
  for (const { code, meaning } of GAUGE_ERRORS) {
    assert.equal(GAUGE_MEANINGS[code], meaning, code);
    assert.match(meaning, /^[^\n\r]+\.$/, code);
    assert.ok(meaning.length <= 140, `${code} meaning is ${meaning.length} characters`);
  }
});

test('no two codes in the registry are equal', () => {
  assert.deepEqual(duplicateCodes(GAUGE_ERRORS.map(entry => entry.code)), []);
});

test('the duplicate check names each repeated code once', () => {
  assert.deepEqual(duplicateCodes(['A_B', 'C_D', 'A_B', 'A_B', 'E_F', 'C_D']), ['A_B', 'C_D']);
  assert.deepEqual(duplicateCodes([]), []);
});

test('codes that differ only in case still count as different codes, so naming rules refuse the lower-case one', () => {
  assert.deepEqual(duplicateCodes(['GAUGE_A', 'gauge_a']), []);
  assert.notDeepEqual(codeNameProblems('gauge_a'), []);
});

test('no code in the registry equals a code literal that exists in the product today', () => {
  assert.deepEqual(collidingCodes(GAUGE_CODES, existing), []);
});

test('the collision guard compares digests, and reports a code whose digest is in the fixture', () => {
  const old = new Set([digest('SOME_OLD_ONE'), digest('SOME_OLD_TWO')]);
  assert.deepEqual(collidingCodes(['GAUGE_NEW_ONE', 'SOME_OLD_TWO', 'SOME_OLD_ONE', 'SOME_OLD_ONE'], old), ['SOME_OLD_ONE', 'SOME_OLD_TWO']);
  assert.deepEqual(collidingCodes(['GAUGE_NEW_ONE'], old), []);
  assert.deepEqual(collidingCodes([], old), []);
  assert.deepEqual(collidingCodes(['SOME_OLD_ONE'], new Set(['SOME_OLD_ONE'])), [], 'a plain literal in the set is not a digest, so it does not match');
});

test('the fixture stays pinned to the baseline commit, on purpose: a new code is checked against what existed then, and never against a newer commit', () => {
  assert.equal(fixture.commit, '107445d66c71b09ac7972e44f9d3d67c09ff44a9');
});

test('the fixture holds digests and no plain literal', () => {
  assert.equal('literals' in fixture, false);
  assert.ok(fixture.digests.length > 100, `${fixture.digests.length} digests`);
  for (const entry of fixture.digests) assert.match(entry, /^[0-9a-f]{64}$/);
  assert.deepEqual(fixture.digests, [...new Set(fixture.digests)].sort());
});

test('the fixture records the pinned commit, the rule, the file kinds, and the count of files', () => {
  assert.match(fixture.commit, /^[0-9a-f]{40}$/);
  assert.equal(typeof fixture.rule, 'string');
  assert.ok(Array.isArray(fixture.extensions) && fixture.extensions.length > 0);
  assert.ok(Number.isInteger(fixture.filesScanned) && fixture.filesScanned > 0);
  assert.deepEqual(Object.keys(fixture), ['commit', 'rule', 'extensions', 'filesScanned', 'digests']);
});

test('every code follows the naming rules', () => {
  for (const code of GAUGE_CODES) assert.deepEqual(codeNameProblems(code), [], code);
});

test('the naming rules refuse a code that breaks them, and say why', () => {
  const bad = {
    gauge_lower: 'single underscores join the words',
    'GAUGE-DASH': 'single underscores join the words',
    '_GAUGE_LEAD': 'single underscores join the words',
    GAUGE__GAP: 'single underscores join the words',
    GAUGE_2: 'starts with a capital',
    '2A_GAUGE': 'starts with a capital',
    GAUGE_EXTENSIONS: 'EXTENSION',
    GAUGE_NOEXTENSION: 'EXTENSION',
    GAUGE_MODULES: 'MODULE',
    GAUGE_SUBMODULE_X: 'MODULE',
    BAD_MANIFEST: 'the word GAUGE or the word ENGINE',
    GAUGES_ONLY: 'the word GAUGE or the word ENGINE',
    ENGINES_ONLY: 'the word GAUGE or the word ENGINE',
    SUBENGINE_LIMIT: 'the word GAUGE or the word ENGINE',
    EXTENSION_EXISTS: 'EXTENSION',
    MODULE_NOT_FOUND: 'MODULE',
    GAUGE_ABSURDLY_LONG_CODE_NAME_THAT_NOBODY_CAN_READ_AT_A_GLANCE: 'at most 40',
  };
  for (const [code, words] of Object.entries(bad)) {
    const problems = codeNameProblems(code);
    assert.ok(problems.length > 0, code);
    assert.ok(problems.some(problem => problem.includes(words)), `${code}: ${problems.join(' | ')}`);
  }
  for (const value of [undefined, null, 7, {}, []]) assert.notDeepEqual(codeNameProblems(value), [], String(value));
});

test('the word GAUGE may lead, follow, or sit in the middle of a code', () => {
  for (const code of ['GAUGE_EXISTS', 'UNKNOWN_GAUGE', 'BAD_GAUGE_PLAN']) assert.deepEqual(codeNameProblems(code), [], code);
});

test('the word ENGINE is the other scope word: the Engine Host spec names ENGINE_LIMIT and ENGINE_STOP_TIMEOUT, so a code may hold ENGINE in place of GAUGE', () => {
  for (const code of ['ENGINE_LIMIT', 'ENGINE_STOP_TIMEOUT', 'MODEL_NOT_FOR_ENGINE', 'BAD_ENGINE_PLAN']) assert.deepEqual(codeNameProblems(code), [], code);
});

test('the engine codes name what they refuse, in one line each', () => {
  assert.equal(GAUGE_MEANINGS.ENGINE_NOT_FOUND, 'No engine has that id, or its program is missing or cannot run. The reason says which.');
  assert.equal(GAUGE_MEANINGS.ENGINE_REQUEST_INVALID, 'The request for a session is malformed, so no plan was made. The reason says which field.');
  assert.equal(GAUGE_MEANINGS.MODEL_NOT_FOR_ENGINE, 'The engine cannot take a main-model choice, and the core never picks another model on its own.');
  assert.equal(GAUGE_MEANINGS.ENGINE_LIMIT, 'The cap on sessions is reached, so no session can start until one ends.');
  assert.equal(GAUGE_MEANINGS.ENGINE_PAIR_BUSY, 'This engine already has a session in this folder.');
  assert.equal(GAUGE_MEANINGS.ENGINE_FOLDER_SHARED, 'Another engine runs in this folder, so the start needs a second approval from the person.');
  assert.equal(GAUGE_MEANINGS.ENGINE_START_FAILED, 'The program of the engine could not be started, so the session failed. The reason says why.');
  assert.equal(GAUGE_MEANINGS.ENGINE_SESSION_UNKNOWN, 'No session has that id, or none that this Gauge may use.');
  assert.equal(GAUGE_MEANINGS.ENGINE_SESSION_ENDED, 'The session has stopped or failed already, so there is nothing to stop.');
  assert.equal(GAUGE_MEANINGS.ENGINE_STOP_TIMEOUT, 'The engine did not stop in time, so the session stays stopping.');
});

test('each new code has its own meaning, and the two removal and name codes are in the registry', () => {
  assert.match(GAUGE_MEANINGS.GAUGE_REMOVE_INCOMPLETE, /remov/i);
  assert.match(GAUGE_MEANINGS.GAUGE_NAME_RESERVED, /reserved/i);
});

test('the two codes of the update rules say what they refuse', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_NAME_RESERVED, 'The Gauge id is reserved by the app, and no user Gauge may use it.');
  assert.equal(GAUGE_MEANINGS.GAUGE_VERSION_NOT_NEWER, 'An update must be a newer version than the one installed.');
});

test('isGaugeCode accepts a registry code and refuses everything else', () => {
  for (const code of GAUGE_CODES) assert.equal(isGaugeCode(code), true, code);
  for (const value of ['UNKNOWN', 'gauge_exists', '', 'toString', '__proto__', 'constructor', undefined, null, 5, {}]) assert.equal(isGaugeCode(value), false, String(value));
});

test('the code for a mixed traces grant says that traces permissions have their own step', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACES_OWN_STEP, 'Traces permissions are granted in their own step, apart from every other permission.');
});

test('the code for a grant that could not be recorded names both causes: the file failed, or the clock gave no usable time', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_AUDIT_FAILED, 'A grant was refused because its audit record could not be made: the file failed, or the clock gave no usable time.');
});

test('the job and run codes name what they refuse, in one line each', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_JOB_INVALID, 'The job definition is malformed, so no plan was made. The reason says which field.');
  assert.equal(GAUGE_MEANINGS.GAUGE_JOB_UNKNOWN, 'No job has that id.');
  assert.equal(GAUGE_MEANINGS.GAUGE_JOB_LIMIT, 'The core holds as many jobs as it may, so no job can be created until one is deleted.');
  assert.equal(GAUGE_MEANINGS.GAUGE_JOB_NOT_INTERACTIVE, 'A schedule or an unattended run is refused, because runs are interactive in this version. The reason says which.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RUN_UNKNOWN, 'No run has that id.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RUN_ROLLBACK_FAILED, 'A session of the run failed to start, and a session that had started could not be stopped.');
});

test('the relay codes name what they refuse, in one line each', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_ROUTE_INVALID, 'A relay route of a job is malformed, so no route was made. The reason says which part.');
  assert.equal(GAUGE_MEANINGS.GAUGE_ROUTE_UNKNOWN, 'No route has that id, or none that this session may send on.');
  assert.equal(GAUGE_MEANINGS.GAUGE_MESSAGE_INVALID, 'A relay message is malformed, so it was not sent. The reason says which part.');
  assert.equal(GAUGE_MEANINGS.GAUGE_MESSAGE_TOO_LARGE, 'The body of a relay message is over 16,384 bytes. Larger content moves as a file path.');
  assert.equal(GAUGE_MEANINGS.GAUGE_MESSAGE_SECRET_FOUND, 'The body or key of a relay message holds a secret, or a value the relay keeps hidden. The reason says which.');
  assert.equal(GAUGE_MEANINGS.GAUGE_MESSAGE_UNKNOWN, 'No relay message has that id, or none that this session may use. The reason says when the relay dropped it.');
  assert.equal(GAUGE_MEANINGS.GAUGE_MESSAGE_NOT_ACCEPTED, 'The relay message is not in a state that allows this move. The reason says its state.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_UNAUTHENTICATED, 'A write to the relay bus came without the right session secret, so it was refused.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_RECEIPT_INVALID, 'The receipt does not match the message, so the core does not report it delivered.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_LOOP_CAP, 'Two sessions passed messages back and forth up to the loop cap, so the core stopped their routes.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_MESSAGE_CAP, 'A route reached its cap on messages, so the core stopped it until the person resumes it.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_QUEUE_FULL, 'The route holds as many waiting messages as it may. The reason says what they wait for.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_RECEIVER_GONE, 'The session that should receive the message has ended, so the message cannot be delivered.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_CLOSED, 'The relay of the run has closed, so it takes no more messages.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_ROUTE_PAUSED, 'The person declined too many messages of the route, so the core paused it until the person resumes it.');
  assert.equal(GAUGE_MEANINGS.GAUGE_RELAY_SESSION_ENDED, 'The session that writes has ended, so the relay takes nothing more from it.');
});

test('the traces codes name what they refuse, in one line each', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACE_INVALID, 'A traces request or record is malformed, so nothing was read or written. The reason says which part.');
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACE_UNKNOWN, 'No trace has that id, or none that this Gauge may read.');
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACE_SECRET_FOUND, 'An id of a trace record holds what looks like a secret, so nothing was written.');
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACE_STORE_FULL, 'The trace store is at a cap, so nothing more was written. The reason says which cap.');
  assert.equal(GAUGE_MEANINGS.GAUGE_TRACE_INTERNAL, 'The trace store failed on a record for a reason of its own, so nothing was written. This is a fault in Latebrake.');
});

test('the code for a missing approval says that a required approval is missing, and not that the plan has none', () => {
  assert.equal(GAUGE_MEANINGS.GAUGE_PLAN_NOT_APPROVED, 'The write needs an approval that is missing: the plan has no approval, or it needs a second approval that the person has not given.');
});
