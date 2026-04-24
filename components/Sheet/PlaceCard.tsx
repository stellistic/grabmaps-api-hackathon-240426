"use client";

import Image from "next/image";
import type { ComponentType } from "react";
import { formatDistance, formatDuration } from "@/lib/directions";
import type { UiPlace } from "@/lib/places";
import type { Platform, Post } from "@/lib/types";
import {
  AiSparkleIcon,
  InstagramIcon,
  TikTokIcon,
  XhsIcon,
} from "@/components/PlatformIcons";
import type { RouteState } from "./BottomSheet";

const PRICE_SYMBOL: Record<1 | 2 | 3 | 4, string> = {
  1: "$",
  2: "$$",
  3: "$$$",
  4: "$$$$",
};

const PLATFORM_LABEL: Record<Platform, string> = {
  xhs: "Xiaohongshu",
  tiktok: "TikTok",
  ig: "Instagram",
};

// Brand-leaning chrome. Instagram gets its canonical gradient; TikTok stays
// monochrome (the official mark is monochrome when small); XHS gets its red.
const PLATFORM_PILL_CLASS: Record<Platform, string> = {
  xhs: "bg-[#FF2442] text-white",
  tiktok: "bg-black text-white",
  ig: "bg-gradient-to-br from-[#515BD4] via-[#E1306C] to-[#FCAF45] text-white",
};

const PLATFORM_ICON: Record<Platform, ComponentType<{ size?: number }>> = {
  xhs: XhsIcon,
  tiktok: TikTokIcon,
  ig: InstagramIcon,
};

const MANEUVER_ARROW: Record<string, string> = {
  depart: "●",
  arrive: "◉",
  turn: "↰",
  "end of road": "↰",
  continue: "↑",
  "new name": "↑",
  merge: "⇗",
  "on ramp": "⇗",
  "off ramp": "⇘",
  fork: "⇑",
  roundabout: "↻",
  rotary: "↻",
  "roundabout turn": "↻",
  "exit roundabout": "↱",
  "exit rotary": "↱",
};

function modifierArrow(modifier: string | undefined): string | null {
  if (!modifier) return null;
  switch (modifier) {
    case "left":
    case "sharp left":
    case "slight left":
      return "↰";
    case "right":
    case "sharp right":
    case "slight right":
      return "↱";
    case "straight":
      return "↑";
    case "uturn":
      return "↶";
    default:
      return null;
  }
}

type Props = {
  place: UiPlace;
  posts?: Post[] | null;
  route?: RouteState | null;
  onRouteHere?: () => void;
};

function formatEngagement(n: number | undefined): string | null {
  if (n == null) return null;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return `${n}`;
}

// Pair each place image (in order) with the post whose first image matches,
// so we can show per-image author/platform chips. Falls back gracefully when
// posts is empty (mock places).
function imageWithPost(
  images: string[],
  posts: Post[] | null | undefined
): { src: string; post?: Post }[] {
  if (!posts || posts.length === 0)
    return images.map((src) => ({ src }));
  const byFirstImage = new Map<string, Post>();
  for (const p of posts) {
    if (p.image_blob_paths[0]) byFirstImage.set(p.image_blob_paths[0], p);
  }
  return images.map((src) => ({ src, post: byFirstImage.get(src) }));
}

