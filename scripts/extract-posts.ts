#!/usr/bin/env -S tsx
// Stage 3 — parse data/raw-posts.json into data/posts.extracted.json.
//
// Usage:
//   tsx scripts/extract-posts.ts

import { dataPath, readJson, writeJsonAtomic } from "./_lib/io.js";

type Platform = "xhs" | "tiktok" | "ig";

interface RawPostRecord {
  cacheKey: string;
  placeIdHint: string;
  platform: Platform;
  query: string;
  response: unknown;
  fetchedAt: string;
}

interface PostLocation {
  lat?: number;
  lng?: number;
  name?: string;
}

interface ExtractedPost {
  id: string;
  platform: Platform;
  sourcePostId: string;
  placeIdHint: string;
  authorHandle?: string;
  title?: string;
  description?: string;
  language: string;
  postUrl?: string;
  imageUrls: string[];
  postLocation?: PostLocation;
  raw: Record<string, unknown>;
}

function detectLanguage(text: string | undefined): string {
  if (!text) {
    return "en";
  }

  let cjkCount = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if ((codePoint >= 0x3400 && codePoint <= 0x9fff) || (codePoint >= 0xf900 && codePoint <= 0xfaff)) {
      cjkCount++;
    }
  }
  return cjkCount / Math.max(text.length, 1) > 0.2 ? "zh" : "en";
}

