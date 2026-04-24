#!/usr/bin/env -S tsx
// Stage 1 — seed places from GrabMaps into data/places.grabmaps.json.
//
// Usage:
//   tsx scripts/seed-grabmaps.ts

import { env, requireEnv } from "./_lib/env.js";
import { dataPath, readJson, writeJsonAtomic } from "./_lib/io.js";

const BASE_URL = env("GRABMAPS_BASE_URL") ?? "https://maps.grab.com";
const CENTER = { lat: 1.3008, lng: 103.7881 }; // 3 Media Close / One-North
const NEARBY_RADIUS_KM = Number(env("NEARBY_RADIUS_KM") ?? 2);
const MAX_PLACES = Number(env("MAX_PLACES") ?? 30);
const KEYWORDS = ["restaurant", "hotpot", "cafe Holland Village"];
const OUTPUT_FILE = dataPath("places.grabmaps.json");

type GrabPoi = Record<string, unknown>;

interface NormalizedPlace {
  id: string;
  source: "grabmaps";
  sourceId: string;
  grabmapsPlaceId: string;
  name: string;
  formattedAddress?: string;
  lat: number;
  lng: number;
  neighborhood?: string;
  category?: string;
  cuisineTags: string[];
  raw: GrabPoi;
}

function authHeaders(): HeadersInit {
  return { Authorization: `Bearer ${requireEnv("GRABMAPS_API_KEY")}` };
}

