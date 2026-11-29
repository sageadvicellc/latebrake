/**
 * The window of a record that fits. A trace has room for so many bytes of facts, so many bytes of text, and so many events, and the store has room for so many bytes in all. A record that brings more is not refused: the newest of
 * what is new is kept, and the rest is counted.
 *
 * Only the items that are `fresh` use room: a call or a tool call that is not yet in the trace. The others are kept for nothing (a copy of a stored call is an update, and the store reserves the room of an update before it
 * calls this). The cost of an item is a function, so that the text of an item is made (redacted and cut) only when the window reaches it, and an item that is never reached costs nothing. Room goes in this order:
 * 1. the fresh tool calls of a call that is stored, newest first;
 * 2. the fresh calls, newest first, each with its own fresh tool calls, until a call does not fit. That call and every call before it are left out, so the calls that are kept are the newest ones, one after another.
 *    The newest fresh call is always kept when its own cost fits, with as many of its newest tool calls as fit;
 * 3. the fresh tool calls of no call, newest first.
 */
export interface Cost {
  /** Bytes of the line of facts. */
  readonly facts: number;
  /** Bytes of the lines of text. */
  readonly text: number;
}

export interface WindowItem {
  readonly fresh: boolean;
  readonly cost: () => Cost;
}

export interface WindowCall extends WindowItem {
  readonly key: string;
}

export interface WindowTool extends WindowItem {
  readonly call: string | null;
}

export interface Room {
  /** Bytes that the file of facts of the trace has left. */
  readonly facts: number;
  /** Bytes that the file of text of the trace has left. */
  readonly text: number;
  /** Bytes that the store has left, for facts and text together. */
  readonly store: number;
  /** Events that the trace may still hold. */
  readonly events: number;
  /** Called once, when the store runs out of room: more room that retention would free. */
  readonly more?: () => number;
}

export function fitWindow(calls: readonly WindowCall[], tools: readonly WindowTool[], room: Room): { readonly calls: boolean[]; readonly tools: boolean[] } {
  const keepCalls = calls.map(item => !item.fresh);
  const keepTools = tools.map(item => !item.fresh);
  const callCosts = new Map<number, Cost>(), toolCosts = new Map<number, Cost>();
  const costOfCall = (index: number): Cost => { let cost = callCosts.get(index); if (cost === undefined) { cost = (calls[index] as WindowCall).cost(); callCosts.set(index, cost); } return cost; };
  const costOfTool = (index: number): Cost => { let cost = toolCosts.get(index); if (cost === undefined) { cost = (tools[index] as WindowTool).cost(); toolCosts.set(index, cost); } return cost; };
  const freshKeys = new Set<string>();
  for (const item of calls) if (item.fresh) freshKeys.add(item.key);
  const own = new Map<string, number[]>();
  const stored: number[] = [], loose: number[] = [];
  tools.forEach((item, index) => {
    if (!item.fresh) return;
    if (item.call === null) loose.push(index);
    else if (freshKeys.has(item.call)) { const list = own.get(item.call); if (list === undefined) own.set(item.call, [index]); else list.push(index); }
    else stored.push(index);
  });
  let facts = room.facts, text = room.text, store = room.store, slots = room.events, more = room.more;
  const fits = (need: Cost, count: number): boolean => {
    if (need.facts > facts || need.text > text || slots < count) return false;
    if (need.facts + need.text > store && more !== undefined) { store += more(); more = undefined; }
    return need.facts + need.text <= store;
  };
  const spend = (need: Cost, count: number): void => { facts -= need.facts; text -= need.text; store -= need.facts + need.text; slots -= count; };
  const take = (index: number): boolean => {
    const need = costOfTool(index);
    if (!fits(need, 1)) return false;
    spend(need, 1);
    keepTools[index] = true;
    return true;
  };
  for (let at = stored.length - 1; at >= 0; at -= 1) if (!take(stored[at] as number)) break;
  const taken = new Set<string>();
  let any = false;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const item = calls[index] as WindowCall;
    if (!item.fresh) continue;
    const mine = taken.has(item.key) ? [] : own.get(item.key) ?? [];
    const first = costOfCall(index);
    let need: Cost = first;
    for (const at of mine) { const cost = costOfTool(at); need = { facts: need.facts + cost.facts, text: need.text + cost.text }; if (need.facts > facts || need.text > text) break; }
    if (fits(need, 1 + mine.length)) {
      keepCalls[index] = true;
      for (const at of mine) keepTools[at] = true;
      taken.add(item.key);
      spend(need, 1 + mine.length);
      any = true;
      continue;
    }
    // The newest call is kept when its own cost fits, with the newest of its tool calls that fit. Any other call that does not fit ends the window.
    if (!any && fits(first, 1)) {
      keepCalls[index] = true;
      taken.add(item.key);
      spend(first, 1);
      for (let at = mine.length - 1; at >= 0; at -= 1) if (!take(mine[at] as number)) break;
    }
    break;
  }
  for (let at = loose.length - 1; at >= 0; at -= 1) if (!take(loose[at] as number)) break;
  return { calls: keepCalls, tools: keepTools };
}