function firstLine(text: string | undefined, maxLength = 100): string | undefined {
  if (!text) {
    return undefined;
  }
  const line = text.split(/\r?\n/)[0]?.trim();
  if (!line) {
    return undefined;
  }
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function parseXhs(row: RawPostRecord): ExtractedPost[] {
  const body = asObject(row.response);
  const data = asObject(body?.data);
  const items = Array.isArray(data?.items) ? data.items : [];
  const posts: ExtractedPost[] = [];

  for (const item of items) {
    const note = asObject(asObject(item)?.note);
    const sourcePostId = asString(note?.id);
    if (!note || !sourcePostId) {
      continue;
    }

    const title = asString(note.title);
    const description = asString(note.desc);
    const user = asObject(note.user);
    const xsecToken = asString(note.xsec_token);
    const images = Array.isArray(note.images_list) ? note.images_list : [];
    const imageUrls = images
      .map((image) => asString(asObject(image)?.url))
      .filter((url): url is string => Boolean(url));

    posts.push({
      id: `xhs:${sourcePostId}`,
      platform: "xhs",
      sourcePostId,
      placeIdHint: row.placeIdHint,
      authorHandle: asString(user?.red_id) ? `@${asString(user?.red_id)}` : undefined,
      title,
      description,
      language: detectLanguage([title, description].filter(Boolean).join(" ")),
      postUrl: xsecToken
        ? `https://www.xiaohongshu.com/explore/${sourcePostId}?xsec_token=${encodeURIComponent(xsecToken)}`
        : `https://www.xiaohongshu.com/explore/${sourcePostId}`,
      imageUrls,
      raw: note,
    });
  }

  return posts;
}

function parseTikTok(row: RawPostRecord): ExtractedPost[] {
  const body = asObject(row.response);
  const data = asObject(body?.data);
  const items = Array.isArray(data?.search_item_list) ? data.search_item_list : [];
  const posts: ExtractedPost[] = [];

  for (const item of items) {
    const aweme = asObject(asObject(item)?.aweme_info);
    const sourcePostId = asString(aweme?.aweme_id);
    if (!aweme || !sourcePostId) {
      continue;
    }

    const description = asString(aweme.desc);
    const author = asObject(aweme.author);
    const video = asObject(aweme.video);
    const cover = asObject(video?.cover);
    const coverUrls = Array.isArray(cover?.url_list) ? cover.url_list : [];
    const imageUrls = coverUrls.map(asString).filter((url): url is string => Boolean(url));

    let postLocation: PostLocation | undefined;
    const anchors = Array.isArray(aweme.anchors) ? aweme.anchors : [];
    const anchor = asObject(anchors[0]);
    const extra = asString(anchor?.extra);
    if (extra) {
      try {
        const parsed = asObject(JSON.parse(extra));
        const lat = asNumber(parsed?.Latitude ?? parsed?.latitude ?? parsed?.Lat ?? parsed?.lat);
        const lng = asNumber(parsed?.Longitude ?? parsed?.longitude ?? parsed?.Lng ?? parsed?.lng);
        const name = asString(parsed?.Name ?? parsed?.name);
        if (lat !== undefined && lng !== undefined) {
          postLocation = { lat, lng, name };
        } else if (name) {
          postLocation = { lat: NaN, lng: NaN, name };
        }
      } catch {
        // Ignore malformed anchor payloads.
      }
    }

    posts.push({
      id: `tiktok:${sourcePostId}`,
      platform: "tiktok",
      sourcePostId,
      placeIdHint: row.placeIdHint,
      authorHandle: asString(author?.unique_id)
        ? `@${asString(author?.unique_id)}`
        : asString(author?.username)
          ? `@${asString(author?.username)}`
          : undefined,
      title: firstLine(description),
      description,
      language: detectLanguage(description),
      postUrl: asString(aweme.share_url) ?? `https://www.tiktok.com/video/${sourcePostId}`,
      imageUrls,
      postLocation:
        postLocation && (postLocation.name || postLocation.lat !== undefined || postLocation.lng !== undefined)
          ? postLocation
          : undefined,
      raw: aweme,
    });
  }

  return posts;
}

function parseInstagram(row: RawPostRecord): ExtractedPost[] {
  const body = asObject(row.response);
  const data = asObject(body?.data);
  const nested = asObject(data?.data);
  const items = Array.isArray(nested?.items) ? nested.items : [];
  const posts: ExtractedPost[] = [];

  for (const item of items) {
    const reel = asObject(item);
    const sourcePostId = asString(reel?.id) ?? asString(reel?.pk);
    if (!reel || !sourcePostId) {
      continue;
    }

    const caption = asObject(reel.caption);
    const description = asString(caption?.text);
    const user = asObject(reel.user);
    const location = asObject(reel.location);
    const lat = asNumber(location?.lat ?? reel.lat);
    const lng = asNumber(location?.lng ?? reel.lng);
    const locationName = asString(location?.name);
    const thumbnailUrl = asString(reel.thumbnail_url);
    const imageVersions = asObject(reel.image_versions);
    const additionalItems = asObject(imageVersions?.additional_items);
    const firstFrame = asObject(additionalItems?.first_frame);
    const fallbackImage = asString(firstFrame?.url);
    const imageUrls = [thumbnailUrl, fallbackImage].filter((url): url is string => Boolean(url));
    const code = asString(reel.code);

    posts.push({
      id: `ig:${sourcePostId}`,
      platform: "ig",
      sourcePostId,
      placeIdHint: row.placeIdHint,
      authorHandle: asString(user?.username) ? `@${asString(user?.username)}` : undefined,
      title: firstLine(description),
      description,
      language: detectLanguage(description),
      postUrl: code ? `https://www.instagram.com/reel/${code}/` : undefined,
      imageUrls,
      postLocation: lat !== undefined && lng !== undefined ? { lat, lng, name: locationName } : undefined,
      raw: reel,
    });
  }

  return posts;
}

async function main(): Promise<void> {
  const rows = await readJson<RawPostRecord[]>(dataPath("raw-posts.json"), []);
  if (rows.length === 0) {
    throw new Error("data/raw-posts.json is empty or missing; run ingest-social first");
  }

  const latestById = new Map<string, { post: ExtractedPost; fetchedAt: string }>();

  for (const row of rows) {
    let parsed: ExtractedPost[] = [];
    try {
      if (row.platform === "xhs") parsed = parseXhs(row);
      if (row.platform === "tiktok") parsed = parseTikTok(row);
      if (row.platform === "ig") parsed = parseInstagram(row);
    } catch (error) {
      console.warn(
        "[extract-posts] parse error for %s %o: %s",
        row.platform,
        row.query,
        error instanceof Error ? error.message : String(error)
      );
      continue;
    }

    for (const post of parsed) {
      const existing = latestById.get(post.id);
      if (!existing || existing.fetchedAt < row.fetchedAt) {
        latestById.set(post.id, { post, fetchedAt: row.fetchedAt });
      }
    }
  }

  const output = Array.from(latestById.values()).map((entry) => entry.post);
  await writeJsonAtomic(dataPath("posts.extracted.json"), output);
  console.log("[extract-posts] wrote %d unique posts to data/posts.extracted.json", output.length);
}

main().catch((error) => {
  console.error("[extract-posts] FATAL:", error);
  process.exit(1);
});
