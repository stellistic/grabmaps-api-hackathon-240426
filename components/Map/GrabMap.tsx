"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { LineString } from "@/lib/directions";
import type { UiPlace } from "@/lib/places";

// Primary source for the SDK. If the Grab CDN is reachable we use it so we
// pick up upstream fixes without shipping a new build. The vendored copy under
// public/vendor/grabmaps.es.js is used only when the CDN fails (DNS/504/CORS/
// blocked by an extension) so the hackathon demo still renders a map.
const GRABMAPS_CDN_URL =
  "https://maps.grab.com/developer/assets/js/grabmaps.es.js";
const GRABMAPS_LOCAL_URL = "/vendor/grabmaps.es.js";

const STAR_VISTA_LNG_LAT: [number, number] = [103.7886, 1.3066];

type GrabMapsBuilderChain = {
  setBaseUrl: (url: string) => GrabMapsBuilderChain;
  setApiKey: (key: string) => GrabMapsBuilderChain;
  build: () => unknown;
};

type MapBuilderChain = {
  setContainer: (id: string | HTMLElement) => MapBuilderChain;
  setCenter: (lngLat: [number, number]) => MapBuilderChain;
  setZoom: (zoom: number) => MapBuilderChain;
  enableNavigation: () => MapBuilderChain;
  enableAttribution: () => MapBuilderChain;
  enableLabels?: () => MapBuilderChain;
  enableBuildings?: () => MapBuilderChain;
  setLabels?: (on: boolean) => MapBuilderChain;
  setBuildings?: (on: boolean) => MapBuilderChain;
  build: () => Promise<GrabMapWrapper>;
};

// MapBuilder.build() resolves to a GrabMap wrapper (class Bg in the SDK), not
// a raw MapLibre map. The wrapper exposes the underlying map via getMap().
type GrabMapWrapper = {
  getMap: () => MapInstance;
  remove?: () => void;
  destroy?: () => void;
};

type MapSource = {
  setData: (data: { type: "Feature"; geometry: LineString; properties: Record<string, unknown> }) => void;
};

type MapInstance = {
  project: (lngLat: [number, number]) => { x: number; y: number };
  on: (event: string, handler: () => void) => void;
  off: (event: string, handler: () => void) => void;
  loaded?: () => boolean;
  isStyleLoaded?: () => boolean;
  getSource?: (id: string) => MapSource | undefined;
  addSource?: (
    id: string,
    source: { type: "geojson"; data: { type: "Feature"; geometry: LineString; properties: Record<string, unknown> } }
  ) => void;
  addLayer?: (layer: {
    id: string;
    type: "line";
    source: string;
    layout?: Record<string, unknown>;
    paint?: Record<string, unknown>;
  }) => void;
  removeLayer?: (id: string) => void;
  removeSource?: (id: string) => void;
  getLayer?: (id: string) => unknown;
  fitBounds?: (
    bounds: [[number, number], [number, number]],
    opts?: { padding?: number | { top: number; bottom: number; left: number; right: number }; duration?: number }
  ) => void;
  remove?: () => void;
};

type GrabMapModule = {
  GrabMapsBuilder: new () => GrabMapsBuilderChain;
  MapBuilder: new (client: unknown) => MapBuilderChain;
};

type Props = {
  places: UiPlace[];
  selectedId: string | null;
  onPinSelect: (id: string | null) => void;
  route: LineString | null;
};

const ROUTE_SOURCE_ID = "grabhack-route";
const ROUTE_LAYER_ID = "grabhack-route-line";