async function grabFetch(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(path, BASE_URL);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GrabMaps ${response.status} ${response.statusText} for ${path}: ${text.slice(0, 300)}`);
  }

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`GrabMaps returned non-JSON for ${path}: ${text.slice(0, 200)}`);
  }
}

async function fetchNearby(): Promise<GrabPoi[]> {
  const body = await grabFetch("/api/v1/maps/place/v2/nearby", {
    location: `${CENTER.lat},${CENTER.lng}`,
    radius: String(NEARBY_RADIUS_KM),
    limit: "30",
    rankBy: "distance",
    language: "en",
  });
  return extractPoiArray(body);
}

async function fetchKeyword(keyword: string): Promise<GrabPoi[]> {
  const body = await grabFetch("/api/v1/maps/poi/v1/search", {
    keyword,
    country: "SGP",
    location: `${CENTER.lat},${CENTER.lng}`,
    limit: "20",
  });
  return extractPoiArray(body);
}

function extractPoiArray(body: Record<string, unknown>): GrabPoi[] {
  const keys = ["places", "pois", "items", "results", "data"];
  for (const key of keys) {
    const value = body[key];
    if (Array.isArray(value)) {
      return value as GrabPoi[];
    }
    if (value && typeof value === "object") {
      for (const nestedKey of keys) {
        const nested = (value as Record<string, unknown>)[nestedKey];
        if (Array.isArray(nested)) {
          return nested as GrabPoi[];
        }
      }
    }
  }
  return [];
}

function pickString(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function pickNumber(source: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return undefined;
}

function extractLatLng(poi: GrabPoi): { lat: number; lng: number } | undefined {
  const nested = (poi.location ?? poi.geometry ?? poi.coordinates) as Record<string, unknown> | undefined;
  if (nested && typeof nested === "object") {
    const lat = pickNumber(nested, "latitude", "lat");
    const lng = pickNumber(nested, "longitude", "lng", "lon");
    if (lat !== undefined && lng !== undefined) {
      return { lat, lng };
    }
  }

  const lat = pickNumber(poi, "latitude", "lat");
  const lng = pickNumber(poi, "longitude", "lng", "lon");
  if (lat !== undefined && lng !== undefined) {
    return { lat, lng };
  }
  return undefined;
}

function extractCategory(poi: GrabPoi): string | undefined {
  for (const key of ["category", "business_type"]) {
    const value = poi[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  for (const key of ["categories", "types", "tags"]) {
    const value = poi[key];
    if (!Array.isArray(value)) {
      continue;
    }
    for (const item of value) {
      if (typeof item === "string" && item.trim()) {
        return item.trim();
      }
      if (item && typeof item === "object") {
        const label = pickString(item as Record<string, unknown>, "name", "label", "value");
        if (label) {
          return label;
        }
      }
    }
  }

  return undefined;
}

const CUISINE_RULES: Array<[RegExp, string]> = [
  [/hotpot|hot pot/i, "hotpot"],
  [/chinese|dim sum|cantonese|sichuan/i, "chinese"],
  [/japanese|sushi|ramen|izakaya/i, "japanese"],
  [/korean|kbbq|bbq.*korean/i, "korean"],
  [/thai/i, "thai"],
  [/indian|biryani/i, "indian"],
  [/malay/i, "malay"],
  [/indonesian/i, "indonesian"],
  [/italian|pizza|pasta/i, "italian"],
  [/mexican/i, "mexican"],
  [/cafe|coffee/i, "cafe"],
  [/bakery|bread/i, "bakery"],
  [/dessert|ice cream/i, "dessert"],
  [/seafood/i, "seafood"],
  [/barbecue|barbeque|\bbbq\b/i, "bbq"],
  [/noodle/i, "noodles"],
  [/bubble tea|boba/i, "bubble-tea"],
  [/hawker|food court/i, "hawker"],
  [/restaurant/i, "restaurant"],
];

function extractCuisineTags(name: string, category: string | undefined, poi: GrabPoi): string[] {
  const haystack = [
    name,
    category,
    ...(Array.isArray(poi.types) ? poi.types.filter((value): value is string => typeof value === "string") : []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const tags = new Set<string>();
  for (const [pattern, tag] of CUISINE_RULES) {
    if (pattern.test(haystack)) {
      tags.add(tag);
    }
  }
  if (tags.size > 1) {
    tags.delete("restaurant");
  }
  return Array.from(tags);
}

// GrabMaps' nearby endpoint returns all POI types (stations, residential,
// utilities, …). We only want places you can eat at. Trust three signals
// (any one is sufficient) and exclude obvious non-restaurants by name, since
// GrabFood lockers + vending machines are miscategorised as `food and beverage`.
function isFoodPlace(poi: GrabPoi): boolean {
  const name = typeof poi.name === "string" ? poi.name : "";
  if (/\b(locker|vending|machine|atm|kiosk)\b/i.test(name)) {
    return false;
  }

  const businessType = typeof poi.business_type === "string" ? poi.business_type.toLowerCase() : "";
  if (businessType === "food and beverage" || businessType.includes("restaurant")) {
    return true;
  }

  const categoryString = typeof poi.category === "string" ? poi.category.toLowerCase() : "";
  if (categoryString.startsWith("food and beverage") || categoryString.includes("restaurant")) {
    return true;
  }

  const categories = Array.isArray(poi.categories) ? (poi.categories as Array<Record<string, unknown>>) : [];
  for (const entry of categories) {
    const categoryName = typeof entry.category_name === "string" ? entry.category_name.toLowerCase() : "";
    if (categoryName === "food and beverage" || categoryName.includes("restaurant")) {
      return true;
    }
  }

  return false;
}

function inferNeighborhood(lat: number, lng: number): string | undefined {
  if (lat > 1.310 && lat < 1.316 && lng > 103.793 && lng < 103.800) return "Holland Village";
  if (lat > 1.310 && lat < 1.315 && lng > 103.783 && lng < 103.789) return "Ghim Moh";
  if (lat > 1.302 && lat < 1.308 && lng > 103.785 && lng < 103.795) return "Rochester";
  if (lat > 1.295 && lat < 1.304 && lng > 103.784 && lng < 103.795) return "One-North";
  return undefined;
}

function normalizePlace(poi: GrabPoi): NormalizedPlace | null {
  const sourceId = pickString(poi, "poi_id", "place_id", "id", "poiID", "poiId");
  const name = pickString(poi, "name", "display_name", "displayName", "title");
  const coords = extractLatLng(poi);
  if (!sourceId || !name || !coords) {
    return null;
  }

  const category = extractCategory(poi);
  return {
    id: `grab:${sourceId}`,
    source: "grabmaps",
    sourceId,
    grabmapsPlaceId: sourceId,
    name,
    formattedAddress: pickString(poi, "formatted_address", "formattedAddress", "address"),
    lat: coords.lat,
    lng: coords.lng,
    neighborhood: inferNeighborhood(coords.lat, coords.lng),
    category,
    cuisineTags: extractCuisineTags(name, category, poi),
    raw: poi,
  };
}

async function main(): Promise<void> {
  console.log(
    "[seed-grabmaps] center=%s,%s radiusKm=%d maxPlaces=%d",
    CENTER.lat,
    CENTER.lng,
    NEARBY_RADIUS_KM,
    MAX_PLACES
  );

  const existing = await readJson<NormalizedPlace[]>(OUTPUT_FILE, []);
  // Drop previously-cached non-food rows so earlier runs don't pollute the output.
  const existingFood = existing.filter((place) => isFoodPlace(place.raw));
  const droppedExisting = existing.length - existingFood.length;
  const bySourceId = new Map(existingFood.map((place) => [place.sourceId, place]));
  const candidates: GrabPoi[] = [];

  try {
    const nearby = await fetchNearby();
    console.log("[seed-grabmaps] nearby returned %d candidates", nearby.length);
    candidates.push(...nearby);
  } catch (error) {
    console.warn(
      "[seed-grabmaps] nearby failed: %s",
      error instanceof Error ? error.message : String(error)
    );
  }

  for (const keyword of KEYWORDS) {
    try {
      const hits = await fetchKeyword(keyword);
      console.log("[seed-grabmaps] keyword=%o returned %d candidates", keyword, hits.length);
      candidates.push(...hits);
    } catch (error) {
      console.warn(
        "[seed-grabmaps] keyword=%o failed: %s",
        keyword,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  if (candidates.length === 0) {
    throw new Error("GrabMaps returned no usable candidates from nearby or keyword search");
  }

  const foodCandidates = candidates.filter(isFoodPlace);
  const filteredOut = candidates.length - foodCandidates.length;
  console.log(
    "[seed-grabmaps] filtered %d non-food candidates (keeping %d of %d)",
    filteredOut,
    foodCandidates.length,
    candidates.length
  );

  let skipped = 0;
  for (const poi of foodCandidates) {
    const normalized = normalizePlace(poi);
    if (!normalized) {
      skipped++;
      continue;
    }
    bySourceId.set(normalized.sourceId, normalized);
    if (bySourceId.size >= MAX_PLACES) {
      break;
    }
  }

  const output = Array.from(bySourceId.values()).slice(0, MAX_PLACES);
  await writeJsonAtomic(OUTPUT_FILE, output);
  console.log(
    "[seed-grabmaps] wrote %d places to data/places.grabmaps.json (skipped=%d, dropped_existing=%d)",
    output.length,
    skipped,
    droppedExisting
  );
}

main().catch((error) => {
  console.error("[seed-grabmaps] FATAL:", error);
  process.exit(1);
});
