# GrabHack — Social-layered Map Discovery

A map where every pin carries its own social proof. See a restaurant. See what people actually say about it on Xiaohongshu, TikTok, and Instagram — before you tap it.

**Track:** Discover the City (primary) · Smarter Places (secondary)
**Scope:** Single-day solo build · Real end-to-end pipeline · No mocks on the happy path

---

## TL;DR — rubric at a glance

| Rubric | Evidence in this project |
|---|---|
| **Technical merit** | 5-stage ingestion pipeline (59 places × 2,604 posts × LLM enrichment at 99.88% clean) · server-side GrabMaps Bearer proxy (zero keys in browser) · 3-branch chat controller that avoids LLM calls on ordinal + merge turns · polyline6 decoder with boundary range-check · forced tool-use (not free-form JSON parsing) · Foundry Claude integration via base-URL override · clean pipeline↔app separation mirrored on a PostGIS schema ready for one-afternoon load |
| **Polish** | Mobile-first at 375×812 with desktop right-panel adaptation · every image through `next/image` · chat suggestions rewritten after inspecting the dataset so zero queries return empty · correlation IDs on every route handler · `© Grab \| © OpenStreetMap` attribution preserved · `fitBounds` padding shifts per-breakpoint so the route is always visible |
| **Execution** | Real data end-to-end — real GrabMaps pins, real Xiaohongshu / TikTok / IG posts, real Claude Haiku 4.5 enrichments, real CDN-sourced hero images · every external dependency has a named fallback (CDN → vendored SDK, JustOneAPI → fixture, Anthropic → keyword extractor, geolocation → One-North) · scope cuts made on the right things (embeddings and Stage 4 scoring cut; ranker works without them) |
| **Wow factor** | The first prompt returns a real person's TikTok cover, not a grey placeholder · chat carries intent across turns (*"hotpot near me"* → *"cheaper"* → *"first one"* → *"how do I get there"* — each works on top of the last) · the GrabMaps SDK runs in the browser thinking it has a key (it gets the string `"proxied"`) — the real Bearer lives server-side only |

Every cell above maps to code in this repo. Paths are cited in the detailed sections below.

---

## The thesis

Maps today show you **where** a place is. They don't show you **what it feels like, what to order, or whether it's worth the detour.** That information lives on Xiaohongshu, TikTok, and Instagram — on feeds your map app can't see.

GrabHack closes that gap. Around the Grab offices in Singapore — One-North, Holland Village, Buona Vista, Ghim Moh — I pre-indexed **2,604 real social posts across 59 places**, linked each post to the correct map pin, enriched every post with an LLM-generated social-proof snippet, and built a conversational search layer on top so you can ask:

> *"Italian pasta dinner near Buona Vista"*

...and get back three places, each with a real TikTok / XHS hero image and a one-line reason drawn from what people have actually said.

**A map that knows how the city feels, not just where it is.**

---

## Track alignment

### Discover the City (primary)
The brief asks for "social maps where users share favorite spots" and "hyperlocal recommendations." That is the core product. I index hyperlocal content across three social platforms and surface it through a map-native UX — a multi-turn chat for fuzzy intents, per-place social carousels for the *why-go-there*, and pins that reveal a photo strip and citation before the user even taps.

### Smarter Places (secondary)
Every place page (the bottom sheet) is a richer POI than Grab's raw nearby response. It carries author handles, engagement counts, sentiment labels, praised menu items, platform provenance, and a deep link back to the original post — turning a flat POI into a mini reputation card.

### Why not Intelligent Mobility
Routing is wired — tap a pin, get turn-by-turn directions via `/eta/v1/navigation` — but it isn't the star. It's there so the demo feels complete, not because mobility was the track.

---

## 90-second live demo

1. Open the app. Map centers on **The Star Vista**. 59 pins across 4 neighborhoods, each with a real social image on its card.
2. Tap the **Ask for food** button (bottom-left FAB).
3. Pick the suggested prompt *"Italian pasta dinner near Buona Vista."*
4. Three cards appear: Pasta Fresca Da Salvatore, Ciao Bella, Pizza Express — each with a TikTok / IG cover image and a reason synthesised from actual user posts.
5. Tap the first result. Bottom sheet opens. Three real social posts with author handles, heart counts, platform chip, and a tap-through link to the original.
6. Tap **Route here.** A green line draws itself across the map; a turn-by-turn list appears in the sheet.
7. Return to chat. Say *"something cheaper."* The ranker merges the prior intent with a price bias; new results appear without repeating yourself. Say *"first one"* to pick, then *"how do I get there"* to route — both work without mentioning the place name.

