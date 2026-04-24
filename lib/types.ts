// Schema-aligned types. Mirror docs/schema.sql fields, simplified for the
// hackathon: PostGIS `location` GEOGRAPHY(POINT) is flattened to {lng, lat};
// provenance/raw JSON columns are omitted. When the real Postgres layer lands,
// these types stay — only the data source behind `lib/data-source.ts` swaps.

export type Platform = "xhs" | "tiktok" | "ig";

export type PlaceSource = "google" | "grabmaps" | "unmatched";

export type Place = {
  place_id: string;
  source: PlaceSource;
  source_id: string;
  google_place_id?: string;
  grabmaps_place_id?: string;
  name: string;
  display_name?: string;
  formatted_address?: string;
  location: { lng: number; lat: number };
  neighborhood?: string;
  primary_type?: string;
  types?: string[];
  cuisine_tags?: string[];
  google_rating?: number;
  google_review_count?: number;
  price_level?: 1 | 2 | 3 | 4;
  known_handles?: Record<string, string>;
  seeded_at?: string;
};

export type Post = {
  post_id: string;
  platform: Platform;
  title?: string;
  description?: string;
  post_url?: string;
  author_handle?: string;
  author_name?: string;
  post_type?: "video" | "normal" | "reel";
  published_at?: string;
  language?: string;
  liked_count?: number;
  comment_count?: number;
  image_blob_paths: string[];
  extracted_hashtags?: string[];
};

export type PostPlaceLink = {
  post_id: string;
  place_id: string;
  confidence: number;
  linked_by: string;
  reason?: string;
};
