# Ingestion Pipeline

Six stages, each idempotent, each independently re-runnable. Read this before
writing or modifying any script under `scripts/`.

## Design principles

- **Each stage has a single input source and single output destination** (a table, a directory). No side effects across stages.
- **Raw responses are always preserved** in `raw_posts` (or `places.raw_google_json`, `places.raw_grab_json`). If downstream parsing is buggy, you re-run the parser — never re-hit the API.
- **Idempotent writes**: every stage should be safe to re-run. Use `ON CONFLICT DO UPDATE` or check existence before insert.
- **Per-place failures don't kill the batch**: log the failure, continue. Investigate after.

## Stage 1 — `seed-grabmaps.ts`

Pull places from GrabMaps within ~2 km of One-North.

- **Input**: `(center=1.3008,103.7881, radius=2km)` — One-North
- **Output**: `data/places.json` (JSON-only mode for the hackathon; DB load later)
  with `source='grabmaps'`
- **Rows expected**: ~30 after dedup (cap via `MAX_PLACES`)

**Base**: `https://maps.grab.com`
**Auth**: `Authorization: Bearer <GRABMAPS_API_KEY>`
**Endpoints**:
- `GET /api/v1/maps/place/v2/nearby` — `location=lat,lng`, `radius` in **kilometres** (default 1), `limit`, `rankBy=distance`
- `GET /api/v1/maps/poi/v1/search` — `keyword`, `country=SGP`, `location=lat,lng` bias, `limit`

**Search strategy**: one `nearby` call around One-North plus three `search`
keyword queries: `"restaurant"`, `"hotpot"`, `"cafe Holland Village"`. Dedupe
by `poi_id`. Cap at 30 (`MAX_PLACES`).

**Field mapping** (GrabMaps → normalized place record):
- `poi_id` → `source_id` + `grabmaps_place_id` (also forms `place_id = "grab:<poi_id>"`)
- `name` → `name`
- `formatted_address` → `formatted_address`
- `location.latitude / .longitude` → `location.{lat,lng}`
- `category` / `business_type` / `types` → `types[]`, first entry → `primary_type`
- Full response preserved under `raw`

**Cuisine tags**: light client-side regex normalization from `name` + `types`
to the fixed cuisine vocabulary — LLM pass deferred (not on the critical path).

**Coordinate gotcha**: GrabMaps HTTP `location` uses `lat,lng` (string). Map
libraries elsewhere use `[lng, lat]`. See `docs/grabmaps-api.md` for the
coordinate-order quick table.

## Stage 2 — `ingest-social.ts`

Fetch XHS + TikTok + IG posts for each place via JustOneAPI.

- **Input**: `data/places.json` (source='grabmaps')
- **Output**: `data/raw_posts.json` (one row per API call)

**Query strategy per place**:
- XHS: 2 queries — `"{name}"` and `"{name} 新加坡"`
- TikTok: 1 query — `"{name} Singapore"`
- IG Reels: 1 query — `"{name}"`

~100 places × 4 queries = ~400 API calls. Parallelize with `asyncio.Semaphore`
at 5-10 concurrent. Exponential backoff on 429. Check `raw_posts` for existing
`cache_key` before firing.

**Credit budget warning**: XHS note-search responses truncate long descriptions.
If a post scores high in stage 4 but desc is truncated, stage 4 may trigger a
`note-details-v1` follow-up call. Budget ~10% of ingestion calls as overhead.

## Stage 3 — `extract-posts.ts`

Parse `raw_posts` rows into typed `posts` rows. Pure parsing, no network.

- **Input**: `raw_posts`
- **Output**: `posts` rows (media_status='pending')

Per-platform parsers:
- `parse_xhs(raw) → PostRecord[]` — flatten `data.items[].note`
- `parse_tiktok(raw) → PostRecord[]` — flatten `data.search_item_list[].aweme_info`, extract `anchors[0].extra` JSON for POI data
- `parse_ig(raw) → PostRecord[]` — flatten `data.data.items`, extract `location.lat/lng` → `post_location`

**Language detection**: use character-range heuristic (CJK-heavy → zh, else en).
Store as `language` for downstream query routing.

**Hashtag and @-mention extraction**: populate `extracted_hashtags` and
`extracted_at_mentions` as TEXT[] — cleaner than parsing from desc at query time.

**Re-running**: safe. Uses `post_id` as PK; `ON CONFLICT DO UPDATE` all content fields.

## Stage 3.5 — `enrich-posts.ts`

LLM pass that turns metadata into surfaceable social-proof signals.

- **Input**: `data/posts.extracted.json` + `data/places.grabmaps.json`
- **Output**: `data/posts.enriched.json`

**Why it's separate**: extraction is deterministic, free, and re-runnable
offline. Enrichment is paid and latency-bound. Folding them together couples a
cheap parser to the API loop and bloats the fixture. Stage 4 can still consume
either extracted or enriched output — `enrichment.placeConfidence` is an
optional input signal, not a prerequisite.

**Shape added per post**:

