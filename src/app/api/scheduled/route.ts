import { NextResponse } from "next/server";
import { getValidAccessToken, hasScope } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { dueFlows, runFlow } from "@/lib/flows";
import { libraryUpdateDue, markLibraryUpdated } from "@/lib/librarySchedule";
import { getLibrary, getLikedSongs } from "@/lib/playlistIndex";
import { getSession } from "@/lib/session";

// One tick at a time, if the app is open in two windows.
let running = false;

/**
 * Runs what's due: a scheduled library update first, so flows run after it
 * see the fresh library, then scheduled flows. The app calls this every
 * minute while it's open: the Spotify login lives in the browser session, so
 * the server can't run these on its own.
 */
export async function POST() {
  const libraryDue = libraryUpdateDue();
  const due = dueFlows();
  if ((!libraryDue && due.length === 0) || running) return NextResponse.json({ library: false, ran: [] });
  running = true;
  let library = false;
  const ran: { id: number; added: number; removed: number; error?: string }[] = [];
  try {
    const client = new SpotifyClient(await getValidAccessToken());
    if (libraryDue) {
      try {
        await getLibrary(client, "update");
        if (hasScope((await getSession()).scope, "user-library-read")) await getLikedSongs(client, "update");
        markLibraryUpdated();
        library = true;
      } catch (err) {
        console.error("Scheduled library update failed:", err);
      }
    }
    for (const flow of due) {
      try {
        const result = await runFlow(flow, client);
        ran.push({ id: flow.id, added: result.newSongs.length, removed: result.removedSongs.length });
      } catch (err) {
        console.error(`Scheduled run of flow ${flow.id} failed:`, err);
        ran.push({ id: flow.id, added: 0, removed: 0, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch {
    // Not logged in: nothing to do until someone is.
  } finally {
    running = false;
  }
  return NextResponse.json({ library, ran });
}
