# Next-app track session handoff — 2026-04-24

Context for the next conversation to continue without re-deriving the shape
of the running web app. Read `CLAUDE.md`, `docs/grabmaps-api.md`, and the
sibling handoff alongside this.

- **Sibling** — `docs/session-handoff-2026-04-24.md` covers the **ingestion
  pipeline track** (`scripts/*.ts`, JustOneAPI, LLM enrichment, JSON
  preparation under `data/`). Independent of this file; they touch only at
  the data layer (see §8 below).
- **This file** — the **Next.js app track**: everything that ships inside
  the running app. Client (React map/chips/sheet/directions UI) *and*
  server (Next.js route handlers — the GrabMaps proxy that attaches the
  Bearer + streams tiles, the places/posts REST endpoints, the server
  component). Not "UI only" — the proxy route handler is real backend code
  and is the thing most likely to bite a future edit.

## TL;DR

- Mobile-first map renders at `http://localhost:3000`, centred on One-North
  (`[103.7881, 1.3008]`, zoom 15), using the GrabMaps SDK via ESM dynamic
  import (CDN with a local vendored fallback).
- `GRABMAPS_API_KEY` is **server-only**. The browser talks only to
  `/api/grabmaps/*`; the proxy attaches `Authorization: Bearer …` and
  rewrites `style.json` so tile/sprite/glyph URLs stay same-origin.
- 5 places visible (1 "real" Haidilao One-North + 4 mocks), 3 suggestion
  chips with hardcoded filter rules, bottom sheet with social images,
  "Route here" button that draws a MapLibre line layer and shows
  turn-by-turn directions in the sheet.
- Desktop (≥640 px): sheet becomes a 420 px right-aligned panel so the
  route stays visible on the left. Mobile: unchanged bottom sheet.
- Route origin defaults to One-North, upgrades to
  `navigator.geolocation.getCurrentPosition` on mount when granted.

## What got built, by phase

### Phase 1 — Map render (client + server proxy)

**Client (`components/Map/GrabMap.tsx`).** Dynamic `import()` of
`https://maps.grab.com/developer/assets/js/grabmaps.es.js` (primary) with
fallback to local `/vendor/grabmaps.es.js`. Uses
`new GrabMapsBuilder().setBaseUrl(window.location.origin + "/api/grabmaps")
.setApiKey("proxied").build()` — the apiKey is a placeholder because the
real key is attached server-side by the proxy; the SDK only uses it to gate
its own "send Authorization header" branch.

**Server (`app/api/grabmaps/[...path]/route.ts`).** Catch-all proxy that:

- Reads `GRABMAPS_API_KEY` from env, sets `Authorization: Bearer …` on
  every forwarded request.
- Normalises incoming path: `/api/grabmaps/api/X` → `https://maps.grab.com/api/X`;
  `/api/grabmaps/X` (no inner `/api/`) → `https://maps.grab.com/api/X`.
  The SDK's transformRequest occasionally strips `/api/`, so the proxy
  tolerates both shapes.
- Rewrites `style.json` so every `https://maps.grab.com/...` becomes
  `http://localhost:3000/api/grabmaps/...` — tiles, glyphs, sprite never
  leak the upstream origin.
- Streams non-JSON bodies (`.pbf`, PNG sprites, fonts) via
  `new NextResponse(upstream.body, …)` without coercing to text/JSON.
- Preserves `content-type`; strips hop-by-hop + `content-encoding` +
  `content-length` (undici auto-decompresses).
- Logs `[rid] tile upstream=<URL> status=<N> ct=<ct>` for any path
  containing `/tiles/` or ending `.pbf`; non-tile paths use the short
  `proxied GET … -> status` line. API key never logged.

**Vendored assets.**

- `public/vendor/maplibre-gl.css` — 65 KB. Loaded via `<link>` in
  `app/layout.tsx`. Switched from unpkg to local after Tailwind v4
  preflight + unpkg cache issues caused a blank canvas.
- `public/vendor/grabmaps.es.js` — 2.2 MB snapshot of the CDN bundle.
  Used only if the CDN fetch throws. Re-fetch periodically with
  `curl -L https://maps.grab.com/developer/assets/js/grabmaps.es.js -o public/vendor/grabmaps.es.js`.

### Phase 2 — Demo UI (client only)

