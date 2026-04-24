#!/usr/bin/env -S tsx
// Stage 3.5 — LLM-enrich extracted posts with social-proof signals.
//
// Input:  data/posts.extracted.json + data/places.grabmaps.json
// Output: data/posts.enriched.json
//
// Usage:
//   tsx scripts/enrich-posts.ts              # skips already-enriched posts
//   FORCE=1 tsx scripts/enrich-posts.ts      # re-enrich everything
//   ENRICH_BATCH_SIZE=10 tsx scripts/enrich-posts.ts

import Anthropic from "@anthropic-ai/sdk";

import { env } from "./_lib/env.js";
import { dataPath, readJson, writeJsonAtomic } from "./_lib/io.js";
import {
  enrichBatch,
  ENRICHMENT_MODEL,
  type Enrichment,
  type EnrichmentInput,
} from "./_lib/anthropic.js";

const INPUT_FILE = dataPath("posts.extracted.json");
const PLACES_FILE = dataPath("places.grabmaps.json");
const OUTPUT_FILE = dataPath("posts.enriched.json");
const BATCH_SIZE = Number(env("ENRICH_BATCH_SIZE") ?? 25);
const FORCE = env("FORCE") === "1";

type Platform = "xhs" | "tiktok" | "ig";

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

interface NormalizedPlace {
  id: string;
  name: string;
}

interface EnrichmentRecord extends Omit<Enrichment, "id"> {
  model: string;
  enrichedAt: string;
  skipReason?: string;
}

interface EnrichedPost extends ExtractedPost {
  enrichment: EnrichmentRecord;
}

function extractHashtags(text: string | undefined): string[] {
  if (!text) return [];
  const tags = new Set<string>();
  const re = /#([\p{L}\p{N}_\-]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) tags.add(m[1].toLowerCase());
  return Array.from(tags);
}

