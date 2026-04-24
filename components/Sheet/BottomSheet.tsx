"use client";

import { useEffect, useState } from "react";
import type { RouteResult } from "@/lib/directions";
import type { UiPlace } from "@/lib/places";
import type { Post } from "@/lib/types";
import PlaceCard from "./PlaceCard";

export type RouteState = {
  placeId: string;
  status: "loading" | "ready" | "error";
  result?: RouteResult;
  error?: string;
  originSource?: "geo" | "fallback";
};

type Props = {
  place: UiPlace | null;
  posts: Post[] | null;
  route: RouteState | null;
  onRouteHere: () => void;
  onClose: () => void;
};

export default function BottomSheet({
  place,
  posts,
  route,
  onRouteHere,
  onClose,
}: Props) {
  const open = place !== null;

  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 640px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const closedTransform = isDesktop
    ? "translateX(calc(100% + 16px))"
    : "translateY(100%)";

  // Mobile: full-width bottom sheet sliding up from below.
  // Desktop (sm:+): narrower right-aligned panel sliding in from the right
  // so the map + route geometry stay visible on the left.
  return (
    <>
      <div
        onClick={onClose}
        aria-hidden
        className="fixed inset-0 z-30 bg-black/30 transition-opacity sm:hidden"
        style={{
          opacity: open ? 1 : 0,
          pointerEvents: open ? "auto" : "none",
        }}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={place?.name ?? "Place details"}
        className={
          "fixed z-40 bg-white shadow-2xl " +
          "inset-x-0 bottom-0 rounded-t-2xl " +
          "sm:inset-auto sm:bottom-4 sm:right-4 sm:top-4 sm:w-[420px] sm:rounded-2xl"
        }
        style={{
          transform: open ? "translate(0, 0)" : closedTransform,
          transition: "transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1)",
          maxHeight: "calc(100dvh - 32px)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1.5 w-10 rounded-full bg-zinc-300" />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
        >
          <span aria-hidden className="text-lg leading-none">×</span>
        </button>
        <div
          className="px-5 pt-3 pb-5 overflow-y-auto"
          style={{ maxHeight: "calc(100dvh - 64px)" }}
        >
          {place && (
            <PlaceCard
              place={place}
              posts={posts}
              route={route}
              onRouteHere={onRouteHere}
            />
          )}
        </div>
      </section>
    </>
  );
}