```ts
enrichment: {
  socialProofSnippet: string;      // 1 English sentence, <=140 chars
  praisedItems: string[];           // dishes/drinks/experiences mentioned
  sentiment: "positive" | "mixed" | "negative";
  translationEn?: string;           // only when language !== "en"
  placeConfidence: number;          // 0..1, text-signal only
  negativeSignals: string[];        // ["jb","malaysia","kl",...]
  model: "claude-haiku-4-5";
  enrichedAt: string;
  skipReason?: string;              // only on failure / fallback
}
```

Every existing `ExtractedPost` field is preserved — `postUrl`, `imageUrls`,
`authorHandle`, `placeIdHint`, etc. pass straight through so the UI can link
back to the original post.

**LLM plumbing**: Claude Haiku 4.5 via `@anthropic-ai/sdk`, forced
tool-use on a single `report_enrichments` tool for guaranteed structured
JSON. Batch 25 posts per request (`ENRICH_BATCH_SIZE`).

**Idempotency**: skip posts already enriched without `skipReason`; `FORCE=1`
re-enriches everything. Output file is written after every batch, so a later
failure doesn't lose prior progress.

**Fallback**: if `ANTHROPIC_API_KEY` is absent, write a rule-based pseudo
enrichment (first-line-of-description snippet + hashtag-derived praised items)
so the UI still has something to render.

## Stage 4 — `link-posts.ts`

Score every (post, place) candidate pair; write links for high-confidence matches.

- **Input**: `places`, `posts`
- **Output**: `post_place_links`

**Candidate generation**: for each place, the candidate posts are those returned
by queries derived from that place's name. Use `raw_posts.place_id_hint` as the join.

**Scoring signals** (sum; cap at 1.0):
- `+1.0` — `post_location` within 200m of `place.location` (IG, TikTok with POI)
- `+0.7` — post text contains place's known XHS/IG handle from `known_handles`
- `+0.6` — post `title` contains exact place name (case-insensitive)
- `+0.4` — post `description` contains exact place name
- `+0.3` — post `description` contains `place.neighborhood`
- `+0.2` — post `description` contains a dish keyword (cuisine_tags match)
- `-0.8` — post hashtags include JB/Malaysia/Johor/KL markers (`jbfood`, `malaysia`, `johorbahru`, etc.)
- `-0.5` — `post_location` > 5km from `place.location`

**Thresholds**:
- `score >= 0.7` → insert link with `linked_by='rule:<top-signal>'`
- `0.4 <= score < 0.7` → LLM tiebreaker (Haiku, batched 20 per call)
- `score < 0.4` → skip

**Chains**: places sharing a `chain_group` (add column if needed) — for Thursday
the simpler path is 1:1 linking. Chain disambiguation is a nice-to-have.

**Eval harness**: before trusting outputs, hand-label 20 random (post, place)
candidates and check precision at `0.7` threshold. Target ≥85%.

## Stage 5 — `download-media.ts`

Download, resize, and WebP-encode images for linked posts only.

- **Input**: `posts` where `media_status='pending'` AND has a link in `post_place_links`
- **Output**: WebP files in `public/images/`, `image_blob_paths` populated, `media_status='downloaded'`

**Paths** (deterministic — re-runs are idempotent):
```
public/images/{platform}/{post_id}/cover.webp   # 400px longest side
public/images/{platform}/{post_id}/full.webp    # 1080px longest side
```

**Concurrency**: 10-15 parallel, per-platform. CDNs throttle aggressive callers.

**Format**: source is HEIF/JPEG/WebP depending on platform; Pillow handles all.
Encode output as WebP quality 80.

**Failure handling**: if URL returns 403/404 (expired CDN signature), set
`media_status='expired'` and log. Don't retry in the same run.

## Stage 6 — `embed-posts.ts` (optional)

Populate `desc_embedding` column for semantic search.

- **Input**: `posts` with non-null `description`
- **Output**: `posts.desc_embedding` populated

**Skip this stage for the hackathon MVP.** Add it only if time remains after all
core UI is working. Keyword matching against `cuisine_tags` + simple filter
predicates covers the demo.

If running:
- Model: `text-embedding-3-small` (1536 dims) for cost, or `3-large` (3072) for quality
- Batch size: 100 per API call
- Input text: `title + "\n\n" + description` — plain concatenation

## Orchestration

`scripts/run-pipeline.ts` dispatches stages:
```
tsx scripts/run-pipeline.ts --stage seed
tsx scripts/run-pipeline.ts --stage ingest
tsx scripts/run-pipeline.ts --stage all        # runs 1-5 in order
```

Don't reach for Airflow or LangGraph — a big sequential script is the right
abstraction for 6 stages and ~100 places.

## Friday swap

No longer required — places are seeded directly from GrabMaps in Stage 1, so
`source='grabmaps'` from the start and `grabmaps_place_id` is populated up
front. `scripts/reconcile-grab.ts` is kept only as a fallback if a future
ingestion source (Google, OSM) is re-introduced alongside GrabMaps.
