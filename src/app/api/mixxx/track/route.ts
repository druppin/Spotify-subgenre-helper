import { NextRequest, NextResponse } from "next/server";
import { checkLocalRequest } from "@/lib/localRequest";
import { mixxxTracks } from "@/lib/mixxx";
import { getSetting } from "@/lib/settings";

// GET ?spotifyId=&artist=&title= : the user's Mixxx tracks for a song (see mixxx.ts).
// Local only: the answer holds file paths.
export async function GET(request: NextRequest) {
  const denied = checkLocalRequest(request);
  if (denied) return denied;
  const python = getSetting("CRATEKEEPER_PYTHON");
  if (!python) return NextResponse.json({ error: "Set Cratekeeper's Python in Settings first." }, { status: 400 });
  const params = new URL(request.url).searchParams;
  try {
    const tracks = await mixxxTracks(python, {
      spotifyId: params.get("spotifyId") ?? undefined,
      artist: params.get("artist") ?? undefined,
      title: params.get("title") ?? undefined,
    });
    return NextResponse.json({ tracks });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't ask Cratekeeper: ${e instanceof Error ? e.message : e}` }, { status: 502 });
  }
}
