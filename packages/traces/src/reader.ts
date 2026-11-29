import { GRANT_REASONS, type GrantReason } from '../../gauge-manifest/src/permissions.js';
import { type Answer, type Page, type ReadApi, type Refused } from './reads.js';
import type { KeystoneSummary, RunView, TextAnswer, TraceDetail, TraceSummary } from './views.js';

/**
 * The read calls of a Gauge.
 *
 * - A Gauge needs the facts permission (`traces.facts`) to read a trace, and the text permission (`traces.text`) together with the facts permission to read prompt and reply text. Each is held for the engines that the Gauge lists, so a
 *   Gauge that lists one engine reads that engine only. The reader asks `check` at each call, for each engine the Gauge lists, so a revoke takes effect at once. It pairs text and facts itself, and does not rely on `check` to do it.
 * - A trace of an engine that the Gauge may not read is `GAUGE_TRACE_UNKNOWN`, the same answer as for a trace that does not exist, so a Gauge learns nothing about the traces it may not read. A call with no grant at all is `GAUGE_GRANT_MISSING`.
 * - A grant check that throws, or that answers with anything else than an answer, is a refusal: the reader fails closed.
 * - A Gauge only reads. The object it holds has no call that reacts, deletes, or changes a setting: a reaction is the act of the person, made from a click on the reaction menu of the core, so a Gauge cannot react for the person.
 */

export type TracesPermission = 'traces.facts' | 'traces.text';

export type GrantAnswer = { readonly ok: true } | { readonly ok: false; readonly reason?: GrantReason | undefined };

/** What the core gives the reader of a Gauge: the engines the Gauge lists in its manifest, and the check of a grant for an engine, which the core's one enforcement point answers. */
export interface GaugeAccess {
  readonly engines: readonly string[];
  check(permission: TracesPermission, engine: string): GrantAnswer;
}

export type GrantRefusal = { readonly ok: false; readonly code: 'GAUGE_GRANT_MISSING'; readonly reason?: GrantReason };
export type GaugeAnswer<T> = { readonly ok: true; readonly value: T } | Refused | GrantRefusal;

export interface GaugeStatus {
  readonly enabled: boolean;
  readonly retentionDays: number;
  /** The traces and the keystones of the engines that this Gauge may read. */
  readonly traces: number;
  readonly keystones: number;
}

/** The calls of a Gauge. There is no call that writes. */
export interface GaugeTraces {
  status(): GaugeAnswer<GaugeStatus>;
  listTraces(query?: unknown): GaugeAnswer<Page<TraceSummary>>;
  readTrace(trace: unknown): GaugeAnswer<TraceDetail>;
  readRun(run: unknown): GaugeAnswer<RunView>;
  listKeystones(query?: unknown): GaugeAnswer<Page<KeystoneSummary>>;
  readText(trace: unknown, query?: unknown): GaugeAnswer<TextAnswer>;
}

const REASONS: ReadonlySet<string> = new Set(GRANT_REASONS);
const missing = (reason?: GrantReason): GrantRefusal => (reason === undefined ? { ok: false, code: 'GAUGE_GRANT_MISSING' } : { ok: false, code: 'GAUGE_GRANT_MISSING', reason });

interface Asked {
  readonly ok: boolean;
  readonly reason?: GrantReason;
}

export interface GaugeSettings {
  readonly enabled: boolean;
  readonly retentionDays: number;
}

/** Makes the reader of one Gauge. `reads` builds the reads of the store for the engines that are let through. */
export function createGaugeTraces(reads: (allow: (engine: string) => boolean) => ReadApi, settings: () => GaugeSettings, access: GaugeAccess): GaugeTraces {
  /** Asks one grant. It never throws, and it reads the answer once. */
  const ask = (permission: TracesPermission, engine: string): Asked => {
    try {
      const result: unknown = access.check(permission, engine);
      if (typeof result !== 'object' || result === null) return { ok: false };
      const ok: unknown = Reflect.get(result, 'ok');
      if (ok === true) return { ok: true };
      const reason: unknown = Reflect.get(result, 'reason');
      return typeof reason === 'string' && REASONS.has(reason) ? { ok: false, reason: reason as GrantReason } : { ok: false };
    } catch {
      return { ok: false };
    }
  };
  const listed = (): string[] => {
    try {
      const engines: unknown = access.engines;
      return Array.isArray(engines) ? engines.filter((engine): engine is string => typeof engine === 'string') : [];
    } catch {
      return [];
    }
  };

  interface Held {
    /** The engines for which the facts permission is held. */
    readonly facts: ReadonlySet<string>;
    /** The engines for which the facts and the text permission are both held. */
    readonly text: ReadonlySet<string>;
    /** Why no engine is readable, when none is. */
    readonly refusal: GrantRefusal;
    /** True when the text permission is held for an engine that the facts permission is not held for. */
    readonly textOnly: boolean;
    /** Why the text permission was denied, for each engine where the facts permission is held and the text permission is not. */
    readonly textDenied: ReadonlyMap<string, GrantReason | undefined>;
  }
  const held = (withText: boolean): Held => {
    const engines = [...new Set(listed())];
    const facts = new Set<string>(), text = new Set<string>(), textDenied = new Map<string, GrantReason | undefined>();
    let refusal: GrantRefusal = missing(engines.length === 0 ? 'engine_not_listed' : undefined), first = true, textOnly = false;
    for (const engine of engines) {
      const factsAnswer = ask('traces.facts', engine);
      if (factsAnswer.ok) facts.add(engine);
      else if (first) { refusal = missing(factsAnswer.reason); first = false; }
      if (withText) {
        const textAnswer = ask('traces.text', engine);
        if (textAnswer.ok && factsAnswer.ok) text.add(engine);
        else if (textAnswer.ok) textOnly = true;
        else if (factsAnswer.ok) textDenied.set(engine, textAnswer.reason);
      }
    }
    return { facts, text, refusal, textOnly, textDenied };
  };
  const through = <T>(call: (api: ReadApi) => Answer<T>): GaugeAnswer<T> => {
    const now = held(false);
    return now.facts.size === 0 ? now.refusal : call(reads(engine => now.facts.has(engine)));
  };

  return Object.freeze({
    status: (): GaugeAnswer<GaugeStatus> => {
      const now = held(false);
      if (now.facts.size === 0) return now.refusal;
      const { enabled, retentionDays } = settings();
      const { traces, keystones } = reads(engine => now.facts.has(engine)).count();
      return { ok: true, value: Object.freeze({ enabled, retentionDays, traces, keystones }) };
    },
    listTraces: (query?: unknown) => through(api => api.listTraces(query)),
    readTrace: (trace: unknown) => through(api => api.readTrace(trace)),
    readRun: (run: unknown) => through(api => api.readRun(run)),
    listKeystones: (query?: unknown) => through(api => api.listKeystones(query)),
    readText: (trace: unknown, query?: unknown): GaugeAnswer<TextAnswer> => {
      const now = held(true);
      if (now.facts.size === 0) return now.textOnly ? missing('facts_required') : now.refusal;
      // The trace must be one that the facts permission lets the Gauge see. Only then is its text asked for.
      const visible = reads(engine => now.facts.has(engine)).readTrace(trace);
      if (!visible.ok) return visible;
      const engine = visible.value.engine;
      if (!now.text.has(engine)) return missing(now.textDenied.get(engine));
      return reads(engine_ => now.text.has(engine_)).readText(trace, query);
    },
  });
}

