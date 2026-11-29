/**
 * The tombstones of the traces that the person deleted. A tombstone holds the write ids of the calls and tool calls of one trace, so a log that is written again does not bring them back. It is keyed by the engine and the trace id,
 * so a session id that another engine reuses loses no call. It is compact: a write id is kept as the number of its first 13 hex digits (52 bits) in a sorted list of 8 bytes each, and a lookup is a binary search. Two write
 * ids that share their first 13 digits would be taken for one: with 5 million write ids the chance that a new call is taken for a deleted one is about one in a billion.
 *
 * The tombstones are bounded. When a trace is buried and the list is over the cap, the oldest trace goes first, whole. A trace with more write ids than the whole cap keeps the newest. `bury` says how many write ids it had to drop,
 * so the person is told that the deletion does not hold for them.
 */
export class Tombstones {
  private readonly groups = new Map<string, Float64Array>();
  private held = 0;

  constructor(private readonly cap: number) {}

  /** How many write ids the tombstones hold. */
  get size(): number { return this.held; }

  private static key(write: string): number { return Number.parseInt(write.slice(0, 13), 16); }
  private static name(engine: string, trace: string): string { return `${engine}\u0000${trace}`; }

  /** True when the write id is in the tombstone of the trace of the engine. */
  has(engine: string, trace: string, write: string): boolean {
    const group = this.groups.get(Tombstones.name(engine, trace));
    if (group === undefined) return false;
    const wanted = Tombstones.key(write);
    let low = 0, high = group.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const value = group[middle] ?? 0;
      if (value === wanted) return true;
      if (value < wanted) low = middle + 1; else high = middle - 1;
    }
    return false;
  }

  /** Buries the write ids of a trace, in the order of their events, oldest first. Gives how many write ids had to be dropped to keep the cap. */
  bury(engine: string, trace: string, writes: readonly string[]): number {
    const name = Tombstones.name(engine, trace);
    const before = this.groups.get(name);
    if (before !== undefined) { this.held -= before.length; this.groups.delete(name); }
    let dropped = 0;
    let fresh = writes.map(write => Tombstones.key(write));
    if (fresh.length > this.cap) { dropped += fresh.length - this.cap; fresh = fresh.slice(fresh.length - this.cap); }
    const merged = [...new Set([...(before ?? []), ...fresh])].sort((left, right) => left - right);
    if (merged.length > this.cap) { dropped += merged.length - this.cap; merged.splice(0, merged.length - this.cap); }
    this.groups.set(name, Float64Array.from(merged));
    this.held += merged.length;
    for (const [other, group] of this.groups) {
      if (this.held <= this.cap) break;
      if (other === name) continue;
      this.held -= group.length;
      dropped += group.length;
      this.groups.delete(other);
    }
    return dropped;
  }
}
