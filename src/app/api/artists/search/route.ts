import { NextRequest, NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";

/** ?q= artist name. */
export async function GET(request: NextRequest) {
  const q = new URL(request.url).searchParams.get("q")?.trim();
  if (!q) return NextResponse.json({ artists: [] });
  try {
    const found = await new SpotifyClient(await getValidAccessToken()).searchArtists(q);
    return NextResponse.json({
      artists: found.map((a) => ({ id: a.id, name: a.name, image: a.images[0]?.url ?? null })),
    });
  } catch (err) {
    return spotifyErrorResponse(err, "GET /api/artists/search");
  }
}
