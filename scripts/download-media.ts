#!/usr/bin/env -S tsx
// Stage 5 (UI-scoped) — download cover images for the posts the UI actually
// renders (top 3 per place, mirroring lib/data-source.ts).
//
// Input:  data/posts.enriched.json + data/places.grabmaps.json
// Output: data/posts.media.json + files under public/images/{platform}/{sourcePostId}/
//
// Usage:
//   tsx scripts/download-media.ts               # idempotent; skips prior successes
//   FORCE=1 tsx scripts/download-media.ts       # re-download everything
//   MEDIA_CONCURRENCY=10 tsx scripts/download-media.ts

import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { env, loadEnv } from "./_lib/env.js";
import { dataPath, ensureDir, readJson, writeJsonAtomic } from "./_lib/io.js";

type Platform = "xhs" | "tiktok" | "ig";

interface PipelineEnrichment {
  socialProofSnippet?: string;
  praisedItems?: string[];
  sentiment?: "positive" | "mixed" | "negative";
  translationEn?: string;
  placeConfidence?: number;
  negativeSignals?: string[];
  model?: string;
  enrichedAt?: string;
  skipReason?: string;
}

interface PipelinePost {
  id: string;
  platform: Platform;
  sourcePostId: string;
  placeIdHint?: string;
  authorHandle?: string;
  title?: string;
  description?: string;
  language?: string;
  postUrl?: string;
  imageUrls?: string[];
  postLocation?: { lat?: number; lng?: number; name?: string };
  // raw is present in posts.enriched.json but dropped from posts.media.json
  // to keep the output file small.
  raw?: unknown;
  enrichment?: PipelineEnrichment;
}

interface PipelinePlace {
  id: string;
  name: string;
}

type MediaStatus = "downloaded" | "expired" | "failed";

interface MediaPost extends Omit<PipelinePost, "raw"> {
  localImagePaths: string[];
  mediaStatus: MediaStatus;
  mediaNote?: string;
  mediaDownloadedAt?: string;
}

const INPUT_POSTS = dataPath("posts.enriched.json");
const INPUT_PLACES = dataPath("places.grabmaps.json");
const OUTPUT_FILE = dataPath("posts.media.json");
const PUBLIC_IMAGES_DIR = resolve(process.cwd(), "public", "images");

const FORCE = env("FORCE") === "1";
const CONCURRENCY = Math.max(1, Number(env("MEDIA_CONCURRENCY") ?? 6));
const FETCH_TIMEOUT_MS = 8000;
const BATCH_WRITE_EVERY = 8;
const TOP_N_PER_PLACE = 3;

// Mirror of lib/data-source.ts's selection: posts with imageUrls > 0,
// bucketed by placeIdHint, sorted by enrichment.placeConfidence desc,
// top 3 per place, only for places that exist in places.grabmaps.json.
function selectTopPostsPerPlace(
  places: PipelinePlace[],
  posts: PipelinePost[],
): PipelinePost[] {
  const placeIds = new Set(places.map((p) => p.id));
  const buckets = new Map<string, PipelinePost[]>();
  for (const post of posts) {
    if (!post.placeIdHint || !placeIds.has(post.placeIdHint)) continue;
    if (!post.imageUrls || post.imageUrls.length === 0) continue;
    const list = buckets.get(post.placeIdHint);
    if (list) list.push(post);
    else buckets.set(post.placeIdHint, [post]);
  }
  const selected: PipelinePost[] = [];
  for (const list of buckets.values()) {
    list.sort(
      (a, b) =>
        (b.enrichment?.placeConfidence ?? 0) -
        (a.enrichment?.placeConfidence ?? 0),
    );
    for (const post of list.slice(0, TOP_N_PER_PLACE)) selected.push(post);
  }
  return selected;
}

function extFromContentType(ct: string): "webp" | "jpg" | "png" | null {
  const lower = ct.toLowerCase();
  if (lower.includes("image/webp")) return "webp";
  if (lower.includes("image/jpeg") || lower.includes("image/jpg")) return "jpg";
  if (lower.includes("image/png")) return "png";
  return null;
}

// Social IDs are usually numeric-only, but don't trust them near the
// filesystem — lock the set of characters we'll put in a path segment.
function safePathSegment(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

// Convert a stored path (new or legacy) to its on-disk absolute path so we
// can verify the file still exists for idempotency.
function diskPathFor(storedPath: string): string {
  if (storedPath.startsWith("/")) {
    // Web path: "/images/..." → "<cwd>/public/images/..."
    return resolve(process.cwd(), "public" + storedPath);
  }
  // Legacy project-relative path: "public/images/..." → "<cwd>/public/images/..."
  return resolve(process.cwd(), storedPath);
}

// Migrate a legacy project-relative path to the new web path so re-used
// entries carry the UI-ready shape.
function toWebPath(storedPath: string): string {
  if (storedPath.startsWith("/")) return storedPath;
  if (storedPath.startsWith("public/")) return "/" + storedPath.slice("public/".length);
  return storedPath;
}

function stripRaw(post: PipelinePost): Omit<PipelinePost, "raw"> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { raw: _raw, ...rest } = post;
  return rest;
}

interface AttemptOutcome {
  status: "downloaded" | "expired" | "failed";
  note?: string;
  relPath?: string;
}

