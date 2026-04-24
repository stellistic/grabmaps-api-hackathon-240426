#!/usr/bin/env -S tsx
// Stage 2 — fetch raw XHS / TikTok / IG posts for each place into data/raw-posts.json.
//
// Usage:
//   tsx scripts/ingest-social.ts
//   MAX_PLACES=10 tsx scripts/ingest-social.ts
//   FIXTURE=1 tsx scripts/ingest-social.ts

import { resolve } from "node:path";

import { env } from "./_lib/env.js";
import { cacheKey } from "./_lib/cache-key.js";
import { dataPath, readJson, writeJsonAtomic } from "./_lib/io.js";

const JUSTONE_BASE_URL = "https://api.justoneapi.com";
const INPUT_FILE = dataPath("places.grabmaps.json");
const OUTPUT_FILE = dataPath("raw-posts.json");
const MAX_PLACES = Number(env("MAX_PLACES") ?? 5);
const CONCURRENCY = Number(env("CONCURRENCY") ?? 5);
const FIXTURE_MODE = env("FIXTURE") === "1";

type Platform = "xhs" | "tiktok" | "ig";

interface Place {
  id: string;
  sourceId: string;
  name: string;
}

interface RawPostRecord {
  cacheKey: string;
  placeIdHint: string;
  platform: Platform;
  query: string;
  response: unknown;
  fetchedAt: string;
}

interface QueryPlan {
  platform: Platform;
  path: string;
  params: Record<string, string>;
  query: string;
  placeIdHint: string;
}

function planQueries(place: Place): QueryPlan[] {
  return [
    {
      platform: "xhs",
      path: "/api/xiaohongshu/search-note/v3",
      params: { keyword: place.name, page: "1", sort: "popularity_descending" },
      query: place.name,
      placeIdHint: place.id,
    },
    {
      platform: "xhs",
      path: "/api/xiaohongshu/search-note/v3",
      params: { keyword: `${place.name} 新加坡`, page: "1", sort: "popularity_descending" },
      query: `${place.name} 新加坡`,
      placeIdHint: place.id,
    },
    {
      platform: "tiktok",
      path: "/api/tiktok/search-post/v1",
      params: { keyword: `${place.name} Singapore`, offset: "0", sortType: "RELEVANCE", region: "SG" },
      query: `${place.name} Singapore`,
      placeIdHint: place.id,
    },
    {
      platform: "ig",
      path: "/api/instagram/search-reels/v1",
      params: { keyword: place.name },
      query: place.name,
      placeIdHint: place.id,
    },
  ];
}

async function callJustOneApi(token: string, path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(path, JUSTONE_BASE_URL);
  url.searchParams.set("token", token);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}: ${text.slice(0, 300)}`);
  }

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`JustOneAPI returned non-JSON: ${text.slice(0, 200)}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function fetchWithRetry(token: string, plan: QueryPlan, maxAttempts = 3): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const body = await callJustOneApi(token, plan.path, plan.params);
      const code = body.code;
      if (code === 0 || code === undefined) {
        return body;
      }
      if (code === 302 || code === 429) {
        const delayMs = attempt * attempt * 1000;
        console.warn("[ingest-social] rate limited for %s %o; retrying in %dms", plan.platform, plan.query, delayMs);
        await sleep(delayMs);
        continue;
      }
      if (code === 100 || code === 303 || code === 601) {
        throw new Error(`JustOneAPI non-retryable code=${String(code)} message=${String(body.message)}`);
      }
      return body;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        await sleep(attempt * attempt * 500);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function pLimit(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  const runNext = () => {
    if (active >= limit) {
      return;
    }
    const job = queue.shift();
    if (!job) {
      return;
    }
    active++;
    job();
  };

  return <T>(job: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolvePromise, rejectPromise) => {
      const run = () => {
        job()
          .then(resolvePromise, rejectPromise)
          .finally(() => {
            active--;
            runNext();
          });
      };
      queue.push(run);
      runNext();
    });
}

