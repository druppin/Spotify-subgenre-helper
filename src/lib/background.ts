import { AsyncLocalStorage } from "node:async_hooks";

/*
 * Lets background work (prefetch.ts) get out of the way of what the user is
 * doing now. Throttled lookup queues (MusicBrainz, Deezer) are shared and
 * first-come-first-served, so without this a played song's lookups wait
 * behind everything prefetch has already queued.
 */
const background = new AsyncLocalStorage<true>();
let foreground = 0;
let yielded = false;

/** Runs fn as background work. */
export const runInBackground = <T>(fn: () => Promise<T>) => background.run(true, fn);

/** Counts fn as foreground work while it runs; background work yields to it. */
export async function inForeground<T>(fn: () => Promise<T>): Promise<T> {
  if (background.getStore()) return fn();
  foreground++;
  try {
    return await fn();
  } finally {
    foreground--;
  }
}

export const isBackground = () => background.getStore() === true;

export const foregroundInFlight = () => foreground;

/** True when the caller is background work and something in the foreground is waiting: skip the request. */
export function shouldYield(): boolean {
  const y = background.getStore() === true && foreground > 0;
  if (y) yielded = true;
  return y;
}

/** Whether background work skipped a request since the last call; resets it. */
export function takeYielded(): boolean {
  const y = yielded;
  yielded = false;
  return y;
}
