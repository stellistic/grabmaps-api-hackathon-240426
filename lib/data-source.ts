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

type MediaStatus = "downloaded" | "expired" | "failed";

type MediaPost = {
  id: string;
  localImagePaths: string[];
  mediaStatus: MediaStatus;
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
const pipelineMedia = loadJson<MediaPost[]>("data/posts.media.json", []);

const hasPipelineData =
  pipelinePlaces.length > 0 && pipelinePosts.length > 0;

// Keyed by post id. Missing entry = never downloaded; we'll use remote URLs.
const mediaById = new Map<string, MediaPost>(
  pipelineMedia.map((m) => [m.id, m])
);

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

// Resolve the hero image for a post: prefer the downloaded local file when
// Stage-5 media is available; otherwise fall back to the remote CDN URL.
function heroImageFor(p: PipelinePost): string | undefined {
  const media = mediaById.get(p.id);
  if (
    media &&
    media.mediaStatus === "downloaded" &&
    media.localImagePaths[0]
  ) {
    return media.localImagePaths[0];
  }
  return p.imageUrls?.[0];
}

function toSchemaPost(p: PipelinePost): Post {
  const hero = heroImageFor(p);
  const remote = p.imageUrls ?? [];
  // Put the hero path first so PlaceCard's image↔post pairing (which keys on
  // image_blob_paths[0]) matches UiPlace.images. Remaining remote URLs stay
  // after it, deduped.
  const paths = hero
    ? [hero, ...remote.filter((u) => u !== hero)]
    : remote;
  return {
    post_id: p.id,
    platform: p.platform,
    title: p.title,
    description: p.description,
    post_url: p.postUrl,
    author_handle: p.authorHandle,
    language: p.language,
    image_blob_paths: paths,
  };
}

function pipelinePlaceToUi(place: PipelinePlace): UiPlace {
  const topPosts = topPostsForPlace(place.id);
  const km = kmBetween({ lng: place.lng, lat: place.lat }, ONE_NORTH);
  // One hero image per post so PlaceCard's image↔post pairing lines up.
  const images = topPosts
    .map((p) => heroImageFor(p))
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

// --- Chat-search support --------------------------------------------------
//
// Exposes the same top-3-per-place join the UI uses, enriched with the raw
// fields the chat ranker needs (snippet, praisedItems, sentiment, category,
// formattedAddress). No new data imports — reuses the already-loaded JSON.

export type ChatPostRef = {
  id: string;
  platform: Platform;
  postUrl?: string;
  snippet?: string;
  praisedItems: string[];
  sentiment: "positive" | "mixed" | "negative";
  placeConfidence: number;
};

export type ChatPlace = {
  id: string;
  name: string;
  neighborhood: Neighborhood;
  rawNeighborhood?: string;
  formattedAddress?: string;
  category?: string;
  cuisineTags: string[];
  lngLat: [number, number];
  distanceKm: number;
  distanceLabel: string;
  hasLocalMedia: boolean;
  heroImage?: string;
  topPosts: ChatPostRef[];
};

export function getChatPlaces(): ChatPlace[] {
  if (!hasPipelineData) return [];
  return pipelinePlaces.map((place) => {
    const top = topPostsForPlace(place.id);
    const km = kmBetween({ lng: place.lng, lat: place.lat }, ONE_NORTH);
    const hero = top
      .map((p) => heroImageFor(p))
      .find((u): u is string => !!u);
    const hasLocalMedia = top.some((p) => {
      const m = mediaById.get(p.id);
      return !!m && m.mediaStatus === "downloaded" && !!m.localImagePaths[0];
    });
    return {
      id: place.id,
      name: place.name,
      neighborhood: coerceNeighborhood(place.neighborhood),
      rawNeighborhood: place.neighborhood,
      formattedAddress: place.formattedAddress,
      category: place.category,
      cuisineTags: place.cuisineTags ?? [],
      lngLat: [place.lng, place.lat],
      distanceKm: km,
      distanceLabel: `${km.toFixed(1)} km`,
      hasLocalMedia,
      heroImage: hero,
      topPosts: top.map((p) => ({
        id: p.id,
        platform: p.platform,
        postUrl: p.postUrl,
        snippet: p.enrichment?.socialProofSnippet,
        praisedItems: p.enrichment?.praisedItems ?? [],
        sentiment: p.enrichment?.sentiment ?? "positive",
        placeConfidence: p.enrichment?.placeConfidence ?? 0,
      })),
    };
  });
}
