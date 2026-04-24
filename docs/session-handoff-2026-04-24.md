# Ingestion pipeline session handoff — 2026-04-24

Context for the next chat to continue without re-deriving the shape of the
pipeline. Read `CLAUDE.md`, `docs/pipeline.md`, and `docs/schema.sql` alongside
this.

## TL;DR

Stages 1, 2, 3, and 3.5 of the ingestion pipeline are built, running, and have
produced a **full demo-ready dataset**. All four read/write JSON under `data/`
(no Postgres yet).

- **Stage 1** `scripts/seed-grabmaps.ts` → `data/places.grabmaps.json` — **59 places**
  across 4 Grab-office-adjacent neighborhoods (One-North, Holland Village,
  Rochester/Buona Vista, Ghim Moh). Includes 13 Star Vista tenants.
- **Stage 2** `scripts/ingest-social.ts` → `data/raw-posts.json` — 312 API-response rows.
- **Stage 3** `scripts/extract-posts.ts` → `data/posts.extracted.json` — **2,604 posts**.
- **Stage 3.5** `scripts/enrich-posts.ts` → `data/posts.enriched.json` — **2,604 enriched**
  (3 partial, 0 failed). 54 of 59 seed places have ≥1 high-confidence post (91%).
- **Stages 4, 5, 6** not built (scoring, media download, embeddings).

Landmarks explicitly covered: **Timbre+ One North** (25 high-conf posts) plus 5
stall tenants, **The Star Vista mall + 12 individual tenants** (290 high-conf
posts — Beauty in The Pot, Nando's, Cedele, Pizza Express, Chibing, Caffè
Affogato, Watami, Guzman y Gomez, Subway, Redman, Crave, KFC), **Pasta Fresca
at Rochester Mall**, plus the usual Holland V / One-North cluster.

The enrichment stage runs against a **Microsoft Foundry Claude deployment**, not
the direct Anthropic API. It speaks the native `/v1/messages` wire protocol, so
the stock `@anthropic-ai/sdk` works with just a `baseURL` override — no
Foundry-specific SDK needed.

## What got built this session

