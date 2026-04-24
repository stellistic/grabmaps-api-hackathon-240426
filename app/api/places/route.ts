import { NextResponse } from "next/server";
import { getAllPlaces } from "@/lib/data-source";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ places: getAllPlaces() });
}
