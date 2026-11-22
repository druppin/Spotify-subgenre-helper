import { NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";
import { prefetchContexts } from "@/lib/prefetch";

// Long enough for a few songs (MusicBrainz allows one request a second),
// short enough that the page's next call notices a switch turned off.
const BUDGET_MS = 20_000;

/** Saves metadata for a few more library songs in the background. See prefetch.ts. */
export async function POST() {
  try {
    const client = new SpotifyClient(await getValidAccessToken());
    return NextResponse.json(await prefetchContexts(client, BUDGET_MS));
  } catch (err) {
    return spotifyErrorResponse(err, "POST /api/prefetch");
  }
}