async function loadFixtureRecord(
  place: Place,
  platform: Platform,
  file: string,
  query: string,
  params: Record<string, string>
): Promise<RawPostRecord> {
  return {
    cacheKey: cacheKey(platform, query, JSON.stringify(params)),
    placeIdHint: place.id,
    platform,
    query,
    response: await readJson(resolve(process.cwd(), "docs", file)),
    fetchedAt: new Date().toISOString(),
  };
}

async function loadFixtures(places: Place[]): Promise<RawPostRecord[]> {
  const targetPlaces = places.slice(0, Math.min(MAX_PLACES, 5));
  const rows: RawPostRecord[] = [];

  for (const place of targetPlaces) {
    rows.push(
      await loadFixtureRecord(
        place,
        "xhs",
        "xhs-search-note-v3-response-1.json",
        place.name,
        { keyword: place.name, page: "1", sort: "popularity_descending" }
      )
    );
    rows.push(
      await loadFixtureRecord(
        place,
        "xhs",
        "xhs-search-note-v3-response-1.json",
        `${place.name} 新加坡`,
        { keyword: `${place.name} 新加坡`, page: "1", sort: "popularity_descending" }
      )
    );
    rows.push(
      await loadFixtureRecord(
        place,
        "tiktok",
        "tiktok-search-justoneapi-1.json",
        `${place.name} Singapore`,
        { keyword: `${place.name} Singapore`, offset: "0", sortType: "RELEVANCE", region: "SG" }
      )
    );
    rows.push(
      await loadFixtureRecord(place, "ig", "insta-reel-search-justoneapi-1.json", place.name, { keyword: place.name })
    );
  }

  return rows;
}

async function main(): Promise<void> {
  const places = await readJson<Place[]>(INPUT_FILE, []);
  if (places.length === 0) {
    throw new Error("data/places.grabmaps.json is empty or missing; run seed-grabmaps first");
  }

  const existing = await readJson<RawPostRecord[]>(OUTPUT_FILE, []);
  const existingKeys = new Set(existing.map((row) => row.cacheKey));
  const token = env("JUSTONEAPI_KEY");

  if (!token && !FIXTURE_MODE) {
    console.log("[ingest-social] JUSTONEAPI_KEY missing; switching to fixture mode");
  }

  let newRows: RawPostRecord[] = [];
  if (!token || FIXTURE_MODE) {
    newRows = (await loadFixtures(places)).filter((row) => !existingKeys.has(row.cacheKey));
  } else {
    const targetPlaces = places.slice(0, MAX_PLACES);
    const plans = targetPlaces.flatMap(planQueries);
    const limit = pLimit(CONCURRENCY);
    const results = await Promise.allSettled(
      plans.map((plan) =>
        limit(async () => {
          const key = cacheKey(plan.platform, plan.query, JSON.stringify(plan.params));
          if (existingKeys.has(key)) {
            return null;
          }
          try {
            return {
              cacheKey: key,
              placeIdHint: plan.placeIdHint,
              platform: plan.platform,
              query: plan.query,
              response: await fetchWithRetry(token, plan),
              fetchedAt: new Date().toISOString(),
            } satisfies RawPostRecord;
          } catch (error) {
            console.warn(
              "[ingest-social] failed for %s %o: %s",
              plan.platform,
              plan.query,
              error instanceof Error ? error.message : String(error)
            );
            return null;
          }
        })
      )
    );

    newRows = results.flatMap((result) => (result.status === "fulfilled" && result.value ? [result.value] : []));
  }

  const merged = [...existing, ...newRows];
  await writeJsonAtomic(OUTPUT_FILE, merged);
  console.log("[ingest-social] wrote %d new rows (total=%d) to data/raw-posts.json", newRows.length, merged.length);
}

main().catch((error) => {
  console.error("[ingest-social] FATAL:", error);
  process.exit(1);
});
