#!/usr/bin/env -S tsx
// Stage 1 — seed places from GrabMaps into data/places.grabmaps.json.
//
// Usage:
//   tsx scripts/seed-grabmaps.ts

import { env, requireEnv } from "./_lib/env.js";
import { dataPath, readJson, writeJsonAtomic } from "./_lib/io.js";

const BASE_URL = env("GRABMAPS_BASE_URL") ?? "https://maps.grab.com";

// Grab HQ reference — used to drop places that are geographically far from
// the demo map. The UI centers here; pins more than MAX_DISTANCE_KM away
// make the map look broken (pins floating off-screen).
const GRAB_HQ = { lat: 1.3008, lng: 103.7881 }; // 3 Media Close / One-North
const MAX_DISTANCE_KM = Number(env("MAX_DISTANCE_KM") ?? 3);

// Multi-center nearby sweep. Each center contributes up to ~30 POIs. The
// overlap between One-North and Buona Vista fills in the Rochester corridor
// that would otherwise fall in a gap between single-center circles.
interface SeedCenter {
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
}
const SEED_CENTERS: SeedCenter[] = [
  // Tight-radius center exactly on The Star Vista mall. The Buona Vista entry
  // below sits at the MRT (250m north), so its rank-by-distance favors MRT
  // tenants over mall tenants — this one specifically catches the mall.
  { name: "The Star Vista (mall)", lat: 1.3076, lng: 103.7882, radiusKm: 0.2 },
  // Tight-radius on The Metropolis — similar pattern. Peach Garden and other
  // dim-sum / Chinese tenants live here but the generic Rochester center
  // doesn't rank them high enough.
  { name: "The Metropolis (mall)", lat: 1.3066, lng: 103.7910, radiusKm: 0.15 },
  { name: "One-North (Grab HQ)", lat: 1.3008, lng: 103.7881, radiusKm: 1.5 },
  { name: "Buona Vista / Star Vista", lat: 1.3068, lng: 103.7905, radiusKm: 1.0 },
  { name: "Rochester / Fusionopolis", lat: 1.3045, lng: 103.7888, radiusKm: 0.8 },
  { name: "Holland Village", lat: 1.3119, lng: 103.7960, radiusKm: 0.8 },
  { name: "Ghim Moh / Holland Drive", lat: 1.3120, lng: 103.7880, radiusKm: 0.8 },
  { name: "Kent Ridge / Science Park", lat: 1.2958, lng: 103.7869, radiusKm: 1.0 },
];

// Targeted keyword searches — Grab's F&B nearby response misses some
// landmark food destinations. These explicit queries catch them if the
// flaky /poi/v1/search endpoint is up.
const KEYWORDS = [
  "timbre+",
  "star vista",
  "rochester mall",
  "timbre+ one-north",
  "hawker holland drive",
  // Dim sum / Chinese cuisine landmarks. Peach Garden lives at The Metropolis,
  // Canton Paradise at Star Vista, Crystal Jade at Holland V.
  "peach garden metropolis",
  "canton paradise",
  "crystal jade",
  "dim sum",
];

const MAX_PLACES = Number(env("MAX_PLACES") ?? 70);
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

async function fetchNearby(center: SeedCenter): Promise<GrabPoi[]> {
  const body = await grabFetch("/api/v1/maps/place/v2/nearby", {
    location: `${center.lat},${center.lng}`,
    radius: String(center.radiusKm),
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
    location: `${GRAB_HQ.lat},${GRAB_HQ.lng}`,
    // 40 (vs 20) because mall-scoped queries ("star vista",
    // "rochester mall") have 20-25 real food-tenant hits — a lower cap
    // truncates the long tail.
    limit: "40",
  });
  return extractPoiArray(body);
}