Everything you see on the happy path is driven by **real pipeline data**. No mocks.

---

## Technical merit — engineering depth

### 1. A 5-stage ingestion pipeline, idempotent and crash-safe

| Stage | Script | Output | Count |
|---|---|---|---|
| 1 — Seed places | `scripts/seed-grabmaps.ts` | `data/places.grabmaps.json` | **59 places** |
| 2 — Fetch social | `scripts/ingest-social.ts` | `data/raw-posts.json` | 312 API responses |
| 3 — Parse to flat | `scripts/extract-posts.ts` | `data/posts.extracted.json` | **2,604 posts** |
| 3.5 — LLM enrich | `scripts/enrich-posts.ts` | `data/posts.enriched.json` | **2,604 enriched** (99.88% clean) |
| 5 — Media download | `scripts/download-media.ts` | `public/images/` | 36 hero covers |

Stages 4 (link-scoring) and 6 (embeddings) were deliberately cut — see *Built in a day* below.

- **Multi-center + landmark-priority seeding.** 7 search centers around Grab HQ + 5 landmark keywords (Timbre+, Star Vista, Rochester Mall…), deduped and distance-filtered to a 3 km radius. Pins cluster where people actually eat.
- **Forced tool-use LLM enrichment.** Claude Haiku 4.5 via Microsoft Foundry is constrained to a single `report_enrichments` tool whose JSON schema is the output contract — no free-form parsing, no regex salvage. Each post gets a 140-char social-proof snippet, a sentiment label, praised items (e.g. `["tomato broth", "hand-pulled noodles"]`), and a 0..1 place-confidence score. Crash-safe: flushes to disk every 8 completions.
- **Coverage.** 54 of 59 seed places (91%) have at least one high-confidence post.

### 2. A GrabMaps proxy that never leaks the API key to the browser

`app/api/grabmaps/[...path]/route.ts` is a catch-all server-side proxy. The client SDK is handed the placeholder string `"proxied"`; the real `GRABMAPS_API_KEY` is attached as `Authorization: Bearer …` on the server. The proxy:

