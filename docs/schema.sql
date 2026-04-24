-- GrabHack schema — authoritative source. Run against a fresh Postgres DB.
--
-- Prerequisites (Azure):
--   1. Server parameters → azure.extensions → add POSTGIS (and VECTOR if using embeddings) → save → wait for restart
--   2. Then run this file.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;        -- fuzzy text match for linking
-- CREATE EXTENSION IF NOT EXISTS vector;      -- uncomment if embeddings are used

-- =============================================================================
-- places — one row per real-world venue. Seeded from Google, reconciled to Grab.
-- =============================================================================
CREATE TABLE places (
    place_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Source tracking
    source            TEXT NOT NULL,            -- 'google' | 'grabmaps' | 'unmatched'
    source_id         TEXT NOT NULL,
    google_place_id   TEXT,
    grabmaps_place_id TEXT,

    -- Identity
    name              TEXT NOT NULL,
    display_name      TEXT,
    formatted_address TEXT,

    -- Geo: PostGIS geography for proper distance math + GIST indexing
    -- Query with: ST_DWithin(location, ST_MakePoint(:lng, :lat)::geography, :meters)
    location          GEOGRAPHY(POINT, 4326) NOT NULL,
    neighborhood      TEXT,

    -- Categorization
    primary_type      TEXT,
    types             TEXT[],
    cuisine_tags      TEXT[],                   -- LLM-normalized from Google's messy types

    -- Ratings (from Google; not updated post-reconcile unless Grab supplies)
    google_rating       REAL,
    google_review_count INTEGER,
    price_level         INTEGER,                -- 1-4, null if unknown

    -- Known social handles for high-confidence linking
    known_handles     JSONB DEFAULT '{}'::jsonb, -- {"xhs": "@handle", "ig": "@handle"}

    -- Media
    cover_photo_blob  TEXT,                     -- local path under public/images/
    photo_refs        JSONB,                    -- Google photo references for later

    -- Provenance
    raw_google_json   JSONB,
    raw_grab_json     JSONB,
    seeded_at         TIMESTAMPTZ DEFAULT NOW(),
    reconciled_at     TIMESTAMPTZ,

    UNIQUE (source, source_id)
);

CREATE INDEX places_location_gix      ON places USING GIST (location);
CREATE INDEX places_neighborhood_idx  ON places (neighborhood);
CREATE INDEX places_cuisine_tags_gin  ON places USING GIN (cuisine_tags);
CREATE INDEX places_name_trgm_idx     ON places USING GIN (name gin_trgm_ops);

-- =============================================================================
-- posts — one row per social post (XHS note, TikTok video, IG reel).
-- =============================================================================
CREATE TABLE posts (
    post_id           TEXT PRIMARY KEY,          -- platform-native ID
    platform          TEXT NOT NULL,             -- 'xhs' | 'tiktok' | 'ig'

    -- Content
    title             TEXT,
    description       TEXT,
    post_url          TEXT,
    author_handle     TEXT,
    author_name       TEXT,
    post_type         TEXT,                      -- 'video' | 'normal' | 'reel'
    published_at      TIMESTAMPTZ,
    language          TEXT,                      -- 'zh' | 'en' | 'ms' | etc

    -- Engagement snapshot (timestamped; do NOT treat as truth)
    liked_count       INTEGER,
    comment_count     INTEGER,
    shared_count      INTEGER,
    collected_count   INTEGER,
    view_count        INTEGER,
    snapshot_at       TIMESTAMPTZ,

    -- Structured location signal from platform (optional — IG and TikTok usually have it)
    post_location     GEOGRAPHY(POINT, 4326),
    post_location_name TEXT,                     -- e.g., "JB Dai Tao Lala Pot Punggol"

    -- Media references — two URL sets, see CLAUDE.md rationale
    image_fileids     TEXT[],                    -- stable IDs
    image_cdn_urls    TEXT[],                    -- original signed URLs (may expire)
    image_blob_paths  TEXT[],                    -- YOUR cached copies — UI reads these
    media_status      TEXT DEFAULT 'pending',    -- 'pending' | 'downloaded' | 'failed' | 'expired'

    -- Content analysis (populated in pipeline stages)
    translation_en        TEXT,
    extracted_venues      TEXT[],                -- LLM-extracted venue names from desc
    extracted_at_mentions TEXT[],                -- @handles in desc
    extracted_hashtags    TEXT[],                -- #hashtags

    -- For semantic search (enable when pgvector is installed)
    -- desc_embedding    VECTOR(1536),

    -- Provenance
    ingested_at       TIMESTAMPTZ DEFAULT NOW(),
    raw_json          JSONB NOT NULL             -- full platform response for re-parsing
);

