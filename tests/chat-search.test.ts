import { describe, it, expect } from "vitest";
import {
  buildReply,
  detectMerge,
  detectPureAction,
  isFreshQuery,
  keywordExtract,
  mergeIntents,
  rank,
  type ChatResult,
  type ChatState,
  type ExtractedIntent,
} from "@/lib/chat-search";
import type { ChatPlace } from "@/lib/data-source";

function makePlace(overrides: Partial<ChatPlace> = {}): ChatPlace {
  return {
    id: "grab:test-1",
    name: "Test Place",
    neighborhood: "One-North",
    rawNeighborhood: "One-North",
    formattedAddress: "1 Test Road",
    category: "food and beverage",
    cuisineTags: [],
    lngLat: [103.78, 1.3],
    distanceKm: 0.5,
    distanceLabel: "0.5 km",
    hasLocalMedia: false,
    heroImage: undefined,
    topPosts: [],
    ...overrides,
  };
}

function makeResult(overrides: Partial<ChatResult> = {}): ChatResult {
  return {
    placeId: "grab:test-1",
    name: "Test Place",
    reason: "reason",
    matchedTerms: [],
    ...overrides,
  };
}

// --- Pure-action phrase detection -----------------------------------------

describe("detectPureAction", () => {
  const withLast = { lastResults: ["a", "b", "c"] } as ChatState;

  it("select_place for 'first one'", () => {
    expect(detectPureAction("first one", withLast)).toEqual({
      type: "select_place",
      placeId: "a",
    });
  });

  it("select_place for 'the second'", () => {
    expect(detectPureAction("the second", withLast)).toEqual({
      type: "select_place",
      placeId: "b",
    });
  });

  it("select_place for bare 'third'", () => {
    expect(detectPureAction("third", withLast)).toEqual({
      type: "select_place",
      placeId: "c",
    });
  });

  it("select_place for 'select first'", () => {
    expect(detectPureAction("select first", withLast)).toEqual({
      type: "select_place",
      placeId: "a",
    });
  });

  it("route_to_place prefers selectedPlaceId over lastResults[0]", () => {
    const state: ChatState = { lastResults: ["a", "b"], selectedPlaceId: "b" };
    expect(detectPureAction("how do I get there", state)).toEqual({
      type: "route_to_place",
      placeId: "b",
    });
  });

  it("route_to_place falls back to lastResults[0] when no selection", () => {
    expect(detectPureAction("directions", withLast)).toEqual({
      type: "route_to_place",
      placeId: "a",
    });
  });

  it("returns null on empty state even for action phrases", () => {
    expect(detectPureAction("route me there", {})).toBeNull();
    expect(detectPureAction("first one", {})).toBeNull();
    expect(detectPureAction("route me there", undefined)).toBeNull();
  });

  it("returns null for non-action queries", () => {
    expect(detectPureAction("romantic hotpot", withLast)).toBeNull();
    expect(detectPureAction("italian food", withLast)).toBeNull();
  });
});

// --- Merge-phrase detection -----------------------------------------------

describe("detectMerge", () => {
  it("extracts priceHint from 'something cheaper' and bare 'cheaper'", () => {
    expect(detectMerge("something cheaper")).toEqual({ priceHint: "cheap" });
    expect(detectMerge("cheaper")).toEqual({ priceHint: "cheap" });
  });

  it("sets preferNearer from near/closer phrases", () => {
    expect(detectMerge("near me")).toEqual({ preferNearer: true });
    expect(detectMerge("closer")).toEqual({ preferNearer: true });
    expect(detectMerge("somewhere nearer")).toEqual({ preferNearer: true });
  });

  it("merges vibes for 'more romantic'", () => {
    expect(detectMerge("more romantic")).toEqual({ vibes: ["romantic"] });
  });

  it("merges vibes for 'more family friendly' and 'more family'", () => {
    expect(detectMerge("more family friendly")).toEqual({ vibes: ["family"] });
    expect(detectMerge("more family")).toEqual({ vibes: ["family"] });
  });

  it("sets vibes + occasion for 'for parents'", () => {
    expect(detectMerge("for parents")).toEqual({
      vibes: ["parents"],
      occasion: "parents",
    });
  });

  it("returns null when no merge phrase present", () => {
    expect(detectMerge("romantic hotpot")).toBeNull();
    expect(detectMerge("italian restaurants")).toBeNull();
    expect(detectMerge("")).toBeNull();
  });
});

// --- Freshness heuristic --------------------------------------------------

