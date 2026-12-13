import { NextRequest, NextResponse } from "next/server";
import { cleanSchedule } from "@/lib/flowSchedule";
import { getLibrarySchedule, setLibrarySchedule } from "@/lib/librarySchedule";

export async function GET() {
  return NextResponse.json({ schedule: getLibrarySchedule() });
}

/** Body: { schedule } (null for none). */
export async function PUT(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  setLibrarySchedule(cleanSchedule(body.schedule));
  return NextResponse.json({ schedule: getLibrarySchedule() });
}
