/**
 * The tombstones of the traces that the person deleted. A tombstone holds the write ids of the calls and tool calls of one trace, so a log that is written again does not bring them back. It is keyed by the engine and the trace id,
 * so a session id that another engine reuses loses no call. It is compact: a write id is kept as the number of its first 13 hex digits (52 bits), 8 bytes each, in the order that they were buried. A lookup uses a sorted copy of one
 * trace, made when it is first looked up, and the last few copies are kept. Two write ids that share their first 13 digits would be taken for one: with 5 million write ids the chance that a new call is taken for a deleted one is
 * about one in a billion.
 *
 * The tombstones are bounded. When a trace is buried and the list is over the cap, the oldest trace goes first, whole. A trace with more write ids than the whole cap keeps the newest, and so does a trace that is buried again over
 * its own old ids. `bury` says how many write ids it had to drop and names the traces that lost some (20 at most), and `takeLost` tells a later record of such a trace, once, that its deletion did not hold.
 */
const NAMES_MAX = 20;
const LOST_MAX = 10_000;
const SORTED_KEPT = 8;

export interface Buried {
  /** How many write ids had to be dropped to keep the cap. */
  readonly dropped: number;
  /** The ids of the traces that lost write ids, at most 20, in the order that they lost them. */
  readonly traces: string[];
}

export class Tombstones {
  private readonly groups = new Map<string, Float64Array>();
  private readonly sorted = new Map<string, Float64Array>();
  private readonly lost = new Set<string>();
  private held = 0;

  constructor(private readonly cap: number) {}

  /** How many sorted copies of traces are kept for lookups. A test reads it: a copy is memory, and it must stay bounded and go with its trace. */
  get cachedCopies(): number { return this.sorted.size; }

  /** How many write ids the tombstones hold. */
  get size(): number { return this.held; }

  private static key(write: string): number { return Number.parseInt(write.slice(0, 13), 16); }
  private static name(engine: string, trace: string): string { return `${engine}\u0000${trace}`; }

  private sortedOf(name: string, group: Float64Array): Float64Array {
    const kept = this.sorted.get(name);
    if (kept !== undefined) { this.sorted.delete(name); this.sorted.set(name, kept); return kept; }
    const copy = Float64Array.from(group).sort();
    this.sorted.set(name, copy);
    if (this.sorted.size > SORTED_KEPT) { const oldest = this.sorted.keys().next(); if (!oldest.done) this.sorted.delete(oldest.value); }
    return copy;
  }

  /** True when the write id is in the tombstone of the trace of the engine. */
  has(engine: string, trace: string, write: string): boolean {
    const name = Tombstones.name(engine, trace);
    const group = this.groups.get(name);
    if (group === undefined) return false;
    const list = this.sortedOf(name, group);
    const wanted = Tombstones.key(write);
    let low = 0, high = list.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const value = list[middle] ?? 0;
      if (value === wanted) return true;
      if (value < wanted) low = middle + 1; else high = middle - 1;
    }
    return false;
  }

  /** True while a trace has lost write ids from its tombstones and nobody was told yet. */
  wasLost(engine: string, trace: string): boolean {
    return this.lost.has(Tombstones.name(engine, trace));
  }

  /** True once for a trace that lost write ids from its tombstones, and then false: the person is told that its deletion did not hold. */
  takeLost(engine: string, trace: string): boolean {
    return this.lost.delete(Tombstones.name(engine, trace));
  }

  private markLost(name: string): void {
    this.lost.delete(name);
    this.lost.add(name);
    if (this.lost.size > LOST_MAX) { const oldest = this.lost.keys().next(); if (!oldest.done) this.lost.delete(oldest.value); }
  }

  /** Buries the write ids of a trace, in the order of their events, oldest first. */
  bury(engine: string, trace: string, writes: readonly string[]): Buried {
    const name = Tombstones.name(engine, trace);
    const before = this.groups.get(name);
    if (before !== undefined) { this.held -= before.length; this.groups.delete(name); }
    this.sorted.delete(name);
    this.lost.delete(name);
    const names: string[] = [];
    let dropped = 0;
    const note = (lostName: string): void => {
      this.markLost(lostName);
      if (names.length < NAMES_MAX) names.push(lostName.slice(lostName.indexOf('\u0000') + 1));
    };
    let fresh = writes.map(write => Tombstones.key(write));
    if (fresh.length > this.cap) { dropped += fresh.length - this.cap; fresh = fresh.slice(fresh.length - this.cap); }
    // The old ids come first, the new ids after them, and the oldest go when the trace is over the cap.
    const newer = new Set(fresh);
    const merged = [...(before === undefined ? [] : Array.from(before).filter(key => !newer.has(key))), ...newer];
    if (merged.length > this.cap) { dropped += merged.length - this.cap; merged.splice(0, merged.length - this.cap); }
    if (dropped > 0) note(name);
    this.groups.set(name, Float64Array.from(merged));
    this.held += merged.length;
    for (const [other, group] of this.groups) {
      if (this.held <= this.cap) break;
      if (other === name) continue;
      this.held -= group.length;
      dropped += group.length;
      this.groups.delete(other);
      this.sorted.delete(other);
      note(other);
    }
    return { dropped, traces: names };
  }
}
