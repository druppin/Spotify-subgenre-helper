import { NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { dueFlows, runFlow } from "@/lib/flows";

// One tick at a time, if the app is open in two windows.
let running = false;

/**
 * Runs the flows whose schedule says they're due. The app calls this every
 * minute while it's open: the Spotify login lives in the browser session, so
 * the server can't run flows on its own.
 */
export async function POST() {
  const due = dueFlows();
  if (due.length === 0 || running) return NextResponse.json({ ran: [] });
  running = true;
  const ran: { id: number; added: number; removed: number; error?: string }[] = [];
  try {
    const client = new SpotifyClient(await getValidAccessToken());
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
  return NextResponse.json({ ran });
}
