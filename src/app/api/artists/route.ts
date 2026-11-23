import { NextRequest, NextResponse } from "next/server";
import { addArtist, listArtists, removeArtist } from "@/lib/artists";
import { hasLastfmKey } from "@/lib/lastfm";
import { getValidAccessToken } from "@/lib/spotify/auth";
import { SpotifyClient } from "@/lib/spotify/client";
import { spotifyErrorResponse } from "@/lib/spotify/routeError";

/** The saved artists, and whether play counts can be looked up. */
export async function GET() {
  return NextResponse.json({ artists: listArtists(), lastfm: hasLastfmKey() });
}

/**
 * Body: { id, name, image? }, from an artist search result; or { trackId,
 * name, artistId? } for an artist credited on a song (the sorter only knows
 * names; the player knows the ids of the song it's playing).
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  if (typeof body.trackId === "string" && typeof body.name === "string") {
    try {
      const found = await new SpotifyClient(await getValidAccessToken()).findTrackArtist(
        body.trackId,
        body.name,
        typeof body.artistId === "string" && /^[A-Za-z0-9]+$/.test(body.artistId) ? body.artistId : undefined
      );
      if (!found) return NextResponse.json({ error: `${body.name} isn't credited on that song.` }, { status: 404 });
      addArtist({ id: found.id, name: found.name, image: found.images[0]?.url ?? null });
      return NextResponse.json({ artists: listArtists() });
    } catch (err) {
      return spotifyErrorResponse(err, "POST /api/artists");
    }
  }
  const { id, name, image } = body;
  if (typeof id !== "string" || !id || typeof name !== "string" || !name) {
    return NextResponse.json({ error: "id and name are required" }, { status: 400 });
  }
  addArtist({ id, name, image: typeof image === "string" ? image : null });
  return NextResponse.json({ artists: listArtists() });
}

/** ?id= the artist to take off the list. */
export async function DELETE(request: NextRequest) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  removeArtist(id);
  return NextResponse.json({ artists: listArtists() });
}
