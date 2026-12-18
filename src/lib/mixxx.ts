import { execFile } from "child_process";
import { promisify } from "util";

/*
 * What the user's Mixxx library has on a song, asked through Cratekeeper
 * (`python -m cratekeeper_trackinfo`, a Cratekeeper mod), which reads through Cratekeeper.
 * It matches by the SPOTIFY_ID tag cratesync writes into the files, else by
 * artist and title compared loosely. Read-only, so it works while Mixxx runs.
 */

const run = promisify(execFile);

export interface MixxxQuery {
  spotifyId?: string;
  artist?: string;
  title?: string;
}

/** A library track: every non-binary column of Mixxx's `library` row, plus these. */
export interface MixxxTrack {
  matched_by: "spotify_id" | "artist_title";
  id: number;
  artist: string | null;
  title: string | null;
  bpm: number | null;
  key: string | null;
  path: string;
  crates: string[];
  cues: { type: number; position: number; length: number; hotcue: number; label: string; color: number }[];
  [column: string]: unknown;
}

/** The command's arguments, or null when the query can't match anything (no ID, and not both names). */
export function trackArgs(q: MixxxQuery): string[] | null {
  const args = ["-m", "cratekeeper_trackinfo"];
  if (q.spotifyId) args.push("--spotify-id", q.spotifyId);
  if (q.artist && q.title) args.push("--artist", q.artist, "--title", q.title);
  return args.length > 2 ? args : null;
}

/** The Mixxx tracks matching the song, asked of the Python Cratekeeper is in; [] when none do. Throws when it can't be run. */
export async function mixxxTracks(python: string, q: MixxxQuery): Promise<MixxxTrack[]> {
  const args = trackArgs(q);
  if (!args) return [];
  // The first lookup reads every file's tags (seconds); later ones are quick.
  const { stdout } = await run(python, args, { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout) as MixxxTrack[];
}
