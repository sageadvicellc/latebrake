/**
 * The words and the numbers of the traces contract. Every set here is closed: a reason, a detail level, or an outcome is one of these words and never free text.
 */

/** How long a trace is kept after its last event, in days: the default and the range a person may set. A reacted trace is pinned and is never removed by age. */
export const DEFAULT_RETENTION_DAYS = 30;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;

/** The size caps. They are settings of the store, and these are the carried defaults. A trace file holds at most 8 MiB or 200,000 events. */
export const MAX_TRACE_BYTES = 8 * 1024 * 1024;
export const MAX_EVENTS_PER_TRACE = 200_000;
export const MAX_STORE_BYTES = 1024 * 1024 * 1024;
export const MAX_GROUPS = 2000;
export const MAX_TRACES = 20_000;
/** The caps on keystones (reacted traces): a proposal for the person to confirm. */
export const MAX_KEYSTONES = 500;
export const MAX_KEYSTONE_BYTES = 256 * 1024 * 1024;
/** The most write ids that the tombstones of deleted traces hold in all: enough for every event of a full store of the smallest events. The oldest tombstone goes first. */
export const MAX_TOMBSTONES = 6_000_000;
/** The most bytes of the text file of one trace. This is a proposal that the person confirms: the spec gives the text file its own cap and no number. */
export const MAX_TEXT_FILE_BYTES = 64 * 1024 * 1024;
/** The most bytes (UTF-8) of one text record. A longer text is cut on a character edge and marked `cut`. */
export const MAX_TEXT_BYTES = 256 * 1024;
/** The page of a list read: the default and the most. */
export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;
/** The most model calls, and the most tool calls, that one record to the store may hold. */
export const MAX_CALLS_PER_RECORD = 10_000;
/** The latest time that the store holds, in milliseconds since the epoch: the last moment of year 9999. Every time that a feed gives is from 0 to this. */
export const MAX_TIME_MS = 253_402_300_799_999;
/** The longest key that a feed gives a call or a tool call, in characters. */
export const MAX_KEY_LENGTH = 256;
export const MAX_TOOLS_PER_RECORD = 100_000;

/** How much of each tool call is kept. `categories` (the default) keeps the category only. `names` adds the name of the tool. `full` adds the arguments and the output, in the text file. */
export const TOOL_DETAILS = Object.freeze(['categories', 'names', 'full'] as const);
export type ToolDetail = (typeof TOOL_DETAILS)[number];
export const DEFAULT_TOOL_DETAIL: ToolDetail = 'categories';
const DETAIL_SET: ReadonlySet<string> = new Set(TOOL_DETAILS);
export const isToolDetail = (value: unknown): value is ToolDetail => typeof value === 'string' && DETAIL_SET.has(value);

/** The category of a tool call. An MCP tool is `mcp`, with no server name at the level `categories`. */
export const TOOL_CATEGORIES = Object.freeze(['read', 'write', 'edit', 'shell', 'search', 'web', 'task', 'mcp', 'other'] as const);
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];
const CATEGORY_SET: ReadonlySet<string> = new Set(TOOL_CATEGORIES);
export const isToolCategory = (value: unknown): value is ToolCategory => typeof value === 'string' && CATEGORY_SET.has(value);

/** How a model call ended. `truncated`: the model hit its output limit. `cancelled`: the person or the engine stopped it. */
export const OUTCOMES = Object.freeze(['completed', 'truncated', 'failed', 'cancelled'] as const);
export type Outcome = (typeof OUTCOMES)[number];
const OUTCOME_SET: ReadonlySet<string> = new Set(OUTCOMES);
export const isOutcome = (value: unknown): value is Outcome => typeof value === 'string' && OUTCOME_SET.has(value);

/**
 * Why a figure is missing. `not_in_feed`: the feed that was read has no such field (the Codex rollout has no outcome). `not_reported`: the engine has the field and gave no value. `malformed`: the field is there with a value
 * that is not usable. `lumped_in_output`: the engine counts the figure inside another one (OpenCode counts reasoning tokens in its output tokens and reports 0 for them). `text_off`: the person turned text capture off.
 * `text_deleted`: the person deleted the text. `not_finished`: the call has no end yet. `no_duration`: the call has no time that a rate can use. `partial`: a total over several calls, and one of them has a gap.
 */