function firstLine(text: string | undefined, max = 140): string {
  if (!text) return "";
  const line = text.split(/\r?\n/)[0]?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// Fallback enrichment when ANTHROPIC_API_KEY is absent. Gives the UI something
// to render while we decide whether to spend API credits.
function fallbackEnrichment(post: ExtractedPost): EnrichmentRecord {
  const snippet = firstLine(post.description ?? post.title, 140);
  const praised = extractHashtags(post.description ?? post.title).slice(0, 6);
  return {
    socialProofSnippet: snippet,
    praisedItems: praised,
    sentiment: "positive",
    placeConfidence: 0.5,
    negativeSignals: [],
    model: "fallback-heuristic",
    enrichedAt: new Date().toISOString(),
    skipReason: "no_api_key_fallback",
  };
}

function buildBatchInput(posts: ExtractedPost[], placesById: Map<string, NormalizedPlace>): EnrichmentInput[] {
  return posts.map((post) => {
    const place = placesById.get(post.placeIdHint);
    const hashtags = extractHashtags([post.title, post.description].filter(Boolean).join(" "));
    return {
      id: post.id,
      platform: post.platform,
      language: post.language || "en",
      placeName: place?.name ?? "",
      title: post.title,
      description: post.description,
      hashtags,
    };
  });
}

async function enrichWithRetry(inputs: EnrichmentInput[], attempt = 1): Promise<Enrichment[]> {
  try {
    return await enrichBatch(inputs);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError && attempt < 4) {
      const delay = 1000 * attempt * attempt;
      console.warn("[enrich] rate-limited, retry %d in %dms", attempt, delay);
      await new Promise((r) => setTimeout(r, delay));
      return enrichWithRetry(inputs, attempt + 1);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const posts = await readJson<ExtractedPost[]>(INPUT_FILE, []);
  if (posts.length === 0) {
    throw new Error(
      `${INPUT_FILE} is empty or missing; run extract-posts first`,
    );
  }
  const places = await readJson<NormalizedPlace[]>(PLACES_FILE, []);
  const placesById = new Map<string, NormalizedPlace>(
    places.map((p) => [p.id, p]),
  );

  const existing = await readJson<EnrichedPost[]>(OUTPUT_FILE, []);
  const existingById = new Map<string, EnrichedPost>(
    existing.map((p) => [p.id, p]),
  );

  const token = env("ANTHROPIC_API_KEY");

  // Decide which posts still need enrichment.
  const posted: EnrichedPost[] = [];
  const needsLLM: ExtractedPost[] = [];
  for (const post of posts) {
    const prior = existingById.get(post.id);
    const hasClean = prior && !prior.enrichment.skipReason;
    if (!FORCE && hasClean) {
      posted.push({ ...post, enrichment: prior.enrichment });
      continue;
    }
    needsLLM.push(post);
  }

  // Fallback path — no API key or explicit skip.
  if (!token) {
    console.log(
      "[enrich] ANTHROPIC_API_KEY missing; writing rule-based fallback enrichment for %d posts",
      needsLLM.length,
    );
    for (const post of needsLLM) {
      posted.push({ ...post, enrichment: fallbackEnrichment(post) });
    }
    await writeJsonAtomic(OUTPUT_FILE, posted);
    console.log(
      "[enrich] wrote %d posts to %s (all via fallback)",
      posted.length,
      "data/posts.enriched.json",
    );
    return;
  }

  console.log(
    "[enrich] %d posts to enrich in batches of %d via %s",
    needsLLM.length,
    BATCH_SIZE,
    ENRICHMENT_MODEL,
  );

  let enrichedCount = 0;
  let failedCount = 0;
  let partialCount = 0;

  for (let i = 0; i < needsLLM.length; i += BATCH_SIZE) {
    const batch = needsLLM.slice(i, i + BATCH_SIZE);
    const batchInputs = buildBatchInput(batch, placesById);
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    const batchTotal = Math.ceil(needsLLM.length / BATCH_SIZE);
    console.log("[enrich] batch %d/%d (%d posts)", batchNum, batchTotal, batch.length);

    try {
      const enrichments = await enrichWithRetry(batchInputs);
      const byId = new Map(enrichments.map((e) => [e.id, e]));

      for (const post of batch) {
        const e = byId.get(post.id);
        const now = new Date().toISOString();

        if (!e || !e.socialProofSnippet) {
          partialCount++;
          posted.push({
            ...post,
            enrichment: {
              socialProofSnippet: e?.socialProofSnippet ?? firstLine(post.description ?? post.title),
              praisedItems: e?.praisedItems ?? [],
              sentiment: e?.sentiment ?? "positive",
              translationEn: e?.translationEn,
              placeConfidence: e?.placeConfidence ?? 0.5,
              negativeSignals: e?.negativeSignals ?? [],
              model: ENRICHMENT_MODEL,
              enrichedAt: now,
              skipReason: "partial_response",
            },
          });
          continue;
        }

        enrichedCount++;
        posted.push({
          ...post,
          enrichment: {
            socialProofSnippet: e.socialProofSnippet,
            praisedItems: e.praisedItems,
            sentiment: e.sentiment,
            translationEn: e.translationEn,
            placeConfidence: e.placeConfidence,
            negativeSignals: e.negativeSignals,
            model: ENRICHMENT_MODEL,
            enrichedAt: now,
          },
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[enrich] batch %d FAILED: %s", batchNum, msg);
      const now = new Date().toISOString();
      for (const post of batch) {
        failedCount++;
        posted.push({
          ...post,
          enrichment: {
            socialProofSnippet: firstLine(post.description ?? post.title),
            praisedItems: extractHashtags(post.description ?? post.title).slice(0, 6),
            sentiment: "positive",
            placeConfidence: 0.5,
            negativeSignals: [],
            model: ENRICHMENT_MODEL,
            enrichedAt: now,
            skipReason: `api_error: ${msg.slice(0, 120)}`,
          },
        });
      }
    }

    // Write after every batch so a later failure doesn't lose prior progress.
    await writeJsonAtomic(OUTPUT_FILE, posted);
  }

  const cachedCount = posts.length - needsLLM.length;
  console.log(
    "[enrich] done — enriched=%d partial=%d failed=%d cached=%d total=%d",
    enrichedCount,
    partialCount,
    failedCount,
    cachedCount,
    posted.length,
  );
}

main().catch((err) => {
  console.error("[enrich] FATAL:", err);
  process.exit(1);
});
