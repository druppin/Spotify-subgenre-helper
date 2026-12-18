import { NextRequest, NextResponse } from "next/server";
import { getSoundsLikePlaylists, setSoundsLikeExcluded } from "@/lib/localAudio";

export async function GET() {
  return NextResponse.json({ playlists: getSoundsLikePlaylists() });
}

/** Body: { id, excluded } — turns a playlist off (or back on) as a "Sounds like" candidate. */
export async function PUT(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  if (typeof body.id !== "string" || typeof body.excluded !== "boolean") {
    return NextResponse.json({ error: "Send { id, excluded }." }, { status: 400 });
  }
  if (!setSoundsLikeExcluded(body.id, body.excluded)) {
    return NextResponse.json({ error: "No such playlist." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
