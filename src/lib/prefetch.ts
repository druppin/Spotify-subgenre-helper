import { sql } from "@/lib/db";
import { buildTrackContext, contextBuildsInFlight, hasSavedContext } from "@/lib/context";
import type { SpotifyClient } from "@/lib/spotify/client";

/*
 * Background metadata: while the app is open and nothing else is looking
 * songs up, saves the context (Last.fm, MusicBrainz, audio, label) of
 * library songs that don't have one yet, so generating their genres later
 * skips the slow part. Songs without genres go first. Only songs whose
 * Spotify details are saved, so it never sends Spotify a request.
 */

// Songs whose lookup failed since the server started: not retried until a
// restart, so one bad song can't be looked up over and over.
const failed = new Set<string>();
let running = false;

/** Library songs, untagged first. */
function librarySongs(): string[] {
  const rows = sql(
    `SELECT t.id FROM tracks t
     WHERE t.complete = 1 AND t.uri LIKE 'spotify:track:%'
       AND EXISTS (SELECT 1 FROM place_tracks pt WHERE pt.track_uri = t.uri)
     ORDER BY EXISTS (SELECT 1 FROM track_genres g WHERE g.track_id = t.id)`
  ).all() as { id: string }[];
  return rows.map((r) => r.id);
}

export interface PrefetchResult {
  fetched: number;
  // Songs still to look up (-1 when another prefetch is already running).
  remaining: number;
  // Stopped (or didn't start) because something else is looking songs up.
  busy: boolean;
}

/** Looks songs up one at a time until budgetMs runs out, or something else starts looking songs up. */
export async function prefetchContexts(spotify: SpotifyClient, budgetMs: number): Promise<PrefetchResult> {
  if (running) return { fetched: 0, remaining: -1, busy: true };
  running = true;
  try {
    const todo: string[] = [];
    for (const id of librarySongs()) if (!failed.has(id) && !(await hasSavedContext(id))) todo.push(id);
    const deadline = Date.now() + budgetMs;
    let fetched = 0;
    for (const id of todo) {
      if (contextBuildsInFlight() > 0) return { fetched, remaining: todo.length - fetched, busy: true };
      if (Date.now() >= deadline) break;
      try {
        const { lookupFailed } = await buildTrackContext(id, spotify);
        if (lookupFailed) failed.add(id);
      } catch {
        failed.add(id);
      }
      fetched++;
    }
    return { fetched, remaining: todo.length - fetched, busy: false };
  } finally {
    running = false;
  }
}
