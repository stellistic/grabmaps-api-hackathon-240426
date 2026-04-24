// Server-side data source. Reads the ingestion-pipeline outputs under data/
// at module load; falls back to MOCK_PLACES if either file is missing or empty.
import fs from "node:fs";
import path from "node:path";
import { MOCK_PLACES, type Neighborhood, type UiPlace } from "./places";
import type { Platform, Post } from "./types";

type PipelinePlace = {
  id: string;
  source: string;
  sourceId: string;
  grabmapsPlaceId?: string;
  name: string;
  formattedAddress?: string;
  lat: number;
  lng: number;
  neighborhood?: string;
  category?: string;
  cuisineTags?: string[];
};

type PipelineEnrichment = {
  socialProofSnippet?: string;
  praisedItems?: string[];
  sentiment?: "positive" | "mixed" | "negative";
  translationEn?: string;
  placeConfidence?: number;
  negativeSignals?: string[];
  model?: string;
  enrichedAt?: string;
  skipReason?: string;
};

type PipelinePost = {
  id: string;
  platform: Platform;
  sourcePostId?: string;
  placeIdHint?: string;
  authorHandle?: string;
  title?: string;
  description?: string;
  language?: string;
  postUrl?: string;
  imageUrls?: string[];
  enrichment?: PipelineEnrichment;
};

function loadJson<T>(relPath: string, fallback: T): T {
  try {
    const full = path.join(process.cwd(), relPath);
    const raw = fs.readFileSync(full, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[data-source] failed to load ${relPath}:`, err);
    }
    return fallback;
  }
}

const pipelinePlaces = loadJson<PipelinePlace[]>(
  "data/places.grabmaps.json",
  []
);
const pipelinePosts = loadJson<PipelinePost[]>(
  "data/posts.enriched.json",
  []
);

const hasPipelineData =
  pipelinePlaces.length > 0 && pipelinePosts.length > 0;

// Pre-index posts by placeIdHint for O(1) lookup.
const postsByPlaceHint = new Map<string, PipelinePost[]>();
if (hasPipelineData) {
  for (const post of pipelinePosts) {
    const key = post.placeIdHint;
    if (!key) continue;
    if (!post.imageUrls || post.imageUrls.length === 0) continue;
    const bucket = postsByPlaceHint.get(key);
    if (bucket) bucket.push(post);
    else postsByPlaceHint.set(key, [post]);
  }
  for (const bucket of postsByPlaceHint.values()) {
    bucket.sort(
      (a, b) =>
        (b.enrichment?.placeConfidence ?? 0) -
        (a.enrichment?.placeConfidence ?? 0)
    );
  }
}

const ONE_NORTH = { lng: 103.7881, lat: 1.3008 };

const ALLOWED_NEIGHBORHOODS = new Set<Neighborhood>([
  "One-North",
  "Holland Village",
  "Rochester",
  "Ghim Moh",
]);

function kmBetween(
  a: { lng: number; lat: number },
  b: { lng: number; lat: number }
): number {
  const dLngKm = (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180);
  const dLatKm = (a.lat - b.lat) * 111;
  return Math.sqrt(dLngKm * dLngKm + dLatKm * dLatKm);
}

function coerceNeighborhood(n: string | undefined): Neighborhood {
  if (n && ALLOWED_NEIGHBORHOODS.has(n as Neighborhood)) {
    return n as Neighborhood;
  }
  return "One-North";
}

function topPostsForPlace(placeId: string): PipelinePost[] {
  return (postsByPlaceHint.get(placeId) ?? []).slice(0, 3);
}

function buildCitation(posts: PipelinePost[]): string {
  const snippets: string[] = [];
  for (const p of posts) {
    const s = p.enrichment?.socialProofSnippet?.trim();
    if (s && !snippets.includes(s)) snippets.push(s);
    if (snippets.length >= 2) break;
  }
  return snippets.join(" · ");
}

function toSchemaPost(p: PipelinePost): Post {
  return {
    post_id: p.id,
    platform: p.platform,
    title: p.title,
    description: p.description,
    post_url: p.postUrl,
    author_handle: p.authorHandle,
    language: p.language,
    image_blob_paths: p.imageUrls ?? [],
  };
}

function pipelinePlaceToUi(place: PipelinePlace): UiPlace {
  const topPosts = topPostsForPlace(place.id);
  const km = kmBetween({ lng: place.lng, lat: place.lat }, ONE_NORTH);
  // One hero image per post so PlaceCard's image↔post pairing lines up.
  const images = topPosts
    .map((p) => p.imageUrls?.[0])
    .filter((u): u is string => !!u);
  return {
    id: place.id,
    name: place.name,
    lngLat: [place.lng, place.lat],
    cuisines: place.cuisineTags ?? [],
    neighborhood: coerceNeighborhood(place.neighborhood),
    distanceLabel: `${km.toFixed(1)} km`,
    priceLevel: 2,
    vibes: [],
    goodFor: [],
    images,
    citation: buildCitation(topPosts),
  };
}

export function getAllPlaces(): UiPlace[] {
  if (!hasPipelineData) return MOCK_PLACES;
  return pipelinePlaces.map(pipelinePlaceToUi);
}

export function getPostsForPlace(placeId: string): Post[] {
  if (!hasPipelineData) return [];
  return topPostsForPlace(placeId).map(toSchemaPost);
}

export function isRealPlace(placeId: string): boolean {
  if (!hasPipelineData) return false;
  return postsByPlaceHint.has(placeId);
}
