// The public surface of the package, pinned by hand: a name that leaves or arrives fails here on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as traces from '../src/index.js';

test('the package exports the store, the importers, the redaction pass, the figures made at read time, and the words, and nothing that writes for a Gauge', () => {
  assert.deepEqual(Object.keys(traces).sort(), [
    'CAP_NAMES', 'DEFAULT_CAPS', 'DEFAULT_PAGE', 'DEFAULT_RETENTION_DAYS', 'DEFAULT_TOOL_DETAIL', 'FEEDS', 'GAP_REASONS', 'INVALID_REASONS', 'MAX_CALLS_PER_RECORD', 'MAX_EVENTS_PER_TRACE', 'MAX_GROUPS', 'MAX_KEYSTONES', 'MAX_KEYSTONE_BYTES', 'MAX_KEY_LENGTH',
    'MAX_PAGE', 'MAX_RETENTION_DAYS', 'MAX_STORE_BYTES', 'MAX_TEXT_BYTES', 'MAX_TEXT_FILE_BYTES', 'MAX_TIME_MS', 'MAX_TOMBSTONES', 'MAX_TOOLS_PER_RECORD', 'MAX_TRACES', 'MAX_TRACE_BYTES', 'MIN_RETENTION_DAYS', 'NO_REDACTIONS', 'OUTCOMES', 'REACTION_MENU', 'ROUTES',
    'TEXT_ROLES', 'TOOL_CATEGORIES', 'TOOL_DETAILS', 'addCounts', 'checkRetention', 'createGaugeTraces', 'createTraceStore', 'durationMs', 'gap', 'importClaudeCode', 'importCodex', 'importOpenCode', 'isEmoji', 'isFeed', 'isGapReason',
    'isKnown', 'isOutcome', 'isRoute', 'isTextRole', 'isToolCategory', 'isToolDetail', 'known', 'normalizeEmoji', 'redact', 'sumKnown', 'tokensPerSecond', 'totalsOf',
  ]);
});