export default function PlaceCard({
  place,
  posts,
  route,
  onRouteHere,
}: Props) {
  const hasPosts = !!posts && posts.length > 0;
  const images = imageWithPost(place.images, posts);
  const routeLoading = route?.status === "loading";

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold leading-tight text-zinc-900">
          {place.name}
        </h2>
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {place.cuisines.map((c) => (
            <span
              key={c}
              className="rounded-full bg-zinc-100 px-2.5 py-1 text-zinc-700"
            >
              {c}
            </span>
          ))}
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700">
            {place.neighborhood}
          </span>
          <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-zinc-700">
            {place.distanceLabel}
          </span>
          <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-zinc-700">
            {PRICE_SYMBOL[place.priceLevel]}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onRouteHere}
          disabled={routeLoading}
          className={
            "inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-sm font-semibold shadow-sm transition " +
            (routeLoading
              ? "bg-zinc-100 text-zinc-500"
              : "bg-emerald-600 text-white hover:bg-emerald-700")
          }
        >
          <span aria-hidden>➜</span>
          {routeLoading ? "Routing…" : "Route here"}
        </button>
        {route?.status === "ready" && route.result && (
          <div className="flex flex-col">
            <div className="flex items-baseline gap-3 text-sm">
              <span className="font-semibold tabular-nums text-zinc-900">
                {formatDuration(route.result.durationSeconds)}
              </span>
              <span className="tabular-nums text-zinc-600">
                {formatDistance(route.result.distanceMeters)}
              </span>
            </div>
            <span className="text-[10px] uppercase tracking-wide text-zinc-500">
              {route.originSource === "geo"
                ? "from your location"
                : "from One-North"}
            </span>
          </div>
        )}
        {route?.status === "error" && (
          <span className="text-xs text-rose-600">
            Routing failed — {route.error ?? "try again"}
          </span>
        )}
      </div>

      <div className="-mx-5 overflow-x-auto px-5">
        <div className="flex gap-3">
          {images.map(({ src, post }, i) => (
            <div key={src} className="flex shrink-0 flex-col gap-1.5">
              <div
                className="relative overflow-hidden rounded-xl bg-zinc-100"
                style={{ width: 200, aspectRatio: "4 / 3" }}
              >
                <Image
                  src={src}
                  alt={`${place.name} photo ${i + 1}`}
                  fill
                  sizes="200px"
                  style={{ objectFit: "cover" }}
                  unoptimized
                />
                {post && (() => {
                  const PlatformIcon = PLATFORM_ICON[post.platform];
                  return (
                    <span
                      className={
                        "absolute left-2 top-2 flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold shadow-sm ring-1 ring-black/10 " +
                        PLATFORM_PILL_CLASS[post.platform]
                      }
                    >
                      <PlatformIcon size={13} />
                      <span>{PLATFORM_LABEL[post.platform]}</span>
                    </span>
                  );
                })()}
              </div>
              {post && (
                <div
                  className="flex items-center justify-between gap-2 text-[11px] text-zinc-600"
                  style={{ width: 200 }}
                >
                  <span className="truncate">{post.author_handle}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    {formatEngagement(post.liked_count) && (
                      <span className="tabular-nums">
                        ♥ {formatEngagement(post.liked_count)}
                      </span>
                    )}
                    {post.post_url && (
                      <a
                        href={post.post_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-emerald-700 hover:underline"
                      >
                        Open post ↗
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl bg-emerald-50/70 p-3 text-sm text-emerald-900">
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
          <AiSparkleIcon size={14} className="shrink-0" />
          <span>Why this matched</span>
          <span
            className="ml-auto rounded-full bg-white/70 px-1.5 py-0.5 text-[9px] font-bold tracking-normal text-emerald-700 ring-1 ring-emerald-200"
            aria-label="AI-generated summary"
          >
            AI
          </span>
        </div>
        <p className="leading-snug">{place.citation}</p>
        {hasPosts && (
          <p className="mt-2 text-[11px] text-emerald-700/80">
            Pulled from {posts!.length} linked social post
            {posts!.length === 1 ? "" : "s"}.
          </p>
        )}
      </div>

      {route?.status === "ready" &&
        route.result &&
        route.result.steps.length > 0 && (
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
              Directions
            </div>
            <ol className="divide-y divide-zinc-100 rounded-xl border border-zinc-100 bg-white">
              {route.result.steps.map((s, i) => {
                const arrow =
                  modifierArrow(s.modifier) ??
                  MANEUVER_ARROW[s.maneuverType] ??
                  "↑";
                return (
                  <li
                    key={i}
                    className="flex gap-3 px-3 py-2.5 text-sm"
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 w-5 shrink-0 text-center text-base text-emerald-600"
                    >
                      {arrow}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="leading-snug text-zinc-900">
                        {s.instruction}
                      </div>
                      {s.distanceMeters > 0 && (
                        <div className="mt-0.5 text-[11px] tabular-nums text-zinc-500">
                          {formatDistance(s.distanceMeters)}
                          {s.durationSeconds > 0 &&
                            ` · ${formatDuration(s.durationSeconds)}`}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
    </div>
  );
}