CREATE INDEX posts_platform_idx       ON posts (platform);
CREATE INDEX posts_published_at_idx   ON posts (published_at DESC);
CREATE INDEX posts_post_location_gix  ON posts USING GIST (post_location);
CREATE INDEX posts_media_status_idx   ON posts (media_status);
CREATE INDEX posts_hashtags_gin       ON posts USING GIN (extracted_hashtags);
-- CREATE INDEX posts_desc_embedding_hnsw ON posts USING hnsw (desc_embedding vector_cosine_ops);

-- =============================================================================
-- post_place_links — many-to-many. One post can be about multiple places.
-- =============================================================================
CREATE TABLE post_place_links (
    post_id     TEXT REFERENCES posts(post_id) ON DELETE CASCADE,
    place_id    UUID REFERENCES places(place_id) ON DELETE CASCADE,
    confidence  REAL NOT NULL,                   -- 0.0 to 1.0
    linked_by   TEXT NOT NULL,                   -- 'rule:geo' | 'rule:handle' | 'rule:name' | 'llm' | 'manual'
    reason      TEXT,                            -- human-readable explanation
    linked_at   TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (post_id, place_id)
);

CREATE INDEX post_place_links_place_idx ON post_place_links (place_id);
CREATE INDEX post_place_links_confidence_idx ON post_place_links (confidence DESC);

-- =============================================================================
-- raw_posts — raw API responses, your cache and audit log.
-- Rebuilding `posts` from `raw_posts` should always be possible.
-- =============================================================================
CREATE TABLE raw_posts (
    cache_key       TEXT PRIMARY KEY,            -- hash(platform, query)
    place_id_hint   UUID,                        -- which place triggered this fetch
    platform        TEXT NOT NULL,
    query           TEXT NOT NULL,
    response        JSONB NOT NULL,
    fetched_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX raw_posts_place_hint_idx ON raw_posts (place_id_hint);
CREATE INDEX raw_posts_platform_idx   ON raw_posts (platform);

-- =============================================================================
-- Read-only user for agents. Run after creating tables.
-- =============================================================================
-- CREATE USER agent_reader WITH PASSWORD '<set via env>';
-- GRANT CONNECT ON DATABASE grabhack TO agent_reader;
-- GRANT USAGE ON SCHEMA public TO agent_reader;
-- GRANT SELECT ON ALL TABLES IN SCHEMA public TO agent_reader;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO agent_reader;

-- =============================================================================
-- Useful queries (reference, not executed)
-- =============================================================================

-- Places within 2km of user, nearest first
--
-- SELECT place_id, name, neighborhood,
--        ST_Distance(location, ST_MakePoint(:lng, :lat)::geography) AS meters
-- FROM places
-- WHERE ST_DWithin(location, ST_MakePoint(:lng, :lat)::geography, 2000)
-- ORDER BY location <-> ST_MakePoint(:lng, :lat)::geography
-- LIMIT 20;

-- Places with their post count and top 3 image paths
--
-- SELECT p.place_id, p.name, p.neighborhood,
--        COUNT(ppl.post_id) AS post_count,
--        (ARRAY_AGG(po.image_blob_paths ORDER BY ppl.confidence DESC))[1:3] AS sample_images
-- FROM places p
-- LEFT JOIN post_place_links ppl ON ppl.place_id = p.place_id
-- LEFT JOIN posts po ON po.post_id = ppl.post_id AND po.media_status = 'downloaded'
-- WHERE ST_DWithin(p.location, ST_MakePoint(:lng, :lat)::geography, 2000)
-- GROUP BY p.place_id
-- ORDER BY post_count DESC
-- LIMIT 20;
