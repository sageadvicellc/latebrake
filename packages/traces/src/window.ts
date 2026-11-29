/**
 * The window of a record that fits. A trace has room for so many bytes and so many events. A record that brings more is not refused: the newest of what is new is kept, and the rest is counted.
 *
 * Only the items that are `fresh` use room: a call or a tool call that is not yet in the trace. The others are kept for nothing (a copy of a stored call is an update, and the store reserves the room of an update before it
 * calls this). Room goes in this order:
 * 1. the fresh tool calls of a call that is stored, newest first;
 * 2. the fresh calls, newest first, each with its own fresh tool calls, until a call does not fit. That call and every call before it are left out, so the calls that are kept are the newest ones, one after another.
 *    The newest fresh call is always kept when its own line fits, with as many of its newest tool calls as fit;
 * 3. the fresh tool calls of no call, newest first.
 */
export interface WindowCall {
  readonly key: string;
  readonly bytes: number;
  readonly fresh: boolean;
}

export interface WindowTool {
  readonly call: string | null;
  readonly bytes: number;
  readonly fresh: boolean;
}

export function fitWindow(calls: readonly WindowCall[], tools: readonly WindowTool[], budget: number, events: number): { readonly calls: boolean[]; readonly tools: boolean[] } {
  const keepCalls = calls.map(item => !item.fresh);
  const keepTools = tools.map(item => !item.fresh);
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
  let left = budget, slots = events;
  const take = (index: number): boolean => {
    const size = (tools[index] as WindowTool).bytes;
    if (size > left || slots < 1) return false;
    left -= size;
    slots -= 1;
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
    let need = item.bytes;
    for (const at of mine) need += (tools[at] as WindowTool).bytes;
    if (need <= left && slots >= 1 + mine.length) {
      keepCalls[index] = true;
      for (const at of mine) keepTools[at] = true;
      taken.add(item.key);
      left -= need;
      slots -= 1 + mine.length;
      any = true;
      continue;
    }
    // The newest call is kept when its own line fits, with the newest of its tool calls that fit. Any other call that does not fit ends the window.
    if (!any && item.bytes <= left && slots >= 1) {
      keepCalls[index] = true;
      taken.add(item.key);
      left -= item.bytes;
      slots -= 1;
      for (let at = mine.length - 1; at >= 0; at -= 1) if (!take(mine[at] as number)) break;
    }
    break;
  }
  for (let at = loose.length - 1; at >= 0; at -= 1) if (!take(loose[at] as number)) break;
  return { calls: keepCalls, tools: keepTools };
}