1. **Stage 1 swapped from Google Places → GrabMaps.** User asked to drop Google.
   Uses both `GET /api/v1/maps/place/v2/nearby` and `GET /api/v1/maps/poi/v1/search`.
   Radius is in **kilometres**, not metres. Multi-center sweep + distance filter
   (see #6 below) seeds **50 places** across 4 neighborhoods around the Grab
   office at `1.3008, 103.7881`.

2. **Food-place post-filter added to Stage 1.** GrabMaps nearby returns all POI
   types (stations, residential, GrabFood lockers, vending machines
   miscategorised as `food and beverage`). Filter logic in
   `scripts/seed-grabmaps.ts` → `isFoodPlace()`:
   - `business_type === "food and beverage"` OR
   - `category` starts with `"food and beverage"` or contains `"restaurant"` OR
   - Any `categories[].category_name` matches
   - Plus name-regex exclusion: `/\b(locker|vending|machine|atm|kiosk)\b/i`

   Applied both to new candidates and to entries re-loaded from a prior run
   (stale non-food rows get dropped on re-run).

3. **Stages 2 + 3 wired to JustOneAPI.** Actual endpoints + request shapes
   confirmed against 3 real sample responses the user dropped in `docs/`:
   - XHS: `/api/xiaohongshu/search-note/v3` → `data.items[].note`
   - TikTok: `/api/tiktok/search-post/v1` → `data.search_item_list[].aweme_info`
   - IG: `/api/instagram/search-reels/v1` → `data.data.items`
   - Auth: `?token=<key>` query param (not header). Check `body.code === 0`.
   - Rate limit = `code: 302`. Bad token = `code: 100`. No balance = `code: 601`.
   - Fixture mode: if `JUSTONEAPI_KEY` unset or `FIXTURE=1`, load
     `docs/*.json` samples as stand-in raw responses (so Stage 3 still runs).

4. **Stage 3.5 enrichment (new).** LLM pass turning metadata into
   surfaceable social-proof strings. Claude Haiku 4.5 via Anthropic SDK with
   forced tool-use on a single `report_enrichments` tool. Output is a nested
   `enrichment: { … }` object appended to every extracted post — existing
   fields (`postUrl`, `imageUrls`, `authorHandle`, `placeIdHint`) pass through
   verbatim.

5. **Microsoft Foundry integration.** User's deployment:
   `https://fem-bsd-sandbox-resource.services.ai.azure.com/anthropic/v1/messages`
   — deployment name `claude-haiku-4-5`, API-key auth. Since Foundry exposes
   the native Anthropic wire protocol under `/anthropic`, the stock SDK works
   with `new Anthropic({ apiKey, baseURL })` — no `@anthropic-ai/foundry-sdk`
   needed.

6. **Multi-center seed strategy (replaces original single-center nearby).**
   User flagged that pins were clustering in only 2 areas and asked to spread
   coverage around the Grab office. `scripts/seed-grabmaps.ts` now:
   - Sweeps **7 `SEED_CENTERS`** (The Star Vista mall, One-North, Buona Vista,
     Rochester/Fusionopolis, Holland Village, Ghim Moh/Holland Drive, Kent
     Ridge/Science Park) each with its own `radiusKm`.
   - Applies a **distance filter** (`MAX_DISTANCE_KM = 3` from Grab HQ,
     `GRAB_HQ = {1.3008, 103.7881}`) via Haversine — drops any candidate (or
     previously-cached row) more than 3 km from the office so pins don't float
     off the demo map.
   - Runs **keyword searches FIRST, then nearby** so explicitly-named landmarks
     (Timbre+, Star Vista, Rochester Mall) claim slots before the generic
     nearby sweep fills the `MAX_PLACES` budget.
   - **Landmark-priority insertion**: candidates whose `formatted_address`
     matches `"Vista Exchange Green"` (the Star Vista mall address) are sorted
     to the front of the insertion queue so they claim `MAX_PLACES` slots
     ahead of generic nearby hits.
   - Keyword `fetchKeyword()` limit is `40` (was 20) so mall-scoped queries
     don't truncate their long tail.
   - `MAX_PLACES` default now **60** (bumped from 50).
   - Result: 59 places across One-North (15) / Holland Village (14) /
     Rochester (27, incl. 13 Star Vista tenants) / Ghim Moh (3).

## File inventory (created or modified this session)

| Path | Role |
|---|---|
| `scripts/_lib/env.ts` | Tiny `.env`/`.env.local` loader (no dotenv dep). `line.trim()` so leading whitespace in env files is tolerated. |
| `scripts/_lib/io.ts` | `readJson`, atomic `writeJsonAtomic`, `dataPath`, `DATA_DIR`. |
| `scripts/_lib/cache-key.ts` | sha1-based cache key for JustOneAPI row dedup. |
| `scripts/_lib/anthropic.ts` | Haiku 4.5 client + `report_enrichments` tool schema + `enrichBatch()`. Reads `ANTHROPIC_BASE_URL` + `ANTHROPIC_MODEL` from env. |
| `scripts/seed-grabmaps.ts` | Stage 1 — multi-center GrabMaps nearby + landmark-priority keyword search + food filter + 3km distance filter from Grab HQ. |
| `scripts/ingest-social.ts` | Stage 2 — JustOneAPI XHS/TikTok/IG + fixture fallback. |
| `scripts/extract-posts.ts` | Stage 3 — pure parser. Linter shifted output to camelCase + `data/posts.extracted.json`. |
| `scripts/enrich-posts.ts` | Stage 3.5 — LLM enrichment loop. |
| `docs/pipeline.md` | Updated: Stage 1 rewritten for GrabMaps, Stage 3.5 section added, Friday-swap section marked obsolete. |
| `.env.example` | Added `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL`. |
| `package.json` | Added `@anthropic-ai/sdk` (user-approved install). |

## Data shapes

### Place (`data/places.grabmaps.json`) — 50 rows

```ts
{
  id: "grab:IT.xxx",              // place_id in downstream refs
  source: "grabmaps",
  sourceId: "IT.xxx",
  grabmapsPlaceId: "IT.xxx",
  name: "Timbre+ One North",
  formattedAddress: "73A Ayer Rajah Crescent, Singapore, 139957",
  lat: 1.2972,
  lng: 103.7878,
  neighborhood?: "One-North" | "Holland Village" | "Ghim Moh" | "Rochester",
  category?: "food and beverage::food court",
  cuisineTags: ["hawker"],
  raw: { ...full GrabMaps POI... }
}
```

### Raw post (`data/raw-posts.json`) — one entry per API call

```ts
{
  cacheKey: "sha1[0:16]",
  placeIdHint: "grab:IT.xxx",
  platform: "xhs" | "tiktok" | "ig",
  query: "Restaurant Aisyah",
  response: { code: 0, data: {...} },   // full JustOneAPI body
  fetchedAt: "2026-04-24T..."
}
```

### Extracted post (`data/posts.extracted.json`) — 2,126 rows

```ts
{
  id: "tiktok:7614071906634943752",       // NOTE: colon, not dash
  platform: "tiktok",
  sourcePostId: "7614071906634943752",
  placeIdHint: "grab:IT.0RZWVM2QFGE53",   // join key → places.grabmaps.json.id
  authorHandle?: "@mrbeansingapore_",
  title?: "...",
  description?: "...",
  language: "en" | "zh",
  postUrl?: "https://...",                // TikTok always; IG iff `code`; XHS iff `xsec_token`
  imageUrls: ["https://..."],
  postLocation?: { lat, lng, name },      // mostly IG
  raw: { ... }                             // platform-native object
}
```

### Enriched post (`data/posts.enriched.json`)

Every extracted field preserved, plus:

```ts
enrichment: {
  socialProofSnippet: string;       // 1 English sentence, <=140 chars
  praisedItems: string[];           // ["tomato broth", "hand-pulled noodles", ...]
  sentiment: "positive" | "mixed" | "negative";
  translationEn?: string;           // only when language !== "en"
  placeConfidence: number;          // 0..1, text-signal only
  negativeSignals: string[];        // ["jb","malaysia","kl",...]
  model: "claude-haiku-4-5" | "fallback-heuristic";
  enrichedAt: string;               // ISO
  skipReason?: string;              // "api_error: ...", "partial_response", "no_api_key_fallback"
}
```

## Env setup

User has a Foundry deployment. The `.env` already contains:

```bash
ANTHROPIC_API_KEY=<Foundry key>
ANTHROPIC_BASE_URL=https://fem-bsd-sandbox-resource.services.ai.azure.com/anthropic
ANTHROPIC_MODEL=claude-haiku-4-5
GRABMAPS_API_KEY=bm_...        # present
JUSTONEAPI_KEY=...             # present
```

**`ANTHROPIC_BASE_URL` stops at `/anthropic`** — the SDK appends `/v1/messages`.
If a future edit sends requests to `/anthropic/v1/messages/v1/messages`, that's
the bug.

## How to run end-to-end

```bash
tsx scripts/seed-grabmaps.ts                      # default MAX_PLACES=50, 6 centers + 5 keywords, 3km filter
MAX_PLACES=50 tsx scripts/ingest-social.ts        # match seed cap; ~4 queries × 50 places
tsx scripts/extract-posts.ts                      # pure parse, free, ~1s
tsx scripts/enrich-posts.ts                       # Haiku 4.5 via Foundry, ~52 batches, 15-20 min

# Idempotency / escape hatches
FORCE=1 tsx scripts/enrich-posts.ts               # re-enrich everything
FIXTURE=1 tsx scripts/ingest-social.ts            # skip JustOneAPI, use docs/*.json
ENRICH_BATCH_SIZE=5 tsx scripts/enrich-posts.ts   # smaller batches for rate-limit smoke test
MAX_PLACES=30 tsx scripts/seed-grabmaps.ts        # smaller demo set
MAX_DISTANCE_KM=5 tsx scripts/seed-grabmaps.ts    # wider geographic radius
```

All stages are independently re-runnable. Each one loads prior output and
merges / dedupes before writing, so mid-run failures don't lose progress
(Stage 3.5 writes after every batch). Re-running `seed-grabmaps.ts` with a
smaller radius will **drop** previously-cached places that fall outside — the
dropped places' posts in `posts.enriched.json` become harmless orphans.

## Known quirks / tech debt

1. **GrabMaps `/api/v1/maps/poi/v1/search` was 503-flaky earlier, now works.**
   Previous session got "no healthy upstream" consistently; the latest run got
   clean results for all 5 keyword queries. Stage 1 still tolerates per-endpoint
   failures, so if it goes down again the nearby sweep alone is enough to keep
   the pipeline moving (just with less landmark precision).

2. **Orphan `placeIdHint` rows in `posts.enriched.json`.** The distance filter
   (`MAX_DISTANCE_KM=3` around Grab HQ) dropped 18 out-of-area places from
   `places.grabmaps.json` (Restaurant JAG, Aisyah, Fizz, etc. — all 5-10 km
   east in Tanjong Pagar / Chinatown / Orchard). Their enriched posts are still
   in the file with `placeIdHint` pointing to places that no longer exist in
   the seed. UI joins naturally drop these (LEFT JOIN semantics). 268 of the
   1,061 high-conf posts are orphan — non-demo-visible but bloating the file.
   Tech debt: `scripts/prune-orphans.ts` one-liner would clean them up if the
   file size matters.

3. **`postUrl` optional for XHS/IG.** XHS only emits it when `xsec_token` is
   present in the raw note; IG only when `code` is present. UI should hide the
   "Open post" button when `postUrl` is undefined. Tech debt: Stage 3 could
   try a token-less XHS URL (`https://www.xiaohongshu.com/explore/<id>`) as a
   best-effort fallback.

4. **Prompt caching on Haiku 4.5 needs 4096+ tokens** in the cached prefix.
   Our system prompt is ~500 tokens, so `cache_control: {type: "ephemeral"}`
   is set but won't actually fire. Harmless — when prefix grows past 4K it'll
   start caching. Check `response.usage.cache_read_input_tokens` to verify.

5. **`place_id` scheme is `"grab:<poi_id>"` strings, not UUIDs.** Fine for
   JSON-only mode; if we later load into Postgres, the schema's
   `UUID PRIMARY KEY DEFAULT gen_random_uuid()` will generate real UUIDs and
   `source_id`/`grabmaps_place_id` will carry the original string.

6. **`@anthropic-ai/foundry-sdk` exists but isn't used.** Only needed for
   Entra ID / Azure AD keyless auth. API-key auth works with the stock SDK +
   `baseURL` override, which is what the user opted into.

7. **`tsx` is not in `devDependencies`.** Scripts are run via `tsx` directly
   (user has it somewhere — global install or a separate install). If a
   reproducibility issue comes up, adding `tsx` as a devDep is a one-line fix.

8. **Linter reshaped some scripts mid-session.** `extract-posts.ts`,
   `ingest-social.ts`, and `seed-grabmaps.ts` all went through a linter pass
   that changed output paths (`data/posts.json` → `data/posts.extracted.json`,
   `data/raw_posts.json` → `data/raw-posts.json`, `data/places.json` →
   `data/places.grabmaps.json`) and flipped field naming to camelCase
   (`place_id` → `id`, `source_id` → `sourceId`, etc.). All downstream scripts
   and this doc use the camelCase / hyphenated-filename shape.

## Current dataset snapshot (as of last run)

| Stage | Output | Count |
|---|---|---|
| Seed | `data/places.grabmaps.json` | **59 places** |
| Ingest | `data/raw-posts.json` | 312 API-response rows |
| Extract | `data/posts.extracted.json` | **2,604 posts** |
| Enrich | `data/posts.enriched.json` | **2,604 enriched** (99.88% clean: 3 partial, 0 failed) |

**High-confidence (`placeConfidence >= 0.7`) per neighborhood, seed places only:**

| Neighborhood | Seed places | High-conf posts |
|---|---|---|
| Rochester / Buona Vista / Star Vista | 27 | 433 |
| One-North (incl. Timbre+) | 15 | 152 |
| Holland Village | 14 | 132 |
| Ghim Moh | 3 | 45 |

**54 of 59 seed places have ≥1 high-conf post (91% demo coverage).** Places
that came back empty tend to be very generic franchise names (Cheers,
7-Eleven) where JustOneAPI returns unrelated content.

Top-yield landmarks:
- **Star Vista tenants (new):** Nando's (31), Chibing (31), Cedele (30),
  Pizza Express (28), Caffè Affogato (27), Beauty in The Pot (26), Redman
  (22), Subway (21), Watami (20), Guzman y Gomez (19), The Star Vista (18),
  Crave (13), KFC (4). **290 total high-conf across 13 places.**
- **Timbre+:** Timbre+ One North (25), Timbre+ 2 Mix & Match (24), Mr Biryani
  (21), Each A Cup (20), Two Wings (9), Momo Power Burger (7).
- **Others:** SG Prata (30), Cali Park Avenue Rochester (26), Awfully
  Chocolate Holland V (25), KOI Thé Buona Vista (23), Lola's Holland V (22).

## What's NOT done (out of scope so far)

- **Stage 4** `link-posts.ts` — rule-based post→place scoring + LLM tiebreaker.
  `enrichment.placeConfidence` is designed to be an input signal for it.
- **Stage 5** `download-media.ts` — WebP conversion to `public/images/`.
  `image_blob_paths` is currently always `[]`.
- **Stage 6** `embed-posts.ts` — explicitly cut per `CLAUDE.md`.
- **Postgres load.** Everything is JSON under `data/`. Schema in
  `docs/schema.sql` is authoritative when the time comes.
- **UI integration.** `lib/data-source.ts` still serves mocks from
  `lib/places.ts` + `data/real/posts.json`. Swapping it to read
  `data/posts.enriched.json` + `data/places.grabmaps.json` is the next
  obvious piece of work.

## Natural next steps (in priority order)

1. **Swap the UI data source** to read from `data/posts.enriched.json` +
   `data/places.grabmaps.json`. This unblocks the demo without Stage 4/5.
   The 382 → **793** high-conf posts across 44 places (+268 orphan rows
   that the UI will ignore) are the candidate pool for rendering.
2. **Stage 5 media download**, at least for the top-N-per-place posts the UI
   actually renders. CDN URLs expire so some will need `media_status=expired`.
3. **Orphan prune** (optional, file-size only): drop enriched rows whose
   `placeIdHint` isn't in the current seed. ~3 lines of code.
4. **Stage 4 linking** — only needed if we want tighter control over which
   posts show on which place card. Today's MVP uses `placeIdHint` as a
   naive link and `placeConfidence >= 0.7` as a quality cut.
