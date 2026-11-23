import { NextRequest, NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";
import { getReleases, hasArtist } from "@/lib/artists";

/**
 * A saved artist's releases, newest first, as saved. ?refresh=1 loads them
 * from Spotify first; without it nothing is sent to Spotify.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!hasArtist(id)) return NextResponse.json({ error: "That artist isn't in your list." }, { status: 404 });
  const refresh = new URL(request.url).searchParams.get("refresh") === "1";
  try {
    const spotify = refresh ? new SpotifyClient(await getValidAccessToken()) : null;
    return NextResponse.json({ releases: await getReleases(spotify, id) });
  } catch (err) {
    return spotifyErrorResponse(err, "GET /api/artists/[id]/releases");
  }
}