export const GAP_REASONS = Object.freeze(['not_in_feed', 'not_reported', 'malformed', 'lumped_in_output', 'text_off', 'text_deleted', 'not_finished', 'no_duration', 'partial'] as const);
export type GapReason = (typeof GAP_REASONS)[number];
const GAP_SET: ReadonlySet<string> = new Set(GAP_REASONS);
export const isGapReason = (value: unknown): value is GapReason => typeof value === 'string' && GAP_SET.has(value);

/** The feeds that fill a trace. The importers of this ticket build the first two. A trace records each feed that filled it. */
export const FEEDS = Object.freeze(['engine-log', 'codex-stream', 'engine-adapter', 'command', 'relay', 'router'] as const);
export type Feed = (typeof FEEDS)[number];
const FEED_SET: ReadonlySet<string> = new Set(FEEDS);
export const isFeed = (value: unknown): value is Feed => typeof value === 'string' && FEED_SET.has(value);

/** The route that a model call took (Engine Host spec). Route A reads the engine's own log. A trace records its route. */
export const ROUTES = Object.freeze(['A', 'B', 'C'] as const);
export type Route = (typeof ROUTES)[number];
const ROUTE_SET: ReadonlySet<string> = new Set(ROUTES);
export const isRoute = (value: unknown): value is Route => typeof value === 'string' && ROUTE_SET.has(value);

/** The kinds of text record. Prompt and reply text, and, at the detail level `full`, the arguments and the output of a tool call. */
export const TEXT_ROLES = Object.freeze(['prompt', 'reply', 'tool_input', 'tool_output'] as const);
export type TextRole = (typeof TEXT_ROLES)[number];
const ROLE_SET: ReadonlySet<string> = new Set(TEXT_ROLES);
export const isTextRole = (value: unknown): value is TextRole => typeof value === 'string' && ROLE_SET.has(value);

/**
 * The reaction menu: four emotions, each a label for the menu and an emoji. A label carries no instruction, and Latebrake gives no emoji a command: a tool that reads traces decides what each one means.
 * The full picker offers any other emoji (see `isEmoji`).
 */
export interface ReactionChoice {
  readonly emoji: string;
  readonly label: 'good' | 'bad' | 'angry' | 'confused';
}
export const REACTION_MENU: readonly ReactionChoice[] = Object.freeze([
  Object.freeze({ emoji: '☺️', label: 'good' as const }),
  Object.freeze({ emoji: '\u{1F62B}', label: 'bad' as const }),
  Object.freeze({ emoji: '\u{1F92C}', label: 'angry' as const }),
  Object.freeze({ emoji: '\u{1F635}‍\u{1F4AB}', label: 'confused' as const }),
]);

/** Checks the retention period: a whole number of days from 1 to 365. */
export function checkRetention(value: unknown): { readonly ok: true; readonly value: number } | { readonly ok: false } {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_RETENTION_DAYS && value <= MAX_RETENTION_DAYS ? { ok: true, value } : { ok: false };
}

/**
 * Why a traces request or record was refused with `GAUGE_TRACE_INVALID`. `request`: not a plain record of the fields of the call. `engine`, `harness`, `session`, `run`: that id is not of its shape. `route`, `feeds`, `calls`, `tools`: that part of a
 * record is wrong. `mismatch`: the session has a trace with other ids. `query`: a field that the query does not have, or a value that is not of its kind. `cursor`, `limit`: that part of a query is wrong. `trace`: the id of a trace is not of its shape.
 * `call`: the call is not a model call of the trace. `emoji`: the value is not one emoji. `retention`: not a whole number of days from 1 to 365. `detail`: not one of the three tool detail levels. `setting`: a switch that is not true or false.
 * A reason never holds a value that a caller sent.
 */
export const INVALID_REASONS = Object.freeze(['request', 'engine', 'harness', 'session', 'run', 'route', 'feeds', 'calls', 'tools', 'mismatch', 'query', 'cursor', 'limit', 'trace', 'call', 'emoji', 'retention', 'detail', 'setting'] as const);
export type InvalidReason = (typeof INVALID_REASONS)[number];

/** The caps that can refuse a write with `GAUGE_TRACE_STORE_FULL`, each named as the reason. */
export const CAP_NAMES = Object.freeze(['traces', 'groups', 'trace_bytes', 'trace_events', 'text_bytes', 'store_bytes', 'keystones', 'keystone_bytes'] as const);
export type CapName = (typeof CAP_NAMES)[number];
