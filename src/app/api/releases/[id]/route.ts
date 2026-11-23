import { NextRequest, NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";
import { getReleaseSongs, hasRelease } from "@/lib/artists";

/** A saved artist's release's songs. Marks the release seen. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!hasRelease(id)) return NextResponse.json({ error: "Open the release's artist first." }, { status: 404 });
  try {
    const spotify = new SpotifyClient(await getValidAccessToken());
    return NextResponse.json({ songs: await getReleaseSongs(spotify, id) });
  } catch (err) {
    return spotifyErrorResponse(err, "GET /api/releases/[id]");
  }
}