// Haversine distance in km between two lat/lng points. Used to drop places
// that Grab returned but are geographically irrelevant to the demo.
function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const lat1 = (aLat * Math.PI) / 180;
  const lat2 = (bLat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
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

  const categories = Array.isArray(poi.categories) ? (poi.categories as Array<Record<string, unknown>>) : [];
  const categoryNames = categories
    .map((entry) => (typeof entry.category_name === "string" ? entry.category_name.toLowerCase() : ""))
    .filter((n) => n.length > 0);

  // Veto: GrabMaps sometimes tags non-restaurants (recreation centers,
  // convenience stores) with `business_type: "food and beverage"` while the
  // detailed `categories[]` tells the real story. If every detailed category
  // is non-food, reject the POI regardless of the top-level signals.
  if (categoryNames.length > 0) {
    const anyFood = categoryNames.some(
      (n) =>
        n === "food and beverage" ||
        n.startsWith("food and beverage::") ||
        n.includes("restaurant"),
    );
    if (!anyFood) return false;
  }

  const businessType = typeof poi.business_type === "string" ? poi.business_type.toLowerCase() : "";
  if (businessType === "food and beverage" || businessType.includes("restaurant")) {
    return true;
  }

  const categoryString = typeof poi.category === "string" ? poi.category.toLowerCase() : "";
  if (categoryString.startsWith("food and beverage") || categoryString.includes("restaurant")) {
    return true;
  }

  for (const n of categoryNames) {
    if (n === "food and beverage" || n.includes("restaurant")) return true;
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

function withinDemoRadius(place: NormalizedPlace | { lat: number; lng: number }): boolean {
  return distanceKm(GRAB_HQ.lat, GRAB_HQ.lng, place.lat, place.lng) <= MAX_DISTANCE_KM;
}

async function main(): Promise<void> {
  console.log(
    "[seed-grabmaps] grabHQ=%s,%s maxDistanceKm=%d maxPlaces=%d centers=%d",
    GRAB_HQ.lat,
    GRAB_HQ.lng,
    MAX_DISTANCE_KM,
    MAX_PLACES,
    SEED_CENTERS.length
  );

  const existing = await readJson<NormalizedPlace[]>(OUTPUT_FILE, []);
  // Drop prior non-food and geographically-irrelevant rows so earlier runs
  // don't pollute the output with pins floating off the demo map.
  const existingClean = existing.filter(
    (place) => isFoodPlace(place.raw) && withinDemoRadius(place),
  );
  const droppedExisting = existing.length - existingClean.length;
  const bySourceId = new Map(existingClean.map((place) => [place.sourceId, place]));
  const candidates: GrabPoi[] = [];

  // Keyword search runs FIRST so landmarks that the user explicitly named
  // (Timbre+, Star Vista) claim slots before the nearby sweep burns the
  // MAX_PLACES budget on generic Holland Village tenants.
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

  for (const center of SEED_CENTERS) {
    try {
      const nearby = await fetchNearby(center);
      console.log(
        "[seed-grabmaps] nearby@%o (%dkm) returned %d candidates",
        center.name,
        center.radiusKm,
        nearby.length,
      );
      candidates.push(...nearby);
    } catch (error) {
      console.warn(
        "[seed-grabmaps] nearby@%o failed: %s",
        center.name,
        error instanceof Error ? error.message : String(error),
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

  // Landmark-priority insertion — tenants at named landmarks go first so they
  // claim slots before the MAX_PLACES cap kicks in. Matches are keyed off
  // formatted_address substrings and by-name for places where GrabMaps
  // returns a bare name without the mall address.
  const isPriorityLandmark = (poi: GrabPoi): boolean => {
    const addr = String(poi.formatted_address ?? "").toLowerCase();
    const name = String(poi.name ?? "").toLowerCase();
    // Vista Exchange Green = Star Vista postal address
    if (addr.includes("vista exchange green")) return true;
    // 9 North Buona Vista = The Metropolis
    if (addr.includes("9 north buona vista") || addr.includes("9, north buona vista")) return true;
    if (name.includes("the metropolis")) return true;
    // Peach Garden specifically — user called it out by name
    if (name.includes("peach garden")) return true;
    return false;
  };
  const prioritized = [
    ...foodCandidates.filter(isPriorityLandmark),
    ...foodCandidates.filter((poi) => !isPriorityLandmark(poi)),
  ];

  let skipped = 0;
  let farFromHQ = 0;
  for (const poi of prioritized) {
    const normalized = normalizePlace(poi);
    if (!normalized) {
      skipped++;
      continue;
    }
    if (!withinDemoRadius(normalized)) {
      farFromHQ++;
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
    "[seed-grabmaps] wrote %d places (skipped=%d far_from_hq=%d dropped_existing=%d)",
    output.length,
    skipped,
    farFromHQ,
    droppedExisting,
  );

  // Summarise geographic spread so we can see if the clusters are really spread.
  const neighborhoodCounts: Record<string, number> = {};
  for (const p of output) {
    const key = p.neighborhood ?? "(unclassified)";
    neighborhoodCounts[key] = (neighborhoodCounts[key] ?? 0) + 1;
  }
  console.log("[seed-grabmaps] by neighborhood:", neighborhoodCounts);
}

main().catch((error) => {
  console.error("[seed-grabmaps] FATAL:", error);
  process.exit(1);
});
