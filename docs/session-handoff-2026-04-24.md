# Ingestion pipeline session handoff — 2026-04-24

Context for the next chat to continue without re-deriving the shape of the
pipeline. Read `CLAUDE.md`, `docs/pipeline.md`, and `docs/schema.sql` alongside
this.

## TL;DR

Stages 1, 2, 3, and 3.5 of the ingestion pipeline are built and running. All
four read/write JSON under `data/` (no Postgres yet). The thesis is intact:
real posts with social-proof snippets attached to each One-North restaurant.

- **Stage 1** `scripts/seed-grabmaps.ts` → `data/places.grabmaps.json`
- **Stage 2** `scripts/ingest-social.ts` → `data/raw-posts.json`
- **Stage 3** `scripts/extract-posts.ts` → `data/posts.extracted.json`
- **Stage 3.5** `scripts/enrich-posts.ts` → `data/posts.enriched.json` (new this session)
- **Stages 4, 5, 6** not built (scoring, media download, embeddings)

The enrichment stage runs against a **Microsoft Foundry Claude deployment**, not
the direct Anthropic API. It speaks the native `/v1/messages` wire protocol, so
the stock `@anthropic-ai/sdk` works with just a `baseURL` override — no
Foundry-specific SDK needed.

## What got built this session

1. **Stage 1 swapped from Google Places → GrabMaps.** User asked to drop Google.
   Uses `GET /api/v1/maps/place/v2/nearby` (only working endpoint — keyword
   `/api/v1/maps/poi/v1/search` returns 503 "no healthy upstream" in
   sandbox). Radius is in **kilometres**, not metres. Seeds ~30 places around
   One-North (`1.3008, 103.7881`), filtered down to ~11 real F&B places after
   the food-place filter.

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

## File inventory (created or modified this session)

| Path | Role |
|---|---|
| `scripts/_lib/env.ts` | Tiny `.env`/`.env.local` loader (no dotenv dep). `line.trim()` so leading whitespace in env files is tolerated. |
| `scripts/_lib/io.ts` | `readJson`, atomic `writeJsonAtomic`, `dataPath`, `DATA_DIR`. |
| `scripts/_lib/cache-key.ts` | sha1-based cache key for JustOneAPI row dedup. |
| `scripts/_lib/anthropic.ts` | Haiku 4.5 client + `report_enrichments` tool schema + `enrichBatch()`. Reads `ANTHROPIC_BASE_URL` + `ANTHROPIC_MODEL` from env. |
| `scripts/seed-grabmaps.ts` | Stage 1 — GrabMaps nearby + keyword search + food filter. |
| `scripts/ingest-social.ts` | Stage 2 — JustOneAPI XHS/TikTok/IG + fixture fallback. |
| `scripts/extract-posts.ts` | Stage 3 — pure parser. Linter shifted output to camelCase + `data/posts.extracted.json`. |
| `scripts/enrich-posts.ts` | Stage 3.5 — LLM enrichment loop. |
| `docs/pipeline.md` | Updated: Stage 1 rewritten for GrabMaps, Stage 3.5 section added, Friday-swap section marked obsolete. |
| `.env.example` | Added `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL`. |
| `package.json` | Added `@anthropic-ai/sdk` (user-approved install). |

## Data shapes

### Place (`data/places.grabmaps.json`)

