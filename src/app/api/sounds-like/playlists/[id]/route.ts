import { NextRequest, NextResponse } from "next/server";
import { getSoundsLikePlaylistDetail } from "@/lib/localAudio";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const detail = getSoundsLikePlaylistDetail(id);
  if (!detail) return NextResponse.json({ error: "No such playlist." }, { status: 404 });
  return NextResponse.json(detail);
}
