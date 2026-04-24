import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GRAB_ORIGIN = "https://maps.grab.com";
const PROXY_PREFIX = "/api/grabmaps";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "content-encoding",
  "host",
]);

function rid() {
  return Math.random().toString(36).slice(2, 8);
}

function rewriteStyleUrls<T>(value: T, origin: string): T {
  if (typeof value === "string") {
    if (value.startsWith(GRAB_ORIGIN)) {
      return (origin + PROXY_PREFIX + value.slice(GRAB_ORIGIN.length)) as T;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v) => rewriteStyleUrls(v, origin)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = rewriteStyleUrls(v, origin);
    }
    return out as T;
  }
  return value;
}

async function proxy(req: NextRequest, pathSegments: string[]) {
  const id = rid();
  const apiKey = process.env.GRABMAPS_API_KEY;
  if (!apiKey) {
    console.error(`[${id}] GRABMAPS_API_KEY not set`);
    return NextResponse.json(
      { error: { code: "CONFIG_MISSING_KEY", message: "GRABMAPS_API_KEY is not set" } },
      { status: 500 }
    );
  }

  const rawPath = pathSegments.join("/");
  // Normalize: every upstream path on maps.grab.com lives under /api/*.
  // Tolerate both "/api/..." and "/..." coming from the SDK so that if the
  // SDK ever strips "/api/" from style URLs, we still forward to a valid path.
  const upstreamPath =
    rawPath.startsWith("api/") || rawPath === "api" || rawPath.startsWith("developer/")
      ? "/" + rawPath
      : "/api/" + rawPath;
  const url = new URL(GRAB_ORIGIN + upstreamPath);
  req.nextUrl.searchParams.forEach((v, k) => url.searchParams.append(k, v));

  const outHeaders = new Headers();
  req.headers.forEach((v, k) => {
    if (!HOP_BY_HOP.has(k.toLowerCase())) outHeaders.set(k, v);
  });
  outHeaders.set("Authorization", `Bearer ${apiKey}`);
  outHeaders.delete("cookie");

  const init: RequestInit = {
    method: req.method,
    headers: outHeaders,
    redirect: "follow",
  };
  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = await req.arrayBuffer();
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, init);
  } catch (err) {
    console.error(`[${id}] upstream fetch failed for ${url.pathname}`, err);
    return NextResponse.json(
      { error: { code: "UPSTREAM_FETCH_FAILED", message: "GrabMaps upstream unreachable" } },
      { status: 502 }
    );
  }

  const resHeaders = new Headers();
  upstream.headers.forEach((v, k) => {
    if (!HOP_BY_HOP.has(k.toLowerCase())) resHeaders.set(k, v);
  });

  const isStyleJson =
    upstreamPath === "/api/style.json" ||
    (upstreamPath.startsWith("/api/style") && upstreamPath.endsWith(".json"));
  const contentType = upstream.headers.get("content-type") ?? "";

  if (isStyleJson && contentType.includes("application/json") && upstream.ok) {
    const originHeader = req.headers.get("x-forwarded-proto") && req.headers.get("host")
      ? `${req.headers.get("x-forwarded-proto")}://${req.headers.get("host")}`
      : req.nextUrl.origin;
    try {
      const style = await upstream.json();
      const rewritten = rewriteStyleUrls(style, originHeader);
      console.log(`[${id}] proxied style.json (rewritten)`);
      resHeaders.delete("content-length");
      return NextResponse.json(rewritten, { status: upstream.status, headers: resHeaders });
    } catch (err) {
      console.error(`[${id}] style.json rewrite failed`, err);
      return NextResponse.json(
        { error: { code: "STYLE_REWRITE_FAILED", message: "Could not rewrite style.json" } },
        { status: 502 }
      );
    }
  }

  const isTile =
    upstreamPath.includes("/tiles/") || upstreamPath.endsWith(".pbf");
  if (isTile) {
    console.log(
      `[${id}] tile upstream=${url.toString()} status=${upstream.status} ct=${contentType || "-"}`
    );
  } else {
    console.log(`[${id}] proxied ${req.method} ${upstreamPath} -> ${upstream.status}`);
  }
  return new NextResponse(upstream.body, { status: upstream.status, headers: resHeaders });
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}
export async function HEAD(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}
