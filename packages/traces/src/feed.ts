import type { Known } from './known.js';
import type { TokenCounts } from './model-call.js';
import type { Feed, Outcome, ToolCategory, ToolDetail } from './vocab.js';

/**
 * What a feed gives the writer of the store. An importer reads an engine log through an allow-list and gives these shapes. It supplies no id of Latebrake: the engine, harness, session, and run ids come from the caller of
 * `record`. The text is raw here. The writer of the store passes every string through the redaction pass.
 */

/** One model call. `key` is the engine's own id for the call. It is never stored: the store keeps a hash of it, so the same call written twice is one call. */
export interface CallInput {
  readonly key: string;
  readonly model: Known<string>;
  readonly tokens: TokenCounts;
  /** Milliseconds since the epoch. */
  readonly startedAt: Known<number>;
  readonly endedAt: Known<number>;
  /** When the first output came, where a feed knows it. It is optional in the spec, so a missing value is `null` and not a gap. */
  readonly firstOutputAt: number | null;
  readonly outcome: Known<Outcome>;
  readonly prompt: Known<string>;
  readonly response: Known<string>;
  /** How many characters of reasoning text the engine kept for the call, where it keeps the text apart. The text is never read into a trace. */
  readonly reasoningChars: number | null;
}

/** One tool call. `call` is the `key` of the model call that made it, or `null`. `name`, `input`, and `output` are `null` below the detail that allows them. */
export interface ToolInput {
  readonly call: string | null;
  readonly category: ToolCategory;
  readonly name: string | null;
  readonly input: string | null;
  readonly output: string | null;
  readonly at: number | null;
}

/** What the setting of the person tells an importer to read. The writer of the store applies the same setting again, so a feed that reads more is cut back. */
export interface ImportOptions {
  /** The detail of tool calls. The default is `categories`. */
  readonly toolDetail?: ToolDetail | undefined;
  /** Whether to read prompt and reply text. The default is on. */
  readonly captureText?: boolean | undefined;
}

export type ImportResult =
  | {
    readonly ok: true;
    readonly feeds: readonly Feed[];
    readonly calls: readonly CallInput[];
    readonly tools: readonly ToolInput[];
    /** The lines that could not be read: not JSON, not a record, or over the line cap (and, for Codex, the lines of the stream as well). */
    readonly malformed: number;
    /** How many calls, and how many tool calls, were left out because the log held more than a record may hold. The newest are kept. */
    readonly truncatedCalls: number;
    readonly truncatedTools: number;
  }
  | { readonly ok: false; readonly reason: 'request' | 'too_large' };