- Normalises both `/api/grabmaps/…` and `/api/grabmaps/api/…` path shapes (the SDK's `transformRequest` is inconsistent across tile vs style requests).
- Rewrites `style.json` so every tile, glyph, and sprite URL stays same-origin.
- Streams binary `.pbf` tiles and PNG sprites through `NextResponse.body` without text coercion.
- Logs upstream URLs for tile paths only; the Bearer header is never logged.

### 3. A chat controller that avoids calling an LLM when it doesn't need to

`app/api/chat-search/route.ts` runs a three-branch ladder. Only Branch C invokes the LLM:

- **Branch A — pure actions.** Ordinal picks (`first one`, `the second`) and route phrases (`how do I get there`) short-circuit against `state.lastResults` and `state.selectedPlaceId`. Zero LLM calls.
- **Branch B — deterministic merges.** `cheaper`, `nearer`, `more romantic`, etc. apply hand-written delta rules on the existing intent — **only when prior intent exists.** A bug I caught mid-build: *"romantic hotpot near me"* used to hit merge on turn 1 via the `near me` sub-phrase, silently bypassing cuisine extraction. Fixed by gating merge on `state.intent`.
- **Branch C — LLM extraction.** Claude Haiku 4.5 with forced tool-use on a `report_intent` tool returns a structured `ExtractedIntent`. Fallback to keyword extractor if the API key is missing or throws. The **freshness heuristic** then decides: fresh cuisine / neighborhood terms *replace* prior intent wholesale; follow-up terms (`more`, `else`, `instead`) *merge* with prior.

A deterministic ranker (no LLM) scores candidates:

```
+3  cuisine tag match
+2  category-only cuisine hit
+2  neighborhood match
+1  per vibe matched in snippet
+2  per mustHave in snippet / praised items
+1  if any matched post is positive
+1  if local hero media exists
+1  price hint matches category keyword
-min(km, 3) * 0.4   (preferNearer — up to −1.2 at 3 km+)
```

Primary sort score desc, tiebreak distance asc. Fallback when nothing scores > 0: top-3 places with local hero media — the UI never shows an empty state.

### 4. Turn-by-turn routing with a hand-rolled polyline6 decoder

Grab's `/eta/v1/navigation` returns step-by-step instructions in a polyline6-encoded LineString. `lib/directions.ts` decodes with an explicit `1e-6` factor — a first-pass bug used `1e-5`, which sent `fitBounds` flying to mid-Atlantic and triggered a tile storm from Grab's CDN 503-ing in that region. The fix added a range-check in `toLineString()` that throws on any coord outside `[-90,90]` / `[-180,180]` so a regression fails loudly instead of silently. The bug story is in `docs/session-handoff-app-2026-04-24.md` §polyline precision.

### 5. Defensive coordinate discipline across four conventions

Four coordinate orders collide in this project. Each is scoped and documented:

| Surface | Order |
|---|---|
| MapLibre + GeoJSON + `setCenter` | `[lng, lat]` |
| HTTP POI / nearby / reverse-geo | `"lat,lng"` string |
| HTTP directions (repeated param) | `lng,lat` |
| Library `client.routing.getRoute` | `[lat, lng]` |

Miswiring this puts pins in Antarctica. I check at every boundary.

### 6. Secret hygiene audited before push

- Five server-only secrets (`GRABMAPS_API_KEY`, `JUSTONEAPI_KEY`, `GOOGLE_MAPS_API_KEY`, `ANTHROPIC_API_KEY`, two Postgres URLs). All loaded via `process.env.*`, none hardcoded.
- `.env*` and `/.claude/settings.local.json` in `.gitignore`; `.env` confirmed never committed in history.
- Every data file (`raw-posts.json`, `posts.extracted.json`, `posts.enriched.json`, `posts.media.json`, `places.grabmaps.json`) scanned for `sk-ant-*` / `sk-proj-*` / `AIza*` / `bm_*` / postgres connection strings — all clean.
- No `NEXT_PUBLIC_*` carries anything secret. The GrabMaps SDK gets the literal placeholder `"proxied"`; the real Bearer is attached inside the route handler.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  scripts/  (one-shot pipeline, JSON on disk)                │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐        │
│  │ seed-    │→│ ingest-  │→│ extract- │→│ enrich-  │        │
│  │ grabmaps │ │ social   │ │ posts    │ │ posts    │        │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘        │
│                                                  ↓          │
│                                         ┌──────────────┐    │
│                                         │ download-    │    │
│                                         │ media        │    │
│                                         └──────────────┘    │
└─────────────────────────────────────────────────────────────┘
                            │ data/*.json + public/images/
                            ↓
┌─────────────────────────────────────────────────────────────┐
│  Next.js App Router                                         │
│  ┌──────────────────┐   ┌─────────────────────────────┐     │
│  │ /api/grabmaps/*  │   │ /api/chat-search            │     │
│  │ (Bearer proxy,   │   │ (A/B/C branch ladder,       │     │
│  │  style rewrite,  │   │  Haiku 4.5 forced tool-use, │     │
│  │  tile streaming) │   │  ranker, stateful merge)    │     │
│  └──────────────────┘   └─────────────────────────────┘     │
│  ┌──────────────────┐   ┌─────────────────────────────┐     │
│  │ /api/places      │   │ /api/places/:id/posts       │     │
│  └──────────────────┘   └─────────────────────────────┘     │
│                                                             │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ lib/data-source.ts — merges places × posts × media    │  │
│  │ lib/chat-search.ts — types, ranker, intent merge      │  │
│  │ lib/anthropic.ts   — lazy, Foundry-ready SDK factory  │  │
│  │ lib/directions.ts  — polyline6 + step normaliser      │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
                            │
                            ↓
┌─────────────────────────────────────────────────────────────┐
│  React (mobile-first, 375×812 target)                       │
│  GrabMap       SDK init · pin overlay · route line          │
│  BottomSheet   bottom on mobile, right panel on desktop     │
│  ChatPanel     multi-turn, carries state across turns       │
│  PlaceCard     title · images · route · directions          │
└─────────────────────────────────────────────────────────────┘
```

**Clean separation, stated intentionally:**

- **Scripts** are idempotent, crash-safe, and independently re-runnable. Any stage can be re-run without losing downstream progress.
- **Secrets live server-side only.** No `NEXT_PUBLIC_*` key anywhere. The GrabMaps SDK is handed a placeholder and proxied through.
- **Data flows one way.** Pipeline → JSON artifacts → `lib/data-source.ts` → API route handlers → client components. No circular dependencies.
- **Schema-first.** `docs/schema.sql` defines PostGIS-native `GEOGRAPHY(POINT, 4326)` with GIST. The JSON shapes `lib/types.ts` consumes mirror that schema, so a Postgres load is a one-afternoon swap, not a rewrite.

---

## By the numbers

- **59** real GrabMaps-seeded places across One-North, Holland Village, Rochester, Ghim Moh
- **2,604** social posts from Xiaohongshu, TikTok, Instagram
- **2,604** LLM enrichments — **99.88% clean** (3 partial, 0 failed)
- **54 / 59** places with ≥1 high-confidence post (**91% demo coverage**)
- **36** social hero images downloaded from real platform CDNs to local disk
- **13** Star Vista tenants seeded (Beauty in The Pot, Nando's, Watami, Chibing, Pizza Express, Caffè Affogato…)
- **6** Timbre+ stall tenants seeded + the food court itself
- **4** coordinate conventions reconciled at their boundaries
- **3** social platforms ingested through a single `raw-posts.json` shape
- **2.2 MB** vendored GrabMaps SDK bundle, ESLint-ignored, used only when the CDN flakes
- **0** API keys exposed to the browser

---

## Polish — attention to detail

- **Mobile-first, not mobile-tolerated.** Designed at 375×812. Desktop adapts by swapping the bottom sheet for a 420 px right-aligned panel, and `fitBounds` padding shifts to `right: 460 px` on desktop and `bottom: 360 px` on mobile so the route is always visible.
- **Responsive sheet animations.** Mobile sheet slides on `translateY(100%)`; desktop panel slides on `translateX(calc(100% + 16px))` — picked via `matchMedia('(min-width: 640px)')`.
- **Every image goes through `next/image`**, including 64 px chat thumbs. `next.config.ts` whitelists only the CDNs that actually serve content.
- **Chat suggestions match the dataset.** The three suggested prompts were rewritten *after* inspecting what the pipeline produced — no prompt that returns zero results. Each lands on ≥3 real places.
- **Correlation IDs on every route handler.** Short `rid` prefix on all server logs; trivial to grep a single request across proxy + chat + places logs.
- **Attribution preserved.** `© Grab | © OpenStreetMap contributors` rendered per the GrabMaps rules, never hidden.
- **Empty-state never shown.** Ranker fallback always returns top-3 places with local hero media so the user gets something even when the intent doesn't match a cuisine tag.
- **Bug-for-bug compatibility with the GrabMaps SDK.** When the SDK emits malformed tile paths (missing inner `/api/`), the proxy re-adds it rather than asking the SDK to fix itself.

---

## Execution — delivering on the vision

- **Real data end-to-end.** No *"imagine if this worked."* The pipeline ran, the posts are real, the images come from real CDNs, the chat talks to a real LLM deployed through a real Foundry resource.
- **Scope cuts made on the right things, not the demo.** Embeddings and pgvector were the first things cut — keyword + tag + snippet ranking works without them. Stage 4 link-scoring was also cut; `placeIdHint` is the naive join, `placeConfidence ≥ 0.7` is the quality gate. Every cut is documented with a rationale.
- **Failure modes rehearsed.** Every external dependency has a named fallback:
  - Grab CDN flaky → vendored 2.2 MB SDK bundle (`public/vendor/grabmaps.es.js`)
  - JustOneAPI unreachable → fixture mode loads `docs/*.json` samples
  - Anthropic key absent → `keywordExtract()` keeps chat working
  - Geolocation denied → route origin defaults to One-North
  - Social CDN URL expired (403/404/410) → `heroImageFor()` falls back to the remote URL
- **One espresso-fuelled day. Solo. No teammates to parallelise with.** The README you are reading was the last thing written; the code it describes came first.

---

## Wow factor — the memorable moments

1. **The first prompt returns a real TikTok hero.** Not a grey placeholder. Not a stock photo. A real person's TikTok cover, downloaded and served from my own filesystem at `/images/tiktok/<id>/cover.jpg`.
2. **The chat carries intent across turns.** Say *"hotpot near me,"* then *"something cheaper,"* then *"first one,"* then *"how do I get there."* Each turn composes on the last. No turn repeats itself; the ranker does the work.
3. **The map never sees the API key.** The GrabMaps SDK runs in the browser thinking it has a key — the literal string `"proxied"`. Every single upstream request routes through a server handler that attaches the real Bearer. Same-origin, server-proxied, observable, swappable.
4. **Forced tool-use instead of JSON parsing.** Every LLM call constrains the model to emit a pre-defined tool invocation. Zero retry-on-malformed-JSON code; the model either emits the tool or the SDK throws.
5. **Foundry-ready, one config line.** Point `ANTHROPIC_BASE_URL` at `<resource>.services.ai.azure.com/anthropic` and the stock `@anthropic-ai/sdk` talks to Microsoft Foundry. No Foundry-specific SDK. Enterprise deployment as an env var.
6. **A bug story that improved the code.** The polyline5 → polyline6 discovery added a range-check that now protects against every future decoder regression. The fix is documented, the reason is preserved, the guard fails loudly.

---

## Built in a day — what was bootstrapped

One hackathon day, solo. Every shortcut below was intentional and is replaceable with a clear successor.

| Bootstrapped today | Why | Production path |
|---|---|---|
| JSON files on disk for places + posts | No migration risk; sub-ms reads | Postgres + PostGIS + pgvector (schema in `docs/schema.sql`) |
| `placeIdHint` as post↔place link | Stage 4 scoring would burn 3 hours | Rule-based scoring + LLM tiebreaker (`link-posts.ts`) |
| Local `public/images/` for media | Zero config | Azure Blob + signed URLs + Front Door CDN |
| Single fixed map center | No onboarding flow | User-chosen home + saved places |
| In-memory chat state | No session store | Postgres / Redis; transcript replay |
| One-shot pipeline runs | Re-run manually | Scheduled re-ingest; delta-aware; queue-backed |
| 3-branch chat controller | Predictable for demo | Multi-agent orchestration (see roadmap) |
| No auth / single user | Demo only | OAuth + per-user ranker + liked-places taste model |
| 2.2 MB vendored SDK fallback | CDN flaked during the workshop | Keep the fallback; add circuit breaker |
| `placeConfidence` as quality gate | Good enough for 91% coverage | Trained link-scoring classifier |

---

## What this becomes in production

Ideas I would ship given a quarter instead of a day, roughly in the order they would land.

### Intelligence
- **Agent orchestration for chat.** Today's A/B/C ladder is one file. Production: a router agent dispatches to specialist agents — a `PlaceFinder` over hybrid search (BM25 + pgvector + metadata filter), a `Summariser` that writes the card reason, a `Clarifier` for ambiguous intents (*"when you say 'cheap,' what budget?"*), and a `Router` that picks Grab mode (ride / delivery / walk).
- **Intelligent place scoring.** Bayesian prior on post volume, exponential decay on post age, cross-platform de-duplication (same dish shot from three angles), author-authority weighting (5 K/month vs 50/month), spam- and fake-post detection.
- **Hybrid retrieval.** pgvector on Haiku-embedded snippets, Postgres full-text on `name` + `praisedItems`, PostGIS for radius — combined via reciprocal rank fusion.
- **Multilingual sentiment at aspect level.** Today `enrich-posts.ts` translates zh → en once per snippet. Production: sentiment per language, per aspect (food / service / atmosphere / value).

### Data breadth
- **More platforms.** Google Reviews (with star ratings), Lemon8, RED / Douyin, YouTube Shorts, Tripadvisor, TheSmartLocal, Burpple.
- **Review stars fused with social sentiment.** Google's 4.2★ averaged against TikTok's trending score and XHS's recency-weighted praise count becomes a composite **Vibe score** that updates weekly.
- **Live trending heatmap.** Weekly posting velocity per place overlays the map. Places heating up this week visually pulse.
- **User-generated layer.** Authenticated users pin their own posts to places. Submissions go through the same enrichment + link-scoring pipeline as scraped posts.

### Platform
- **Postgres + PostGIS + pgvector** everywhere. `GEOGRAPHY(POINT)` with GIST, `ST_DWithin` for radius, `<->` for kNN. The schema is already authoritative.
- **Azure Blob for media**, signed URLs with short TTL, Front Door CDN in front.
- **Scheduled re-ingest.** Daily deltas per place, not bulk re-runs. Queue-backed, delta-aware.
- **Observability.** OpenTelemetry traces from the React click through the API route, into the pipeline's fetchers, and out to JustOneAPI / Anthropic. One request ID end-to-end.
- **Rate-limit + cost guardrails.** Anthropic token budget per user per day, circuit breaker on JustOneAPI 302 (rate limit) and 601 (no balance).

### Mobility tie-in
- **Grab driver side.** Hotspot heatmap of where posts are spiking right now — drivers pre-position near trending pickup areas.
- **Mode-aware routing.** Walking vs MRT vs Grab — chat asks *"how far are you willing to walk?"* and the ranker biases accordingly.
- **ETA-aware recommendations.** *"I have 35 minutes for lunch"* → only places where you can get there, order, eat, and get back in time.

---

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 |
| Map | GrabMaps SDK (MapLibre-based) with local CDN-fallback bundle |
| Server | Next.js Route Handlers (Node 22 runtime) |
| LLM | Claude Haiku 4.5 via Microsoft Foundry (`@anthropic-ai/sdk` + `baseURL` override) |
| Social data | JustOneAPI — Xiaohongshu, TikTok, Instagram |
| Directions | GrabMaps `/api/v1/maps/eta/v1/navigation` — polyline6 |
| Data (today) | JSON under `data/` |
| Data (prod path) | Azure PostgreSQL Flexible Server + PostGIS + pgvector |
| Media (today) | `public/images/**/*.{webp,jpg,png}` |
| Media (prod path) | Azure Blob + Azure Front Door |
| Deploy | Vercel preview URLs (QR-shareable for mobile testing) |

---

## Local development

### Prerequisites
- Node 22+ with `tsx` available (globally or via `npx tsx`)
- Secrets in `.env.local`:

```bash
GRABMAPS_API_KEY=bm_...
JUSTONEAPI_KEY=...
ANTHROPIC_API_KEY=...
ANTHROPIC_BASE_URL=https://<foundry>.services.ai.azure.com/anthropic   # optional — Foundry only
ANTHROPIC_MODEL=claude-haiku-4-5                                       # optional
```

Everything starting with `NEXT_PUBLIC_` is safe to ship; everything else is server-only.

### Run the pipeline (optional — data is already committed)
```bash
tsx scripts/seed-grabmaps.ts       # Stage 1    — 59 places, ~30 s
tsx scripts/ingest-social.ts       # Stage 2    — JustOneAPI fetch, ~2 min
tsx scripts/extract-posts.ts       # Stage 3    — pure parser, ~1 s
tsx scripts/enrich-posts.ts        # Stage 3.5  — Haiku via Foundry, ~15 min
tsx scripts/download-media.ts      # Stage 5    — hero covers, ~1 min
```
Each stage is independently re-runnable. `FORCE=1` bypasses caches; `FIXTURE=1` on Stage 2 skips JustOneAPI and uses `docs/*.json` samples.

### Run the app
```bash
npm install
npm run dev
```
Open `http://localhost:3000`. Map centers on **The Star Vista**.

---

## Repo layout

```
app/              Next.js App Router + route handlers (GrabMaps proxy, chat, places)
components/       Map, Chat, Sheet, App shell
lib/              Pure logic — data source, chat search, anthropic, directions
scripts/          5-stage ingestion pipeline (idempotent, crash-safe)
data/             JSON artifacts produced by the pipeline
public/images/    Downloaded social hero covers
docs/             Pipeline spec, schema, GrabMaps API reference, session handoffs
.claude/          Subagents (grabmaps-expert, db-explorer, log-investigator) + skills
```

---

## Credits

- **GrabMaps** for the SDK, the workshop, and answering every *"does this endpoint do X?"* question on the day.
- **Anthropic Claude Haiku 4.5** for enrichment and intent parsing — forced tool-use is the secret sauce.
- **JustOneAPI** for three parallel social endpoints that all speak the same auth convention.
- **OpenStreetMap contributors** for the underlying map data served through Grab's tiles.

---

Built over one espresso-fuelled day — 24 April 2026 — by Klaus Zhou.
