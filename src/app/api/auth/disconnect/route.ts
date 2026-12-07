import { readdirSync, rmSync } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { forgetCaches } from "@/lib/cache";
import { closeDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { profileDataDir } from "@/lib/settings";

/**
 * Logs out and deletes everything the app built from the Spotify account in
 * the profile in use: the library database (songs, playlists, tags, chats,
 * flows, API keys) and every cache file. Spotify's Developer Policy asks for
 * this on disconnect. Settings, the shared sound model (a folder) and the
 * desktop app's server.log (held open, so Windows won't delete it) stay.
 */
const KEEP = new Set(["settings.json", "server.log"]);

export async function POST() {
  const session = await getSession();
  session.destroy();
  closeDb();
  forgetCaches();
  const dir = profileDataDir();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && !KEEP.has(entry.name)) rmSync(path.join(dir, entry.name), { force: true });
  }
  return NextResponse.json({ ok: true });
}
