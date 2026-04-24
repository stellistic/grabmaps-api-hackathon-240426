import { describe, it, expect } from "vitest";
import {
  decodePolyline6,
  formatDistance,
  formatDuration,
  normalizeSteps,
  toLineString,
  type LineString,
  type RawStep,
} from "@/lib/directions";

// Reference polyline6 encoder — mirrors the standard algorithm at 1e-6 so we
// can roundtrip test the decoder without shipping an encoder in production.
function encodePolyline6(coords: Array<[number, number]>): string {
  let out = "";
  let prevLat = 0;
  let prevLng = 0;
  for (const [lat, lng] of coords) {
    const iLat = Math.round(lat * 1e6);
    const iLng = Math.round(lng * 1e6);
    out += encodeValue(iLat - prevLat);
    out += encodeValue(iLng - prevLng);
    prevLat = iLat;
    prevLng = iLng;
  }
  return out;
}

function encodeValue(v: number): string {
  let value = v < 0 ? ~(v << 1) : v << 1;
  let out = "";
  while (value >= 0x20) {
    out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
    value >>= 5;
  }
  out += String.fromCharCode(value + 63);
  return out;
}

// --- decodePolyline6 ------------------------------------------------------

describe("decodePolyline6", () => {
  it("returns an empty array for an empty input", () => {
    expect(decodePolyline6("")).toEqual([]);
  });

  it("roundtrips a single Singapore-scale point", () => {
    const encoded = encodePolyline6([[1.3008, 103.7881]]);
    const decoded = decodePolyline6(encoded);
    expect(decoded).toHaveLength(1);
    expect(decoded[0][0]).toBeCloseTo(1.3008, 5);
    expect(decoded[0][1]).toBeCloseTo(103.7881, 5);
  });

  it("roundtrips multiple points", () => {
    const input: Array<[number, number]> = [
      [1.3008, 103.7881],
      [1.3066, 103.7886],
      [1.3119, 103.796],
    ];
    const decoded = decodePolyline6(encodePolyline6(input));
    expect(decoded).toHaveLength(3);
    for (let i = 0; i < input.length; i++) {
      expect(decoded[i][0]).toBeCloseTo(input[i][0], 5);
      expect(decoded[i][1]).toBeCloseTo(input[i][1], 5);
    }
  });

  // Regression for the polyline5-vs-polyline6 bug. Singapore-scale input
  // must decode to ~Singapore-scale output (lat 1–2, lng 100–105) — a
  // precision off by 10× previously flung the camera into the Atlantic.
  it("decodes to ~Singapore range, not 10× too-large", () => {
    const encoded = encodePolyline6([[1.3008, 103.7881]]);
    const [lat, lng] = decodePolyline6(encoded)[0];
    expect(lat).toBeGreaterThan(1);
    expect(lat).toBeLessThan(2);
    expect(lng).toBeGreaterThan(100);
    expect(lng).toBeLessThan(105);
  });
});

// --- toLineString ---------------------------------------------------------

describe("toLineString", () => {
  it("passes through an existing LineString", () => {
    const ls: LineString = {
      type: "LineString",
      coordinates: [[103.78, 1.3]],
    };
    expect(toLineString(ls)).toBe(ls);
  });

  it("decodes a polyline string and swaps to [lng, lat]", () => {
    const encoded = encodePolyline6([[1.3008, 103.7881]]);
    const result = toLineString(encoded);
    expect(result.type).toBe("LineString");
    expect(result.coordinates).toHaveLength(1);
    const [lng, lat] = result.coordinates[0];
    expect(lng).toBeCloseTo(103.7881, 5);
    expect(lat).toBeCloseTo(1.3008, 5);
  });

  it("throws on out-of-range decoded coordinates", () => {
    // lat=200 is invalid latitude. Encoder rounds 200 * 1e6 = 200_000_000;
    // decode returns 200 and the range check in toLineString fires.
    const badEncoded = encodePolyline6([[200, 500]]);
    expect(() => toLineString(badEncoded)).toThrow(/out of range/);
  });
});

// --- normalizeSteps -------------------------------------------------------

describe("normalizeSteps", () => {
  it("returns [] for undefined input", () => {
    expect(normalizeSteps(undefined)).toEqual([]);
  });

  it("returns [] for an empty array input", () => {
    expect(normalizeSteps([])).toEqual([]);
  });

  it("passes through a non-empty provided instruction", () => {
    const raw: RawStep[] = [
      {
        distance: 100,
        duration: 10,
        maneuver: {
          type: "turn",
          modifier: "left",
          instruction: "Turn left onto Portsdown Road",
        },
      },
    ];
    expect(normalizeSteps(raw)[0].instruction).toBe(
      "Turn left onto Portsdown Road",
    );
  });

  it("falls back to a generated instruction when instruction is empty", () => {
    const raw: RawStep[] = [
      {
        distance: 100,
        duration: 10,
        name: "Commonwealth Ave",
        maneuver: { type: "turn", modifier: "right" },
      },
    ];
    const out = normalizeSteps(raw)[0];
    expect(out.instruction).toMatch(/turn right.*commonwealth ave/i);
    expect(out.maneuverType).toBe("turn");
    expect(out.modifier).toBe("right");
  });

  it("builds a depart fallback with the road name", () => {
    const raw: RawStep[] = [
      {
        distance: 10,
        duration: 1,
        name: "Portsdown",
        maneuver: { type: "depart" },
      },
    ];
    expect(normalizeSteps(raw)[0].instruction).toMatch(
      /head out on portsdown/i,
    );
  });

  it("defaults maneuverType to 'continue' when none provided", () => {
    const raw: RawStep[] = [
      { distance: 5, duration: 1, name: "Foo St", maneuver: {} },
    ];
    expect(normalizeSteps(raw)[0].maneuverType).toBe("continue");
  });
});

// --- formatDistance -------------------------------------------------------

describe("formatDistance", () => {
  it("renders metres under 1 km (rounded)", () => {
    expect(formatDistance(0)).toBe("0 m");
    expect(formatDistance(250)).toBe("250 m");
    expect(formatDistance(999)).toBe("999 m");
    expect(formatDistance(123.6)).toBe("124 m");
  });

  it("renders km with 1 decimal from 1000 m", () => {
    expect(formatDistance(1000)).toBe("1.0 km");
    expect(formatDistance(1500)).toBe("1.5 km");
    expect(formatDistance(12345)).toBe("12.3 km");
  });
});

// --- formatDuration -------------------------------------------------------

describe("formatDuration", () => {
  it("renders seconds under 1 min", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(59)).toBe("59 s");
  });

  it("renders minutes from 60 s", () => {
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(120)).toBe("2 min");
    expect(formatDuration(900)).toBe("15 min");
  });

  it("renders hours + minutes over 1 h", () => {
    expect(formatDuration(3720)).toBe("1 h 2 min");
    expect(formatDuration(7260)).toBe("2 h 1 min");
  });
});