function bboxOf(line: LineString): [[number, number], [number, number]] {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of line.coordinates) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export default function GrabMap({
  places,
  selectedId,
  onPinSelect,
  route,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<MapInstance | null>(null);
  const [ready, setReady] = useState(false);
  // Tick counter re-renders markers whenever the map moves or zooms so
  // map.project() is called with the latest transform.
  const [, setTick] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let cancelled = false;

    const loadSdk = async (): Promise<GrabMapModule> => {
      try {
        return (await import(
          /* webpackIgnore: true */
          /* @vite-ignore */
          GRABMAPS_CDN_URL
        )) as GrabMapModule;
      } catch (err) {
        console.warn(
          "[GrabMap] CDN SDK fetch failed, falling back to /vendor/grabmaps.es.js",
          err
        );
        return (await import(
          /* webpackIgnore: true */
          /* @vite-ignore */
          GRABMAPS_LOCAL_URL
        )) as GrabMapModule;
      }
    };

    (async () => {
      const mod = await loadSdk();
      if (cancelled) return;

      const { GrabMapsBuilder, MapBuilder } = mod;

      // Same-origin proxy keeps the API key server-side.
      const proxyBase = window.location.origin + "/api/grabmaps";

      const client = new GrabMapsBuilder()
        .setBaseUrl(proxyBase)
        .setApiKey("proxied")
        .build();

      let builder = new MapBuilder(client)
        .setContainer(el)
        .setCenter(STAR_VISTA_LNG_LAT)
        .setZoom(15)
        .enableNavigation()
        .enableAttribution();

      if (typeof builder.enableLabels === "function") {
        builder = builder.enableLabels();
      } else if (typeof builder.setLabels === "function") {
        builder = builder.setLabels(true);
      }

      if (typeof builder.enableBuildings === "function") {
        builder = builder.enableBuildings();
      } else if (typeof builder.setBuildings === "function") {
        builder = builder.setBuildings(true);
      }

      const wrapper = await builder.build();
      if (cancelled) {
        if (wrapper?.remove) wrapper.remove();
        else if (wrapper?.destroy) wrapper.destroy();
        return;
      }

      const mlMap = wrapper.getMap();
      const repaint = () => setTick((t) => t + 1);
      mlMap.on("move", repaint);
      mlMap.on("zoom", repaint);
      mlMap.on("load", () => setReady(true));
      if (mlMap.loaded?.()) setReady(true);
      else setTimeout(() => setReady(true), 300);

      setMap(mlMap);
    })().catch((err) => {
      console.error("[GrabMap] failed to initialize map", err);
    });

    return () => {
      cancelled = true;
      setMap((current) => {
        if (current?.remove) current.remove();
        return null;
      });
    };
  }, []);

  // Route line: add/update the GeoJSON source + line layer when `route` is set,
  // remove them when it's cleared. Fit the camera once when a new route lands.
  useEffect(() => {
    if (!map || !ready) return;

    const apply = () => {
      const existing = map.getSource?.(ROUTE_SOURCE_ID);

      if (!route) {
        if (map.getLayer?.(ROUTE_LAYER_ID)) map.removeLayer?.(ROUTE_LAYER_ID);
        if (existing) map.removeSource?.(ROUTE_SOURCE_ID);
        return;
      }

      const feature = {
        type: "Feature" as const,
        geometry: route,
        properties: {},
      };

      if (existing?.setData) {
        existing.setData(feature);
      } else {
        map.addSource?.(ROUTE_SOURCE_ID, { type: "geojson", data: feature });
        map.addLayer?.({
          id: ROUTE_LAYER_ID,
          type: "line",
          source: ROUTE_SOURCE_ID,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#00B852",
            "line-width": 5,
            "line-opacity": 0.9,
          },
        });
      }

      const bounds = bboxOf(route);
      // Keep the route out from under the bottom sheet on mobile / side panel
      // on desktop. Sheet breakpoint is sm: (>=640px) — matches BottomSheet.
      const desktop =
        typeof window !== "undefined" && window.innerWidth >= 640;
      const padding = desktop
        ? { top: 40, bottom: 40, left: 40, right: 460 }
        : { top: 80, bottom: 360, left: 40, right: 40 };
      map.fitBounds?.(bounds, { padding, duration: 600 });
    };

    if (map.isStyleLoaded?.() === false) {
      const onLoad = () => apply();
      map.on("load", onLoad);
      return () => map.off("load", onLoad);
    }
    apply();
  }, [map, ready, route]);

  return (
    <div
      ref={containerRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
    >
      {ready && map && (
        <div
          aria-hidden={false}
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            zIndex: 5,
          }}
        >
          {places.map((place) => {
            const { x, y } = map.project(place.lngLat);
            const isSelected = selectedId === place.id;
            return (
              <button
                key={place.id}
                type="button"
                aria-label={place.name}
                onClick={() => onPinSelect(place.id)}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`,
                  pointerEvents: "auto",
                  zIndex: isSelected ? 20 : 10,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  padding: 0,
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  willChange: "transform",
                }}
              >
                <span
                  className={
                    "shadow-lg ring-2 ring-white rounded-2xl overflow-hidden bg-white"
                  }
                  style={{
                    width: 44,
                    height: 44,
                    outline: isSelected
                      ? "3px solid rgb(0 180 120)"
                      : "none",
                    outlineOffset: 2,
                  }}
                >
                  {place.images[0] ? (
                    <Image
                      src={place.images[0]}
                      alt=""
                      width={88}
                      height={88}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                      }}
                      unoptimized
                    />
                  ) : (
                    <span
                      aria-hidden
                      style={{
                        display: "flex",
                        width: "100%",
                        height: "100%",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgb(16 185 129)",
                        color: "white",
                        fontSize: 16,
                        fontWeight: 600,
                      }}
                    >
                      {place.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                </span>
                <span
                  style={{
                    marginTop: -4,
                    width: 10,
                    height: 10,
                    borderRadius: 9999,
                    background: isSelected
                      ? "rgb(0 180 120)"
                      : "rgb(17 24 39)",
                    border: "2px solid white",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                  }}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