async function tryOneUrl(
  post: PipelinePost,
  url: string,
): Promise<AttemptOutcome> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "failed",
      note: msg.includes("abort") || msg.includes("timeout")
        ? `timeout after ${FETCH_TIMEOUT_MS}ms`
        : `network: ${msg.slice(0, 80)}`,
    };
  }

  if (res.status === 403 || res.status === 404 || res.status === 410) {
    return { status: "expired", note: `http ${res.status}` };
  }
  if (!res.ok) {
    return { status: "failed", note: `http ${res.status}` };
  }

  const ct = res.headers.get("content-type") ?? "";
  const ext = extFromContentType(ct);
  if (!ext) {
    return {
      status: "failed",
      note: `unexpected content-type: ${ct.slice(0, 40) || "(none)"}`,
    };
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) {
    return { status: "failed", note: "empty body" };
  }

  const safeId = safePathSegment(post.sourcePostId);
  const webPath = `/images/${post.platform}/${safeId}/cover.${ext}`;
  const absPath = resolve(process.cwd(), "public" + webPath);
  await ensureDir(dirname(absPath));
  await writeFile(absPath, bytes);
  return { status: "downloaded", relPath: webPath };
}

async function downloadOne(post: PipelinePost): Promise<MediaPost> {
  const base = stripRaw(post);
  const urls = post.imageUrls ?? [];
  let lastStatus: "expired" | "failed" = "failed";
  let lastNote: string | undefined;

  for (const url of urls) {
    const outcome = await tryOneUrl(post, url);
    if (outcome.status === "downloaded") {
      return {
        ...base,
        localImagePaths: [outcome.relPath!],
        mediaStatus: "downloaded",
        mediaDownloadedAt: new Date().toISOString(),
      };
    }
    lastStatus = outcome.status;
    lastNote = outcome.note;
  }

  return {
    ...base,
    localImagePaths: [],
    mediaStatus: lastStatus,
    mediaNote: urls.length > 1
      ? `${lastNote} (tried ${urls.length} urls)`
      : lastNote,
  };
}

// Simple async worker pool — N in-flight downloads, flushing the output file
// every BATCH_WRITE_EVERY completions so a crash can't lose progress.
async function runPool(
  posts: PipelinePost[],
  priorResults: MediaPost[],
): Promise<MediaPost[]> {
  const results: MediaPost[] = [...priorResults];
  let nextIndex = 0;
  let completed = 0;
  let lastFlushed = 0;

  async function worker(): Promise<void> {
    while (true) {
      const i = nextIndex++;
      if (i >= posts.length) return;
      const post = posts[i];
      try {
        const media = await downloadOne(post);
        results.push(media);
      } catch (err) {
        // downloadOne is defensive; this is a belt-and-suspenders for a
        // truly unexpected exception (e.g. disk full).
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          ...stripRaw(post),
          localImagePaths: [],
          mediaStatus: "failed",
          mediaNote: `unexpected: ${msg.slice(0, 120)}`,
        });
      }
      completed++;
      if (completed - lastFlushed >= BATCH_WRITE_EVERY) {
        lastFlushed = completed;
        await writeJsonAtomic(OUTPUT_FILE, results);
        console.log(
          "[media] progress %d/%d — flushed",
          completed,
          posts.length,
        );
      }
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, posts.length) }, worker);
  await Promise.all(workers);
  return results;
}

async function main(): Promise<void> {
  loadEnv();

  const places = await readJson<PipelinePlace[]>(INPUT_PLACES, []);
  const posts = await readJson<PipelinePost[]>(INPUT_POSTS, []);
  if (places.length === 0) throw new Error(`${INPUT_PLACES} is empty or missing`);
  if (posts.length === 0) throw new Error(`${INPUT_POSTS} is empty or missing`);

  const prior = await readJson<MediaPost[]>(OUTPUT_FILE, []);
  const priorById = new Map<string, MediaPost>(prior.map((p) => [p.id, p]));

  const selected = selectTopPostsPerPlace(places, posts);
  const placeCount = new Set(selected.map((p) => p.placeIdHint)).size;
  console.log(
    "[media] selected %d posts across %d places (top %d per place)",
    selected.length,
    placeCount,
    TOP_N_PER_PLACE,
  );

  // Partition: reuse prior downloads whose files are still on disk; queue the rest.
  const reused: MediaPost[] = [];
  const toDownload: PipelinePost[] = [];
  for (const post of selected) {
    const prev = priorById.get(post.id);
    const filesExist =
      !!prev &&
      prev.mediaStatus === "downloaded" &&
      prev.localImagePaths.length > 0 &&
      prev.localImagePaths.every((p) => existsSync(diskPathFor(p)));
    if (!FORCE && filesExist && prev) {
      // Migrate legacy project-relative paths to UI-ready web paths on reuse
      // so the output is consistent after the format change.
      reused.push({
        ...prev,
        localImagePaths: prev.localImagePaths.map(toWebPath),
      });
    } else {
      toDownload.push(post);
    }
  }

  console.log(
    "[media] reusing %d prior downloads, downloading %d new (concurrency=%d)",
    reused.length,
    toDownload.length,
    CONCURRENCY,
  );

  await ensureDir(PUBLIC_IMAGES_DIR);

  const all = await runPool(toDownload, reused);

  // Deterministic ordering: sort by id so successive runs produce stable diffs.
  all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  await writeJsonAtomic(OUTPUT_FILE, all);

  let downloaded = 0;
  let expired = 0;
  let failed = 0;
  for (const m of all) {
    if (m.mediaStatus === "downloaded") downloaded++;
    else if (m.mediaStatus === "expired") expired++;
    else failed++;
  }
  console.log(
    "[media] done — downloaded=%d expired=%d failed=%d reused=%d total=%d",
    downloaded - reused.length,
    expired,
    failed,
    reused.length,
    all.length,
  );
  console.log("[media] wrote data/posts.media.json");
}

main().catch((err) => {
  console.error("[media] FATAL:", err);
  process.exit(1);
});
