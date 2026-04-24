"use client";

import { useEffect, useMemo, useState } from "react";
import GrabMap from "@/components/Map/GrabMap";
import SuggestionChips from "@/components/Chips/SuggestionChips";
import BottomSheet from "@/components/Sheet/BottomSheet";
import {
  fetchDirections,
  ONE_NORTH_LNG_LAT,
  type RouteResult,
} from "@/lib/directions";
import { highlightedIdsFor } from "@/lib/filters";
import type { UiPlace } from "@/lib/places";
import type { Post } from "@/lib/types";

type Props = {
  initialPlaces: UiPlace[];
};

type RouteState = {
  placeId: string;
  status: "loading" | "ready" | "error";
  result?: RouteResult;
  error?: string;
  originSource?: "geo" | "fallback";
};

type OriginSource = "geo" | "fallback";

type OriginState = {
  lngLat: [number, number];
  source: OriginSource;
};

export default function App({ initialPlaces }: Props) {
  const [activeChipId, setActiveChipId] = useState<string | null>(null);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [postsByPlace, setPostsByPlace] = useState<Record<string, Post[]>>({});
  const [route, setRoute] = useState<RouteState | null>(null);
  const [origin, setOrigin] = useState<OriginState>({
    lngLat: ONE_NORTH_LNG_LAT,
    source: "fallback",
  });

  // One-shot geolocation on mount. Requires HTTPS or localhost; silently
  // keeps the One-North fallback on denial, timeout, or insecure context.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("geolocation" in navigator)) return;
    let cancelled = false;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (cancelled) return;
        setOrigin({
          lngLat: [pos.coords.longitude, pos.coords.latitude],
          source: "geo",
        });
      },
      (err) => {
        console.warn("[App] geolocation unavailable, using One-North", err.message);
      },
      { enableHighAccuracy: false, timeout: 4000, maximumAge: 60_000 }
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const highlightedIds = useMemo(
    () => highlightedIdsFor(activeChipId, initialPlaces),
    [activeChipId, initialPlaces]
  );

  const selectedPlace = useMemo(
    () => initialPlaces.find((p) => p.id === selectedPlaceId) ?? null,
    [selectedPlaceId, initialPlaces]
  );

  // Lazy-fetch posts the first time a place is opened. Mocks return [].
  useEffect(() => {
    if (!selectedPlaceId || postsByPlace[selectedPlaceId] !== undefined) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/places/${encodeURIComponent(selectedPlaceId)}/posts`
        );
        const json = (await res.json()) as { posts: Post[] };
        if (cancelled) return;
        setPostsByPlace((prev) => ({ ...prev, [selectedPlaceId]: json.posts }));
      } catch (err) {
        console.error("[App] failed to fetch posts", err);
        if (!cancelled)
          setPostsByPlace((prev) => ({ ...prev, [selectedPlaceId]: [] }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPlaceId, postsByPlace]);

  // Wrap selection changes so we clear a stale route in the same tick — this
  // avoids setState-in-effect and the flash where the old polyline lingers.
  const handlePinSelect = (id: string | null) => {
    setSelectedPlaceId(id);
    setRoute(null);
  };

  const handleClose = () => {
    setSelectedPlaceId(null);
    setRoute(null);
  };

  const handleRouteHere = async () => {
    if (!selectedPlace) return;
    const placeId = selectedPlace.id;
    setRoute({ placeId, status: "loading" });
    const usedOrigin = origin;
    try {
      const result = await fetchDirections(
        usedOrigin.lngLat,
        selectedPlace.lngLat
      );
      // Guard against stale responses if the user switched pins mid-flight.
      setRoute((prev) =>
        prev && prev.placeId === placeId
          ? {
              placeId,
              status: "ready",
              result,
              originSource: usedOrigin.source,
            }
          : prev
      );
    } catch (err) {
      console.error("[App] routing failed", err);
      const message = err instanceof Error ? err.message : "unknown error";
      setRoute((prev) =>
        prev && prev.placeId === placeId
          ? { placeId, status: "error", error: message }
          : prev
      );
    }
  };

  const selectedPosts =
    selectedPlaceId ? postsByPlace[selectedPlaceId] ?? null : null;

  const routeForSelected =
    route && route.placeId === selectedPlaceId ? route : null;

  return (
    <main
      style={{
        position: "fixed",
        inset: 0,
        width: "100vw",
        height: "100dvh",
        overflow: "hidden",
      }}
    >
      <GrabMap
        places={initialPlaces}
        highlightedIds={highlightedIds}
        selectedId={selectedPlaceId}
        onPinSelect={handlePinSelect}
        route={routeForSelected?.result?.geometry ?? null}
      />
      <SuggestionChips active={activeChipId} onToggle={setActiveChipId} />
      <BottomSheet
        place={selectedPlace}
        posts={selectedPosts}
        route={routeForSelected}
        onRouteHere={handleRouteHere}
        onClose={handleClose}
      />
    </main>
  );
}
