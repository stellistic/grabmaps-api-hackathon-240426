// Directions client. Calls GrabMaps via the same-origin /api/grabmaps proxy
// that already attaches the server-side Bearer.
//
// Endpoint: GET /api/v1/maps/eta/v1/navigation
//   - Returns routes[0].geometry (polyline6) AND routes[0].legs[0].steps[]
//     with pre-formatted English `instruction` strings.
//   - The companion /direction endpoint is smaller but returns empty
//     legs[].steps for us, so /navigation is the single call that satisfies
//     both "draw the line" and "show turn-by-turn".
//   - Requires `requestID` in the query string.
//
// Polyline: OSRM switched default from 1e-5 (polyline5) to 1e-6 (polyline6)
// in v5.22. Grab follows the same convention. Decoding at 1e-5 produces
// coordinates 10× too large, which flies fitBounds off SEA tile coverage.

export const ONE_NORTH_LNG_LAT: [number, number] = [103.7881, 1.3008];

// Minimal GeoJSON types — enough for a route line. No @types/geojson needed.
export type LineString = {
  type: "LineString";
  coordinates: [number, number][];
};

export type ManeuverType =
  | "depart"
  | "arrive"
  | "turn"
  | "continue"
  | "new name"
  | "merge"
  | "on ramp"
  | "off ramp"
  | "fork"
  | "end of road"
  | "roundabout"
  | "rotary"
  | "roundabout turn"
  | "notification"
  | "use lane"
  | "exit roundabout"
  | "exit rotary"
  | string;

export type RouteStep = {
  distanceMeters: number;
  durationSeconds: number;
  name: string;
  instruction: string;
  maneuverType: ManeuverType;
  modifier?: string;
};

export type RouteResult = {
  distanceMeters: number;
  durationSeconds: number;
  geometry: LineString;
  steps: RouteStep[];
};

type RawStep = {
  distance: number;
  duration: number;
  name?: string;
  maneuver?: {
    type?: string;
    modifier?: string;
    instruction?: string;
  };
};

type NavigationResponse = {
  code?: string;
  routes?: Array<{
    distance: number;
    duration: number;
    geometry: string | LineString;
    legs?: Array<{
      distance: number;
      duration: number;
      steps?: RawStep[];
    }>;
  }>;
};

function decodePolyline6(encoded: string): [number, number][] {
  // Returns an array of [lat, lng] pairs.
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const len = encoded.length;

  while (index < len) {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    result = 0;
    shift = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    coords.push([lat * 1e-6, lng * 1e-6]);
  }
  return coords;
}

function toLineString(geometry: string | LineString): LineString {
  if (typeof geometry === "string") {
    const latLngs = decodePolyline6(geometry);
    const coordinates = latLngs.map(
      ([lat, lng]) => [lng, lat] as [number, number]
    );
    for (const [lng, lat] of coordinates) {
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new Error(
          `directions: decoded coordinate out of range (lng=${lng}, lat=${lat})`
        );
      }
    }
    return { type: "LineString", coordinates };
  }
  return geometry;
}

function normalizeSteps(raw: RawStep[] | undefined): RouteStep[] {
  if (!raw) return [];
  return raw.map((s) => {
    const m = s.maneuver ?? {};
    const name = s.name ?? "";
    const type = (m.type ?? "continue") as ManeuverType;
    const instruction =
      m.instruction && m.instruction.trim().length > 0
        ? m.instruction
        : fallbackInstruction(type, m.modifier, name);
    return {
      distanceMeters: s.distance,
      durationSeconds: s.duration,
      name,
      instruction,
      maneuverType: type,
      modifier: m.modifier || undefined,
    };
  });
}

function fallbackInstruction(
  type: ManeuverType,
  modifier: string | undefined,
  name: string
): string {
  // Grab's navigation endpoint normally fills `instruction`. This is only
  // used if that field is ever missing — keeps the UI from blanking out.
  const road = name ? ` onto ${name}` : "";
  const mod = modifier ? ` ${modifier}` : "";
  switch (type) {
    case "depart":
      return name ? `Head out on ${name}` : "Head out";
    case "arrive":
      return name ? `Arrive at ${name}` : "Arrive at destination";
    case "turn":
      return `Turn${mod}${road}`.trim();
    case "continue":
    case "new name":
      return `Continue${road}`;
    case "merge":
      return `Merge${road}`;
    case "on ramp":
      return `Take the ramp${road}`;
    case "off ramp":
      return `Take the exit${road}`;
    case "fork":
      return `Keep${mod}${road}`.trim();
    case "roundabout":
    case "rotary":
    case "roundabout turn":
      return `Enter the roundabout${road}`;
    case "exit roundabout":
    case "exit rotary":
      return `Exit the roundabout${road}`;
    case "end of road":
      return `Turn${mod} at the end of the road${road}`.trim();
    default:
      return `${type}${road}`;
  }
}

function requestId(): string {
  return `web-${Math.random().toString(36).slice(2, 10)}`;
}

export async function fetchDirections(
  origin: [number, number],
  dest: [number, number]
): Promise<RouteResult> {
  const params = new URLSearchParams();
  params.append("coordinates", `${origin[0]},${origin[1]}`);
  params.append("coordinates", `${dest[0]},${dest[1]}`);
  params.set("profile", "driving");
  params.set("overview", "full");
  params.set("steps", "true");
  params.set("requestID", requestId());

  const res = await fetch(
    `/api/grabmaps/api/v1/maps/eta/v1/navigation?${params}`
  );
  if (!res.ok) {
    throw new Error(`directions upstream HTTP ${res.status}`);
  }
  const data = (await res.json()) as NavigationResponse;
  const route = data.routes?.[0];
  if (!route) throw new Error("directions response has no routes");

  return {
    distanceMeters: route.distance,
    durationSeconds: route.duration,
    geometry: toLineString(route.geometry),
    steps: normalizeSteps(route.legs?.[0]?.steps),
  };
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h} h ${m} min`;
}