```ts
{
  id: "grab:IT.xxx",              // place_id in downstream refs
  source: "grabmaps",
  sourceId: "IT.xxx",
  grabmapsPlaceId: "IT.xxx",
  name: "Restaurant Aisyah - Arab Street",
  formattedAddress: "...",
  lat: 1.3004,
  lng: 103.8597,
  neighborhood?: "One-North" | "Holland Village" | "Ghim Moh" | "Rochester",
  category?: "food and beverage::restaurant::brasserie",
  cuisineTags: ["chinese", "hotpot"],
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

### Extracted post (`data/posts.extracted.json`) — 133 rows after user's run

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
tsx scripts/seed-grabmaps.ts                      # ~11 food places
tsx scripts/ingest-social.ts                      # default MAX_PLACES=5, ~20 API calls
tsx scripts/extract-posts.ts                      # pure parse, free
tsx scripts/enrich-posts.ts                       # Haiku 4.5 via Foundry, ~6 requests/133 posts

# Idempotency / escape hatches
FORCE=1 tsx scripts/enrich-posts.ts               # re-enrich everything
FIXTURE=1 tsx scripts/ingest-social.ts            # skip JustOneAPI, use docs/*.json
ENRICH_BATCH_SIZE=5 tsx scripts/enrich-posts.ts   # smaller batches for rate-limit smoke test
MAX_PLACES=20 tsx scripts/ingest-social.ts        # more places
```

All stages are independently re-runnable. Each one loads prior output and
merges / dedupes before writing, so mid-run failures don't lose progress
(Stage 3.5 writes after every batch).

## Known quirks / tech debt

1. **GrabMaps `/api/v1/maps/poi/v1/search` is flaky** in the sandbox — returns
   503 "no healthy upstream" consistently. Stage 1 catches per-endpoint
   failures and continues. Nearby alone gives ~27 candidates → ~8 food places
   after filtering. The 3 out-of-radius food places currently in
   `data/places.grabmaps.json` (Aisyah, JAG, Fizz) are leftovers from a rare
   successful keyword-search run — intentionally kept.

2. **`postUrl` optional for XHS/IG.** XHS only emits it when `xsec_token` is
   present in the raw note; IG only when `code` is present. UI should hide the
   "Open post" button when `postUrl` is undefined. Tech debt: Stage 3 could
   try a token-less XHS URL (`https://www.xiaohongshu.com/explore/<id>`) as a
   best-effort fallback.

3. **Prompt caching on Haiku 4.5 needs 4096+ tokens** in the cached prefix.
   Our system prompt is ~500 tokens, so `cache_control: {type: "ephemeral"}`
   is set but won't actually fire. Harmless — when prefix grows past 4K it'll
   start caching. Check `response.usage.cache_read_input_tokens` to verify.

4. **`place_id` scheme is `"grab:<poi_id>"` strings, not UUIDs.** Fine for
   JSON-only mode; if we later load into Postgres, the schema's
   `UUID PRIMARY KEY DEFAULT gen_random_uuid()` will generate real UUIDs and
   `source_id`/`grabmaps_place_id` will carry the original string.

5. **`@anthropic-ai/foundry-sdk` exists but isn't used.** Only needed for
   Entra ID / Azure AD keyless auth. API-key auth works with the stock SDK +
   `baseURL` override, which is what the user opted into.

6. **`tsx` is not in `devDependencies`.** Scripts are run via `tsx` directly
   (user has it somewhere — global install or a separate install). If a
   reproducibility issue comes up, adding `tsx` as a devDep is a one-line fix.

7. **Linter reshaped some scripts mid-session.** `extract-posts.ts`,
   `ingest-social.ts`, and `seed-grabmaps.ts` all went through a linter pass
   that changed output paths (`data/posts.json` → `data/posts.extracted.json`,
   `data/raw_posts.json` → `data/raw-posts.json`, `data/places.json` →
   `data/places.grabmaps.json`) and flipped field naming to camelCase
   (`place_id` → `id`, `source_id` → `sourceId`, etc.). All downstream scripts
   and this doc use the camelCase / hyphenated-filename shape.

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

1. Swap the UI data source to read from `data/posts.enriched.json` +
   `data/places.grabmaps.json`. This unblocks the demo without Stage 4/5.
2. Stage 5 media download, at least for the top-N-per-place posts the UI
   actually renders. CDN URLs expire so some will need `media_status=expired`.
3. Stage 4 linking — only needed if we want tighter control over which posts
   show on which place card. Today's MVP uses `placeIdHint` as a naive link.