- `lib/places.ts` — `UiPlace` type + `MOCK_PLACES` (4 entries: Crystal
  Jade, Paradise Dynasty, Cedele, Ghim Moh Chwee Kueh). The Haidilao entry
  was removed here and now comes from `data/real/` via the data source
  (see Phase 3).
- `lib/filters.ts` — `SUGGESTIONS` (3 chips) + `matchChip()` +
  `highlightedIdsFor()`. Rules:
  - `romantic-hotpot`: `cuisines.includes("hotpot") && vibes.includes("romantic")`
  - `cheap-holland`: `priceLevel <= 2 && neighborhood === "Holland Village"`
  - `parents-dimsum`: `cuisines.includes("dim sum") && goodFor.includes("parents")`
- `components/Chips/SuggestionChips.tsx` — horizontally-scrollable pill
  row, tap-to-toggle.
- `components/Sheet/BottomSheet.tsx` — the sheet itself (responsive —
  see Phase-4 polish below for the side-panel change).
- `components/Sheet/PlaceCard.tsx` — sheet contents: title, badges, image
  strip, citation, Route-here button, directions list.
- `components/App.tsx` — client shell that holds state
  (`activeChipId`, `selectedPlaceId`, `postsByPlace`, `origin`, `route`).

**Pin overlay approach.** The SDK does not re-export `maplibregl.Marker`,
so pins are rendered as React DOM elements in a `pointer-events-none`
overlay div, positioned via `map.project(place.lngLat)`, re-rendered on
`move`/`zoom` via a tick counter (`useState`-forced re-render). This was
the cheapest approach that doesn't need MapLibre's Marker class.

### Phase 3 — Minimal backend (Next.js app-router)

- `lib/types.ts` — schema-aligned `Place`, `Post`, `PostPlaceLink` types
  mirroring `docs/schema.sql` columns. `GEOGRAPHY(POINT)` is flattened to
  `{ lng, lat }`; raw JSON columns are omitted. Same shape the Postgres
  layer will produce when it lands.
- `data/real/place.json` — 1 place (Haidilao Hot Pot · One-North,
  `6a4a6c1e-6f10-4c2a-9a4e-61c7a2dd0401`) with realistic
  source/source_id/cuisine_tags/known_handles.
- `data/real/posts.json` — 4 posts (2 XHS zh, 1 IG reel en, 1 TikTok en)
  with engagement counts, hashtags, picsum image URLs.
- `data/real/links.json` — 4 links with `confidence` + `linked_by`
  (`rule:name`, `rule:handle`).
- `lib/data-source.ts` — server-only module that imports the JSON,
  computes distance to One-North, picks top-N images by confidence,
  builds a citation string, and returns the combined list in `UiPlace`
  shape. Exposes `getAllPlaces()`, `getPostsForPlace(id)`, `isRealPlace(id)`.
- `app/api/places/route.ts` — `GET { places: UiPlace[] }`.
- `app/api/places/[id]/posts/route.ts` — `GET { posts: Post[] }`, empty
  array for mocks.
- `app/page.tsx` — server component, calls `getAllPlaces()`, passes to
  `<App initialPlaces=…>`. `dynamic = "force-dynamic"` while JSON is
  live-edited.
- `components/App.tsx` — fetches `/api/places/:id/posts` on sheet open,
  caches per-place, passes to `BottomSheet`.

**PlaceCard affordances for the real place.** When `posts` prop is
non-empty, PlaceCard renders a platform chip (XHS/TikTok/IG) on each
image + author handle + heart count below, plus a "Pulled from N linked
social posts" footer. Mocks render identically to before.

### Phase 4 — Route here (client + existing proxy)

- `lib/directions.ts` —
  - `ONE_NORTH_LNG_LAT = [103.7881, 1.3008]`.
  - Minimal `LineString` type.
  - `RouteStep` + `ManeuverType` types.
  - `decodePolyline6()` — standard Google polyline algorithm at
    precision 1e-6, returns `[lat, lng]` pairs.
  - `toLineString()` — swaps to `[lng, lat]`, range-checks, throws if
    any coord is outside `[-90,90]`/`[-180,180]`.
  - `normalizeSteps()` — maps raw `legs[0].steps[]` to `RouteStep[]`.
  - `fallbackInstruction()` — template for any step Grab forgets to
    populate `maneuver.instruction` on (defensive only).
  - `fetchDirections(origin, dest)` — calls
    `/api/grabmaps/api/v1/maps/eta/v1/navigation` with
    `coordinates=lng,lat&coordinates=lng,lat&profile=driving&overview=full&steps=true&requestID=<random>`.
  - `formatDistance(m)` / `formatDuration(s)` helpers.
