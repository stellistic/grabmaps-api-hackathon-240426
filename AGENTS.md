# GrabHack — Social-layered Map Discovery

Map discovery app for the GrabMaps hackathon. Shows restaurants around One-North
(3 Media Close, radius 5km) with a social-proof layer — real posts from
Xiaohongshu, TikTok, and Instagram attached to each place.

**Time budget**: single hackathon day. Ship > perfect. Cut before you polish.

## Stack

- **Frontend**: Next.js (App Router) + TypeScript, Tailwind, shadcn/ui — **mobile-first**
- **Map**: GrabMaps web SDK (MapLibre-based); fallback to MapLibre GL JS with Grab tiles
- **DB**: Azure Database for PostgreSQL Flexible Server + PostGIS
- **Social data**: JustOneAPI (XHS, TikTok, IG endpoints)
- **Images**: WebP on local filesystem under `public/images/` for today; Azure Blob later
- **Deploy**: Vercel (preview URLs shareable as QR codes for mobile testing)
- **LLMs**: Claude Haiku 4.5 for intent parsing and post-place linking tiebreakers

## Hard constraints

- `places.location` is `GEOGRAPHY(POINT, 4326)` with GIST index. **Never** plain `lat/lng` columns — all geo queries go through PostGIS (`ST_DWithin`, `<->`).
- Server-only secrets: JustOneAPI key, GrabMaps key, DB connection string, Anthropic key. Never leak into client components.
- Mobile viewport is the design target. Test at 375×812. Desktop is "doesn't break."
- Every image served via `next/image` with explicit `width`/`height` or `fill` + aspect-ratio container.

## Directory layout

```
app/              Next.js App Router pages + route handlers
components/       React components (Map/, Sheet/, Swiper/)
lib/              DB client, JustOneAPI client, GrabMaps client, embeddings helpers
scripts/          Standalone Node/Python scripts (ingestion, seeding, utilities)
  ├── seed-google.ts       Pull places from Google Places API
  ├── ingest-social.ts     Fetch XHS/TikTok/IG posts per place
  ├── link-posts.ts        Rule-based scoring + LLM tiebreaker
  ├── download-media.ts    Fetch + WebP + resize images
  └── reconcile-grab.ts    Swap Google IDs → GrabMaps IDs (Friday only)
docs/             Longer-form references (read only when relevant)
  ├── schema.sql           Source of truth for DB schema
  ├── pipeline.md          Ingestion pipeline stage-by-stage spec
  ├── demo-script.md       90-second pitch + hero query
  └── grabmaps-api.md      GrabMaps endpoints observed during workshop
data/             Intermediate artifacts (raw JSON dumps, spot-check labels)
```

## Working agreements

- **Read `docs/pipeline.md` before touching anything under `scripts/`.** The pipeline has 6 stages with specific input/output contracts.
- **Read `docs/schema.sql` before writing any query.** Column names and types are authoritative there.
- **Ask before installing new deps** — use what's already in package.json when possible.
- **Prefer server components + route handlers over client fetches** — no secrets leave the server.
- **No custom CSS** — Tailwind classes or shadcn components. Today is not the day.
- **Use `next/image`** for every image. It's a correctness issue, not a style preference.
- **Correlation IDs**: every route handler generates a short `rid` and prefixes all logs with it. Helps when debugging live.

## Coordinate order gotcha

Every map library uses `[lng, lat]`, not `[lat, lng]`. GeoJSON convention. Miswiring
this puts pins in Antarctica. PostGIS `ST_MakePoint(lng, lat)` also. Stay consistent.

## PostGIS extension note

Before schema DDL runs, PostGIS must be allow-listed in Azure server parameters
(`azure.extensions` → add `POSTGIS` → restart). Then `CREATE EXTENSION IF NOT EXISTS postgis;`.
Skip this and the DDL errors with a confusing "extension not allow-listed" message.

## What to cut first when behind

Ranked by what to drop:
1. pgvector / embeddings — not on critical path
2. LLM re-ranking in search — keyword match is fine
3. Full-screen swiper — bottom sheet alone demos well
4. Second GrabMaps endpoint beyond Places/Autocomplete
5. Reduce places from ~100 to ~30 in a tight geography

Do **not** cut: map + pins + social images on cards. That's the thesis.

## Codex operating rules

- Read docs/grabmaps-api.md before changing any GrabMaps map, search, nearby, reverse-geo, routing, or MCP code.
- For GrabMaps work, use the grabmaps-expert skill if available.
- First milestone is map rendering; do not build ingestion before map renders.
- Keep secrets in .env.local and server-side code unless a variable is explicitly NEXT_PUBLIC_.
- Always run npm run lint and npm run build after code changes when practical.

## Further reading (load only when relevant)

- `docs/pipeline.md` — ingestion pipeline design (read before script work)
- `docs/schema.sql` — DB schema (read before writing queries)
- `docs/demo-script.md` — narrative + hero query (read at hour 6)
- `docs/grabmaps-api.md` — GrabMaps endpoint reference (read before calling APIs)

## GrabMaps implementation rules

- Local authority: `docs/grabmaps-api.md`, generated from the official GrabMaps Skill/docs. Read it before changing any GrabMaps code.
- Auth: protected calls use `Authorization: Bearer <API_KEY>`. Never log the key.
- Map style: fetch `https://maps.grab.com/api/style.json` with Bearer, parse JSON, and pass the object into MapLibre. Do not use undocumented `?key=` style URLs.
- Coordinates: MapLibre and `MapBuilder.setCenter` use `[lng, lat]`; POI/nearby/reverse-geo HTTP `location` uses `lat,lng`; HTTP directions use repeated `lng,lat` unless `lat_first=true`; library `client.routing.getRoute` uses `[lat,lng]`.
- Nearby radius is kilometres, not metres.
- Directions endpoint for map geometry is `/api/v1/maps/eta/v1/direction` with `overview=full`.
- Keep attribution enabled: `© Grab | © OpenStreetMap contributors`.
- Route protected GrabMaps calls through server-side route handlers unless explicitly making a browser-visible demo trade-off.