describe("isFreshQuery", () => {
  it("is true on cuisine mention without follow-up wording", () => {
    expect(isFreshQuery("hotpot near me")).toBe(true);
    expect(isFreshQuery("italian food")).toBe(true);
  });

  it("is true on neighborhood mention", () => {
    expect(isFreshQuery("food in Holland V")).toBe(true);
  });

  it("is true on category word ('cafe', 'restaurant')", () => {
    expect(isFreshQuery("find me a cafe")).toBe(true);
    expect(isFreshQuery("italian restaurant")).toBe(true);
  });

  it("is false when follow-up wording is present alongside freshness", () => {
    expect(isFreshQuery("italian instead")).toBe(false);
    expect(isFreshQuery("more hotpot")).toBe(false);
    expect(isFreshQuery("else cafe")).toBe(false);
  });

  it("is false when message has no freshness signal", () => {
    expect(isFreshQuery("something cheaper")).toBe(false);
    expect(isFreshQuery("near me")).toBe(false);
    expect(isFreshQuery("")).toBe(false);
  });
});

// --- Keyword fallback extractor -------------------------------------------

describe("keywordExtract", () => {
  it("extracts a single cuisine", () => {
    expect(keywordExtract("hotpot").cuisines).toEqual(["hotpot"]);
  });

  it("maps 'Holland V' to 'Holland Village'", () => {
    expect(keywordExtract("cheap eats in Holland V").neighborhood).toBe(
      "Holland Village",
    );
  });

  it("maps 'one north' to 'One-North'", () => {
    expect(keywordExtract("food in one north").neighborhood).toBe("One-North");
  });

  it("detects priceHint 'cheap'", () => {
    expect(keywordExtract("cheap eats").priceHint).toBe("cheap");
    expect(keywordExtract("budget food").priceHint).toBe("cheap");
  });

  it("detects priceHint 'premium'", () => {
    expect(keywordExtract("fine dining tonight").priceHint).toBe("premium");
    expect(keywordExtract("high end japanese").priceHint).toBe("premium");
  });

  it("detects preferNearer", () => {
    expect(keywordExtract("near me").preferNearer).toBe(true);
    expect(keywordExtract("closer please").preferNearer).toBe(true);
  });

  it("extracts occasion", () => {
    expect(keywordExtract("date night").occasion).toBe("date");
    expect(keywordExtract("take my parents").occasion).toBe("family");
    expect(keywordExtract("anniversary dinner").occasion).toBe("celebration");
  });

  it("captures a rich multi-signal query", () => {
    const out = keywordExtract("romantic hotpot near me in Holland V");
    expect(out.cuisines).toContain("hotpot");
    expect(out.vibes).toContain("romantic");
    expect(out.preferNearer).toBe(true);
    expect(out.neighborhood).toBe("Holland Village");
  });

  it("returns an empty intent for an empty message", () => {
    expect(keywordExtract("")).toEqual({});
  });
});

// --- mergeIntents ---------------------------------------------------------

describe("mergeIntents", () => {
  it("overwrites scalar fields with new values", () => {
    const prior: ExtractedIntent = { priceHint: "mid" };
    expect(mergeIntents(prior, { priceHint: "cheap" }).priceHint).toBe("cheap");
  });

  it("preserves prior fields that the next partial doesn't touch", () => {
    const prior: ExtractedIntent = {
      cuisines: ["hotpot"],
      neighborhood: "One-North",
    };
    const merged = mergeIntents(prior, { priceHint: "cheap" });
    expect(merged.cuisines).toEqual(["hotpot"]);
    expect(merged.neighborhood).toBe("One-North");
    expect(merged.priceHint).toBe("cheap");
  });

  it("extends vibes instead of overwriting", () => {
    const merged = mergeIntents({ vibes: ["romantic"] }, { vibes: ["family"] });
    expect(merged.vibes?.sort()).toEqual(["family", "romantic"]);
  });

  it("dedupes vibes on extend", () => {
    const merged = mergeIntents(
      { vibes: ["romantic"] },
      { vibes: ["romantic", "cozy"] },
    );
    expect(merged.vibes?.sort()).toEqual(["cozy", "romantic"]);
  });

  it("handles undefined prior", () => {
    expect(mergeIntents(undefined, { cuisines: ["italian"] })).toEqual({
      cuisines: ["italian"],
    });
  });
});

// --- Ranker ---------------------------------------------------------------

