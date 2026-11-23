import { NextRequest, NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";
import { getReleaseSongs, hasRelease, lookUpReleasePlays } from "@/lib/artists";
import { hasLastfmKey } from "@/lib/lastfm";

/** Looks up Last.fm play counts for the release's songs, then returns the songs with gems marked. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!hasRelease(id)) return NextResponse.json({ error: "Open the release's artist first." }, { status: 404 });
  if (!hasLastfmKey()) {
    return NextResponse.json({ error: "Add a Last.fm API key in Settings to look up play counts." }, { status: 400 });
  }
  try {
    await lookUpReleasePlays(id);
    const spotify = new SpotifyClient(await getValidAccessToken());
    return NextResponse.json({ songs: await getReleaseSongs(spotify, id) });
  } catch (err) {
    return spotifyErrorResponse(err, "POST /api/releases/[id]/plays");
  }
}
