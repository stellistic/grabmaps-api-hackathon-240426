import { NextResponse } from "next/server";
import { getPostsForPlace } from "@/lib/data-source";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return NextResponse.json({ posts: getPostsForPlace(id) });
}
