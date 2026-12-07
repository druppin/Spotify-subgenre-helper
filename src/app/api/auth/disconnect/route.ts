import { readdirSync, rmSync } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { forgetCaches } from "@/lib/cache";
import { sql, transaction } from "@/lib/db";
import { getSession } from "@/lib/session";
import { profileDataDir } from "@/lib/settings";

// Everything built from the Spotify account, children before the tables
// they point at. Kept: the music folder scan (local_files, track_audio:
// its Spotify IDs come from tags in the user's own files), Prompt Lab
// prompts and the live prompt (lab_prompts, lab_state), API keys and
// done_once.
const SPOTIFY_TABLES = [
  "track_chat_messages",
  "track_genre_tags",
  "track_genres",
  "tag_snapshots",
  "flow_added",
  "flow_sources",
  "flows",
  "place_tracks",
  "places",
  "release_tracks",
  "artist_releases",
  "artists",
  "lastfm_plays",
  "tracks",
  "lab_results",
  "lab_runs",
  "lab_contexts",
  "lab_truths",
  "lab_tracks",
];

// Files that aren't built from the account. Every other file in the
// profile's folder is a cache of Spotify data or of lookups made with it.
// server.log is the desktop app's, held open (Windows won't delete it).
const KEEP_FILES = new Set(["settings.json", "server.log", "library.db", "library.db-wal", "library.db-shm"]);

/**
 * Logs out and deletes what the app built from the Spotify account in the
 * profile in use, as Spotify's Developer Policy (I.2) asks on disconnect.
 */
export async function POST() {
  const session = await getSession();
  session.destroy();
  transaction(() => {
    for (const table of SPOTIFY_TABLES) sql(`DELETE FROM ${table}`).run();
  });
  // Deleted rows linger in free pages and the write-ahead log until these.
  sql("VACUUM").run();
  sql("PRAGMA wal_checkpoint(TRUNCATE)").run();
  forgetCaches();
  const dir = profileDataDir();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && !KEEP_FILES.has(entry.name)) rmSync(path.join(dir, entry.name), { force: true });
  }
  return NextResponse.json({ ok: true });
}