- `components/Map/GrabMap.tsx` —
  - New `route: LineString | null` prop.
  - Effect adds `grabhack-route` geojson source + `grabhack-route-line`
    layer (`#00B852`, width 5). On `null`, removes both.
  - `fitBounds` with viewport-aware padding: desktop
    `{ top:40, bottom:40, left:40, right:460 }`, mobile
    `{ top:80, bottom:360, left:40, right:40 }` — matches the
    `sm:` breakpoint used by BottomSheet so the route is always visible.
  - Waits for `style.load` before mutating sources.
- `components/Sheet/BottomSheet.tsx` — sheet sizes responsively
  (`matchMedia('(min-width: 640px)')`); desktop closes via
  `translateX(calc(100% + 16px))`, mobile via `translateY(100%)`.
  Backdrop only on mobile.
- `components/Sheet/PlaceCard.tsx` — "Route here" button, loading /
  error states, duration/distance pills, "from your location" vs
  "from One-North" origin hint, directions list (turn arrow + instruction
  + `distance · duration`).
- `components/App.tsx` —
  - `origin` state (`lngLat, source: 'geo' | 'fallback'`).
  - Geolocation effect on mount (4 s timeout, falls back to One-North on
    denial/timeout/insecure-context). No re-prompt. No re-compute of an
    already-ready route when GPS arrives late — user taps Route here again.
  - `route` state with `placeId` stamp + stale-response guards (if the
    user switches pins mid-flight, the old response is discarded).
  - `handlePinSelect` / `handleClose` clear the route synchronously to
    avoid setState-in-effect (React 19 lint).

## Post-phase fixes + polish (in order they happened)

1. **Map didn't render → `build()` is async.** The SDK's `MapBuilder.build()`
   returns a Promise of a `GrabMap` wrapper class (`Bg` in the bundle),
   not the raw MapLibre `Map`. Two fixes were needed: `await builder.build()`,
   then `wrapper.getMap()` to access `.on/.project/.addSource/.fitBounds`.

2. **Polyline precision (polyline6 vs polyline5).** Grab follows the
   OSRM-5.22+ convention and returns polyline6 (precision 1e-6). Our
   initial decoder used 1e-5, which made every coord 10× too large
   (~`[1037, 13]` for a Singapore pair). `fitBounds` flew the camera to
   mid-Atlantic, and MapLibre requested tiles at z=7..12 in a region
   Grab's CDN 503s for, producing the reported tile-storm bug. Fix:
   change both `1e-5` factors to `1e-6`, plus a range-check that throws
   on any out-of-range coord so a future regression fails loudly.

3. **Proxy tolerates both path shapes.** The SDK's `transformRequest`
   sometimes emits `/api/grabmaps/maps/tiles/…` (missing inner `/api/`)
   instead of the correct `/api/grabmaps/api/maps/tiles/…`. Proxy now
   re-adds `/api/` when the first segment isn't `api/` or `developer/`.

4. **Tile-only upstream logging.** New `tile upstream=<URL> status=<N>
   ct=<ct>` log line in the proxy, fires for paths containing `/tiles/`
   or ending `.pbf`. Confirms upstream CDN behaviour; API key never
   logged.

5. **Vendored SDK fallback.** 2.2 MB bundle copied to
   `public/vendor/grabmaps.es.js`. `GrabMap.tsx` tries the CDN first,
   catches and falls back. `eslint.config.mjs` adds
   `public/vendor/**` to `globalIgnores` so ESLint doesn't lint the
   minified bundle.

6. **Geolocation origin.** One-shot `getCurrentPosition` on mount, 4 s
   timeout. On success, origin becomes `{ lngLat: [lng, lat], source:
   "geo" }`; otherwise stays `{ lngLat: ONE_NORTH_LNG_LAT, source:
   "fallback" }`. Route result stamps `originSource` so the UI label is
   stable even if GPS lands after the route resolves.