describe("rank", () => {
  it("prefers cuisine-tag match (+3) over plain places", () => {
    const places = [
      makePlace({ id: "hit", cuisineTags: ["italian"] }),
      makePlace({ id: "miss", cuisineTags: [] }),
    ];
    const { placeIds } = rank(places, { cuisines: ["italian"] });
    expect(placeIds[0]).toBe("hit");
  });

  it("prefers neighborhood match (+2)", () => {
    const places = [
      makePlace({ id: "wrong", neighborhood: "One-North" }),
      makePlace({ id: "right", neighborhood: "Holland Village" }),
    ];
    const { placeIds } = rank(places, { neighborhood: "Holland Village" });
    expect(placeIds[0]).toBe("right");
  });

  it("breaks ties by distance ascending", () => {
    const places = [
      makePlace({
        id: "far",
        neighborhood: "Holland Village",
        distanceKm: 5,
      }),
      makePlace({
        id: "near",
        neighborhood: "Holland Village",
        distanceKm: 1,
      }),
    ];
    const { placeIds } = rank(places, { neighborhood: "Holland Village" });
    expect(placeIds).toEqual(["near", "far"]);
  });

  it("caps at top 3 results", () => {
    const places = Array.from({ length: 5 }, (_, i) =>
      makePlace({ id: `p-${i}`, cuisineTags: ["italian"] }),
    );
    const { placeIds } = rank(places, { cuisines: ["italian"] });
    expect(placeIds).toHaveLength(3);
  });

  it("falls back to local-media places when nothing scores > 0", () => {
    const places = [
      makePlace({ id: "no-media", hasLocalMedia: false }),
      makePlace({ id: "media", hasLocalMedia: true }),
    ];
    const { placeIds } = rank(places, {});
    expect(placeIds).toContain("media");
  });

  it("applies preferNearer distance penalty", () => {
    const places = [
      makePlace({
        id: "near",
        cuisineTags: ["italian"],
        distanceKm: 0.1,
      }),
      makePlace({
        id: "far",
        cuisineTags: ["italian"],
        distanceKm: 10,
      }),
    ];
    const { placeIds } = rank(places, {
      cuisines: ["italian"],
      preferNearer: true,
    });
    expect(placeIds[0]).toBe("near");
  });

  it("populates ChatResult fields from the place + top post", () => {
    const place = makePlace({
      id: "grab:abc",
      name: "Testeria",
      cuisineTags: ["italian"],
      formattedAddress: "12 Test St",
      neighborhood: "Holland Village",
      category: "food and beverage::italian",
      heroImage: "/images/tiktok/1/cover.jpg",
      distanceLabel: "1.2 km",
      hasLocalMedia: true,
      topPosts: [
        {
          id: "tiktok:1",
          platform: "tiktok",
          postUrl: "https://tiktok.com/...",
          snippet: "Great pasta.",
          praisedItems: ["pasta"],
          sentiment: "positive",
          placeConfidence: 0.9,
        },
      ],
    });
    const { results } = rank([place], { cuisines: ["italian"] });
    const r = results[0];
    expect(r.placeId).toBe("grab:abc");
    expect(r.name).toBe("Testeria");
    expect(r.neighborhood).toBe("Holland Village");
    expect(r.formattedAddress).toBe("12 Test St");
    expect(r.category).toBe("food and beverage::italian");
    expect(r.imageUrl).toBe("/images/tiktok/1/cover.jpg");
    expect(r.distanceLabel).toBe("1.2 km");
    expect(r.socialProofSnippet).toBe("Great pasta.");
    expect(r.praisedItems).toEqual(["pasta"]);
    expect(r.matchedTerms).toContain("italian");
  });
});

// --- buildReply -----------------------------------------------------------

describe("buildReply", () => {
  it("apologises when no results", () => {
    expect(buildReply({}, [])).toMatch(/couldn't find/i);
  });

  it("mentions the cuisine when it fired on at least one result", () => {
    const results = [makeResult({ matchedTerms: ["italian"] })];
    expect(buildReply({ cuisines: ["italian"] }, results)).toMatch(/italian/i);
  });

  it("does NOT mention the cuisine when no result matched it", () => {
    // Regression: earlier bug produced "Found 3 hotpot for you" even when
    // zero results actually matched hotpot. Keep the reply honest.
    const results = [makeResult({ matchedTerms: [] })];
    expect(buildReply({ cuisines: ["hotpot"] }, results)).not.toMatch(/hotpot/i);
  });

  it("mentions the neighborhood when matched", () => {
    const results = [makeResult({ matchedTerms: ["Holland Village"] })];
    expect(
      buildReply({ neighborhood: "Holland Village" }, results),
    ).toMatch(/Holland Village/);
  });
});