7. **Desktop-responsive sheet.** Bottom sheet was covering the route on
   desktop. Fix:
   - At `sm:` (≥640 px): sheet becomes `inset-auto bottom-4 right-4
     top-4 w-[420px]` — a right-aligned floating panel.
   - Close animation: `translateX(calc(100% + 16px))` on desktop vs
     `translateY(100%)` on mobile, picked via `matchMedia`.
   - Backdrop only shown on mobile.
   - `fitBounds` padding shifts ~460 px into `right` on desktop, ~360 px
     into `bottom` on mobile.

8. **Directions endpoint switched /direction → /navigation.** The
   `/direction` endpoint returns empty `legs[].steps[]` even with
   `steps=true`. The `/navigation` endpoint returns step-by-step turns
   with English `instruction` strings ("Head northwest on Portsdown
   Road", "Turn right onto Commonwealth Avenue", …) but **requires a
   `requestID` query param** (400 without it). One call to `/navigation`
   gives both geometry and steps, so we use that and skip `/direction`.

## Architecture guardrails (re-read before touching related code)

- **Server-only GrabMaps key.** `GRABMAPS_API_KEY` must never become
  `NEXT_PUBLIC_GRABMAPS_API_KEY`. Client hits only `/api/grabmaps/*`.
  The SDK is passed `setApiKey("proxied")` — a placeholder — because the
  real Bearer is attached by the proxy.
- **SDK surface.** `MapBuilder.build()` is **async** → returns a `GrabMap`
  wrapper → `.getMap()` gives the MapLibre map with `.on`, `.project`,
  `.addSource`, `.addLayer`, `.fitBounds`, `.isStyleLoaded`. No
  `Marker` / `maplibregl` export from the bundle — pins are React DOM
  overlays.
- **Polyline precision.** Always **1e-6** (polyline6). Range-check in
  `toLineString()` is load-bearing — don't bypass.
- **Coordinate orders.** Per `docs/grabmaps-api.md` §7 quick table:
  - MapLibre + GeoJSON + `setCenter` → `[lng, lat]`
  - HTTP POI / nearby / reverse-geo → `lat,lng` string
  - HTTP directions → repeated `lng,lat` (unless `lat_first=true`)
  - Library `client.routing.getRoute(start, end)` → `[lat, lng]`
- **React 19 strict rules.** No ref reads during render (map instance is
  held in `useState`, not a ref). No `setState` inside effect bodies
  (route is cleared synchronously in `handlePinSelect` / `handleClose`).
- **`next/image` for every image.** `picsum.photos` + `fastly.picsum.photos`
  are whitelisted in `next.config.ts` `remotePatterns`. Use
  `unoptimized` for small placeholder thumbs.
- **Proxy tile log.** Fires only for `/tiles/` or `.pbf` paths. If you
  need to log other paths, stay above the `isTile` branch and still
  scrub the Authorization header.

## File inventory (created / modified this session)

### New

| Path | Role |
|---|---|
| `app/api/grabmaps/[...path]/route.ts` | Catch-all GrabMaps proxy. Bearer attach, style.json URL rewrite, binary streaming, tile-only log. |
| `app/api/places/route.ts` | `GET /api/places` → merged real + mock list. |
| `app/api/places/[id]/posts/route.ts` | `GET /api/places/:id/posts` → posts for one place (empty for mocks). |
| `components/Map/GrabMap.tsx` | Map init, pin overlay, route layer, CDN→local SDK fallback. |
| `components/Chips/SuggestionChips.tsx` | Horizontally-scrollable chip row. |
| `components/Sheet/BottomSheet.tsx` | Responsive sheet (mobile bottom sheet → desktop right panel). |
| `components/Sheet/PlaceCard.tsx` | Title, badges, image strip, Route here, distance/duration, directions list. |
| `components/App.tsx` | Client shell: chip state, selection state, posts cache, origin + geolocation, route state. |
| `lib/types.ts` | Schema-aligned `Place`, `Post`, `PostPlaceLink`. |
| `lib/places.ts` | `UiPlace` type + `MOCK_PLACES` (4 mocks). |
| `lib/filters.ts` | `SUGGESTIONS`, `matchChip`, `highlightedIdsFor`. |
| `lib/data-source.ts` | Server module merging `data/real/*.json` with mocks into `UiPlace[]`. |
| `lib/directions.ts` | Polyline6 decoder, `fetchDirections`, step normalisation, formatters. |
| `data/real/place.json` | 1 real place (Haidilao Hot Pot · One-North). |
| `data/real/posts.json` | 4 posts for that place. |
| `data/real/links.json` | 4 `post_place_links` rows. |
| `public/vendor/maplibre-gl.css` | Vendored 65 KB. |
| `public/vendor/grabmaps.es.js` | Vendored 2.2 MB SDK bundle (CDN fallback). |

### Modified

| Path | Change |
|---|---|
| `app/page.tsx` | Server component → calls `getAllPlaces()`, renders `<App initialPlaces>`. |
| `app/layout.tsx` | Viewport meta; local `maplibre-gl.css` link. |
| `app/globals.css` | Minor resets + maplibre canvas rules. |
| `next.config.ts` | `images.remotePatterns` for `picsum.photos` + `fastly.picsum.photos`. |
| `eslint.config.mjs` | `globalIgnores(['public/vendor/**', …])`. |
| `.env.example` | Note that `GRABMAPS_API_KEY` stays server-only. |

## Upstream / known-flaky

- **Grab tile CDN returns intermittent 503 `text/plain`** on Singapore
  tiles (e.g. `/api/maps/tiles/v2/vector/karta-v3/14/12915/8133.pbf`) —
  observed as non-deterministic: the same tile 503s once and 200s on
  retry. The polyline fix eliminated the coordinate-driven false
  positives (z=7..12 Atlantic tiles) but this residual upstream flake
  remains. A bug report draft is in the chat history for user to submit
  to Grab devrel. Not worth adding proxy-level 5xx retries until we
  measure impact on the demo.
- **`/api/v1/maps/poi/v1/search` 503s in sandbox** — noted in the
  sibling pipeline handoff. Not used by the app (we only use
  `/place/v2/nearby`, `/eta/v1/navigation`, and `/style.json`).

## Overlap with the pipeline track (data layer)

The app reads hand-curated JSON under `data/real/*.json`. The pipeline
track produces pipeline-ready JSON under different names in `data/`.
The swap is mechanical — same entry point (`lib/data-source.ts`), same
downstream types:

| App track reads today | Pipeline track produces |
|---|---|
| `data/real/place.json` (1 place) | `data/places.grabmaps.json` (~11 places) |
| `data/real/posts.json` (4 posts) | `data/posts.enriched.json` (133 posts) |
| `data/real/links.json` (hand-authored) | (not produced yet — pipeline Stage 4 is out of scope) |

A future edit would: (a) rewrite `lib/data-source.ts` to load from the
pipeline outputs, (b) map the pipeline's camelCase field names to the
schema-aligned shape in `lib/types.ts`, (c) use `placeIdHint` as the
naive join key until Stage 4 links land.

## What's NOT done (save discovery time)

- **Real-data swap** — see the overlap table above.
- **Route alternatives** — `alternatives=true` not requested; single route.
- **Walking / transit profile** — driving only.
- **Voice / turn-by-turn playback** — directions are displayed as a
  static list, no auto-advance.
- **Route recompute when GPS arrives late** — if the user taps Route
  here before geolocation resolves, the fallback origin is used; later
  GPS arrival does NOT retroactively recompute. The UI label stays
  accurate to what was actually used ("from One-North").
- **Route clear UI** — the only way to clear a drawn route is to close
  the sheet or pick another pin.
- **Sheet collapse on mobile** — on very short viewports the sheet is
  still ~72 dvh; a manual collapse/expand handle was discussed but not
  built because `fitBounds` padding already keeps the route above the
  sheet.

## Natural next steps (in priority order)

1. Wire `lib/data-source.ts` to consume `data/places.grabmaps.json` +
   `data/posts.enriched.json`. Use the table in §8 as the field-mapping
   contract.
2. Pipeline Stage 5 (media downloads) → populate `Post.image_blob_paths`
   with local WebP paths instead of remote picsum URLs. Update
   `next.config.ts` if needed (local paths need no `remotePatterns`).
3. Optional: recompute the route when `origin` transitions from
   `fallback` → `geo` *if* a route is already showing. One `useEffect`
   guarded on `route.status === "ready" && route.originSource === "fallback"`.
4. Optional: replace `data/real/links.json` with pipeline Stage 4
   output once it exists.
5. Optional: add a single retry on 5xx in the GrabMaps proxy to absorb
   the intermittent tile flake. Measure first.
