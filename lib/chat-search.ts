// Pure ranking + intent logic for POST /api/chat-search. No HTTP, no fs —
// the route handler wires it up with getChatPlaces() and the Anthropic client.
import { CHAT_MODEL, Anthropic, getAnthropic } from "./anthropic";
import type { ChatPlace, ChatPostRef } from "./data-source";

export type ExtractedIntent = {
  cuisines?: string[];
  neighborhood?: string;
  vibes?: string[];
  priceHint?: "cheap" | "mid" | "premium";
  occasion?: string;
  mustHave?: string[];
  // Set by "somewhere nearer" / "near me" — ranker biases toward lower distance.
  preferNearer?: boolean;
};

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type ChatState = {
  intent?: ExtractedIntent;
  lastResults?: string[];
  selectedPlaceId?: string;
};

export type ChatActionWithTarget =
  | { type: "select_place"; placeId: string }
  | { type: "route_to_place"; placeId: string };

export type ChatAction = ChatActionWithTarget | { type: "none" };

export type ChatResult = {
  placeId: string;
  name: string;
  reason: string;
  matchedTerms: string[];
  imageUrl?: string;
  formattedAddress?: string;
  neighborhood?: string;
  category?: string;
  cuisineTags?: string[];
  socialProofSnippet?: string;
  praisedItems?: string[];
  distanceLabel?: string;
};

export type ChatRequest = {
  message: string;
  history?: ChatTurn[];
  state?: ChatState;
};

export type ChatResponse = {
  reply: string;
  results: ChatResult[];
  action?: ChatAction;
  state: ChatState;
};

// --- Lexicons --------------------------------------------------------------

const CUISINE_TERMS = [
  "hotpot",
  "dim sum",
  "ramen",
  "sushi",
  "pizza",
  "pasta",
  "chinese",
  "japanese",
  "korean",
  "thai",
  "indian",
  "italian",
  "malay",
  "french",
  "mexican",
  "vietnamese",
  "indonesian",
  "halal",
  "cafe",
  "coffee",
  "bakery",
  "dessert",
  "bbq",
  "burger",
  "brunch",
  "hawker",
  "bak kut teh",
  "laksa",
  "chicken rice",
  "nasi lemak",
];

const NEIGHBORHOOD_ALIASES: Record<string, string> = {
  "one-north": "One-North",
  "one north": "One-North",
  "holland village": "Holland Village",
  "holland v": "Holland Village",
  "ghim moh": "Ghim Moh",
  "rochester": "Rochester",
};

const VIBE_TERMS = [
  "romantic",
  "casual",
  "family",
  "family-friendly",
  "family friendly",
  "date",
  "parents",
  "budget",
  "cozy",
  "lively",
  "quiet",
];

const CATEGORY_WORDS = ["restaurant", "cafe", "bar", "bakery", "kopitiam"];

// --- Phrase detection ------------------------------------------------------

// Ordinals: "first one", "select the second", "pick third", etc.
const ORDINAL_PICK =
  /\b(?:pick|select|choose|open|go\s+with(?:\s+the)?|i'?ll\s+take)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd)\b/i;
// Bare ordinal with a trailing noun ("first one", "third pick").
const ORDINAL_WITH_NOUN =
  /\b(first|1st|second|2nd|third|3rd)\s+(?:one|result|pick|option|choice|place|spot)\b/i;
// "The first" form.
const ORDINAL_DEFINITE =
  /\bthe\s+(first|1st|second|2nd|third|3rd)\b/i;
// Standalone "first" / "second" / "third" as the whole message.
const ORDINAL_SOLO = /^\s*(first|1st|second|2nd|third|3rd)\s*$/i;

const ROUTE_PHRASE =
  /\b(?:route\s+me\s+there|route\s+there|take\s+me\s+there|give\s+me\s+directions|directions|how\s+do\s+i\s+get\s+there|navigate(?:\s+to\s+it)?)\b/i;

function ordinalIndex(word: string): 0 | 1 | 2 {
  const w = word.toLowerCase();
  if (w.startsWith("f") || w === "1st") return 0;
  if (w.startsWith("s") || w === "2nd") return 1;
  return 2;
}

export function detectPureAction(
  message: string,
  state: ChatState | undefined,
): ChatActionWithTarget | null {
  const last = state?.lastResults ?? [];
  const match =
    ORDINAL_PICK.exec(message) ??
    ORDINAL_WITH_NOUN.exec(message) ??
    ORDINAL_DEFINITE.exec(message) ??
    ORDINAL_SOLO.exec(message);
  if (match) {
    const idx = ordinalIndex(match[1]);
    const id = last[idx];
    if (id) return { type: "select_place", placeId: id };
  }
  if (ROUTE_PHRASE.test(message)) {
    const id = state?.selectedPlaceId ?? last[0];
    if (id) return { type: "route_to_place", placeId: id };
  }
  return null;
}

// Merge phrases — deterministic refinements on prior intent.
export function detectMerge(message: string): Partial<ExtractedIntent> | null {
  const m = message.toLowerCase();
  const out: Partial<ExtractedIntent> = {};
  let any = false;

  if (/\b(?:something\s+)?cheaper\b/.test(m)) {
    out.priceHint = "cheap";
    any = true;
  }
  if (/\b(?:somewhere\s+)?(?:nearer|closer)\b/.test(m) || /\bnear\s+me\b/.test(m)) {
    out.preferNearer = true;
    any = true;
  }
  if (/\bmore\s+romantic\b/.test(m)) {
    out.vibes = [...(out.vibes ?? []), "romantic"];
    any = true;
  }
  if (/\bmore\s+family(?:\s*friendly|\s*-friendly)?\b/.test(m)) {
    out.vibes = [...(out.vibes ?? []), "family"];
    any = true;
  }
  if (/\bfor\s+parents\b/.test(m)) {
    out.vibes = [...(out.vibes ?? []), "parents"];
    out.occasion = "parents";
    any = true;
  }

  return any ? out : null;
}

// Freshness heuristic: cuisine/neighborhood/category phrase + no explicit
// follow-up wording → treat as a new query (replace prior intent).
const FOLLOWUP_WORDING =
  /\b(?:cheaper|nearer|closer|more|instead|else|but)\b/i;

export function isFreshQuery(message: string): boolean {
  const m = message.toLowerCase();
  const hasCuisine = CUISINE_TERMS.some((c) => m.includes(c));
  const hasNeighborhood = Object.keys(NEIGHBORHOOD_ALIASES).some((k) =>
    m.includes(k),
  );
  const hasCategory = CATEGORY_WORDS.some((c) => m.includes(c));
  const hasFreshness = hasCuisine || hasNeighborhood || hasCategory;
  if (!hasFreshness) return false;
  return !FOLLOWUP_WORDING.test(message);
}

// --- Keyword fallback extraction ------------------------------------------

export function keywordExtract(message: string): ExtractedIntent {
  const m = message.toLowerCase();
  const cuisines = CUISINE_TERMS.filter((c) => m.includes(c));

  let neighborhood: string | undefined;
  for (const [alias, canonical] of Object.entries(NEIGHBORHOOD_ALIASES)) {
    if (m.includes(alias)) {
      neighborhood = canonical;
      break;
    }
  }

  const vibes = VIBE_TERMS.filter((v) => m.includes(v));

  let priceHint: ExtractedIntent["priceHint"] | undefined;
  if (/\b(cheap|budget|affordable|cheap\s+eats)\b/.test(m)) priceHint = "cheap";
  else if (/\b(premium|fancy|fine\s+dining|high\s+end|luxury|upscale)\b/.test(m))
    priceHint = "premium";

  const preferNearer =
    /\b(near\s+me|nearby|nearer|closer)\b/.test(m) || undefined;

  let occasion: string | undefined;
  if (/\b(date\s+night|date)\b/.test(m)) occasion = "date";
  else if (/\b(parents|mom|dad|family)\b/.test(m)) occasion = "family";
  else if (/\b(birthday|anniversary|celebration)\b/.test(m))
    occasion = "celebration";
  else if (/\b(brunch|lunch|dinner|breakfast)\b/.test(m)) {
    const match = /\b(brunch|lunch|dinner|breakfast)\b/.exec(m);
    if (match) occasion = match[1];
  }

  const out: ExtractedIntent = {};
  if (cuisines.length) out.cuisines = Array.from(new Set(cuisines));
  if (neighborhood) out.neighborhood = neighborhood;
  if (vibes.length) out.vibes = Array.from(new Set(vibes));
  if (priceHint) out.priceHint = priceHint;
  if (occasion) out.occasion = occasion;
  if (preferNearer) out.preferNearer = true;
  return out;
}

// --- LLM extraction --------------------------------------------------------

const INTENT_TOOL: Anthropic.Tool = {
  name: "report_intent",
  description:
    "Extract the user's restaurant-search intent from their message.",
  input_schema: {
    type: "object",
    properties: {
      cuisines: {
        type: "array",
        items: { type: "string" },
        description:
          "Cuisines or dishes the user wants. Lowercase nouns: 'hotpot', 'dim sum', 'chinese'.",
      },
      neighborhood: {
        type: "string",
        description:
          "One of: One-North, Holland Village, Ghim Moh, Rochester. Omit if none implied. 'Holland V' = 'Holland Village'.",
      },
      vibes: {
        type: "array",
        items: { type: "string" },
        description:
          "Short vibe descriptors: 'romantic', 'casual', 'family', 'lively', 'cozy', 'quiet'.",
      },
      priceHint: {
        type: "string",
        enum: ["cheap", "mid", "premium"],
      },
      occasion: {
        type: "string",
        description: "Short: 'date', 'parents', 'brunch', 'celebration'.",
      },
      mustHave: {
        type: "array",
        items: { type: "string" },
        description: "Specific dishes or must-have features ('xiao long bao', 'patio seating').",
      },
    },
  },
};

const INTENT_SYSTEM = `You extract restaurant-search intent from short user messages about Singapore food. Return a single structured intent via the report_intent tool.

Rules:
- Return only fields that are clearly implied. Omit empty arrays and empty strings — do not return them.
- cuisines: lowercase singular nouns.
- neighborhood: only the four canonical names (One-North, Holland Village, Ghim Moh, Rochester) when implied.
- priceHint: "cheap" for cheap/budget/affordable, "premium" for fancy/high-end/fine-dining, "mid" only when explicitly "mid-range".
- Never invent fields outside the schema.`;

function normalizeStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = (raw as unknown[])
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  return out.length > 0 ? Array.from(new Set(out)) : undefined;
}

function normalizeIntent(raw: Record<string, unknown>): ExtractedIntent {
  const out: ExtractedIntent = {};
  const cu = normalizeStringArray(raw.cuisines);
  if (cu) out.cuisines = cu;
  if (typeof raw.neighborhood === "string" && raw.neighborhood.trim()) {
    const nb = raw.neighborhood.trim();
    const canonical = NEIGHBORHOOD_ALIASES[nb.toLowerCase()];
    out.neighborhood = canonical ?? nb;
  }
  const vi = normalizeStringArray(raw.vibes);
  if (vi) out.vibes = vi;
  if (
    raw.priceHint === "cheap" ||
    raw.priceHint === "mid" ||
    raw.priceHint === "premium"
  ) {
    out.priceHint = raw.priceHint;
  }
  if (typeof raw.occasion === "string" && raw.occasion.trim()) {
    out.occasion = raw.occasion.trim().toLowerCase();
  }
  const mh = normalizeStringArray(raw.mustHave);
  if (mh) out.mustHave = mh;
  return out;
}

export async function llmExtractIntent(
  message: string,
): Promise<ExtractedIntent | null> {
  try {
    const client = getAnthropic();
    const response = await client.messages.create({
      model: CHAT_MODEL,
      max_tokens: 512,
      system: INTENT_SYSTEM,
      tools: [INTENT_TOOL],
      tool_choice: { type: "tool", name: "report_intent" },
      messages: [{ role: "user", content: message }],
    });
    const tool = response.content.find(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );
    if (!tool) return null;
    const intent = normalizeIntent(tool.input as Record<string, unknown>);
    return Object.keys(intent).length > 0 ? intent : null;
  } catch (err) {
    console.warn("[chat-search] llm extract failed:", err);
    return null;
  }
}

// --- Ranker ----------------------------------------------------------------

interface ScoredPlace {
  place: ChatPlace;
  score: number;
  matched: string[];
  topPost?: ChatPostRef;
}

const CHEAP_CATEGORY_RE = /\b(hawker|kopitiam|food\s*court|cafe|bakery)\b/;
const PREMIUM_CATEGORY_RE = /\b(fine\s*dining|brasserie|omakase)\b/;

function scoreOne(place: ChatPlace, intent: ExtractedIntent): ScoredPlace {
  let score = 0;
  const matched: string[] = [];

  const cuisines = (intent.cuisines ?? []).map((c) => c.toLowerCase());
  const tags = place.cuisineTags.map((t) => t.toLowerCase());
  const category = (place.category ?? "").toLowerCase();

  for (const cu of cuisines) {
    const tagHit = tags.some((t) => t.includes(cu) || cu.includes(t));
    const catHit = category.includes(cu);
    if (tagHit) {
      score += 3;
      matched.push(cu);
    } else if (catHit) {
      score += 2;
      matched.push(cu);
    }
  }

  if (
    intent.neighborhood &&
    place.neighborhood.toLowerCase() === intent.neighborhood.toLowerCase()
  ) {
    score += 2;
    matched.push(place.neighborhood);
  }

  const vibes = (intent.vibes ?? []).map((v) => v.toLowerCase());
  for (const v of vibes) {
    const hit = place.topPosts.some(
      (p) =>
        (p.snippet?.toLowerCase().includes(v) ?? false) ||
        p.praisedItems.some((i) => i.toLowerCase().includes(v)),
    );
    if (hit) {
      score += 1;
      matched.push(v);
    }
  }

  const mustHave = (intent.mustHave ?? []).map((s) => s.toLowerCase());
  for (const mh of mustHave) {
    const hit = place.topPosts.some(
      (p) =>
        (p.snippet?.toLowerCase().includes(mh) ?? false) ||
        p.praisedItems.some((i) => i.toLowerCase().includes(mh)),
    );
    if (hit) {
      score += 2;
      matched.push(mh);
    }
  }

  if (place.topPosts.some((p) => p.sentiment === "positive")) {
    score += 1;
  }
  if (place.hasLocalMedia) {
    score += 1;
  }

  if (intent.priceHint === "cheap" && CHEAP_CATEGORY_RE.test(category)) {
    score += 1;
    matched.push("cheap");
  } else if (
    intent.priceHint === "premium" &&
    PREMIUM_CATEGORY_RE.test(category)
  ) {
    score += 1;
    matched.push("premium");
  }

  if (intent.preferNearer) {
    score -= Math.min(place.distanceKm, 3) * 0.4;
  }

  const topPost = place.topPosts.find((p) => p.snippet) ?? place.topPosts[0];
  return { place, score, matched, topPost };
}

function buildReason(scored: ScoredPlace): string {
  const { place, matched, topPost } = scored;
  const uniq = Array.from(new Set(matched));
  const bits: string[] = [];
  if (uniq.length > 0) bits.push(uniq.slice(0, 2).join(" + "));
  bits.push(`in ${place.neighborhood}`);
  const lead = bits.join(" · ");
  if (topPost?.snippet) return `${lead} · ${topPost.snippet}`;
  return lead;
}

export function rank(
  places: ChatPlace[],
  intent: ExtractedIntent,
): { results: ChatResult[]; placeIds: string[] } {
  const scored = places.map((p) => scoreOne(p, intent));

  let qualifying = scored.filter((s) => s.score > 0);
  if (qualifying.length === 0) {
    // Empty-intent or no matches: fall back to places with local hero images.
    qualifying = scored.filter((s) => s.place.hasLocalMedia);
  }
  qualifying.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.place.distanceKm - b.place.distanceKm;
  });

  const top = qualifying.slice(0, 3);
  const results: ChatResult[] = top.map((scoredPlace) => {
    const { place, matched, topPost } = scoredPlace;
    return {
      placeId: place.id,
      name: place.name,
      reason: buildReason(scoredPlace),
      matchedTerms: Array.from(new Set(matched)),
      imageUrl: place.heroImage,
      formattedAddress: place.formattedAddress,
      neighborhood: place.neighborhood,
      category: place.category,
      cuisineTags: place.cuisineTags,
      socialProofSnippet: topPost?.snippet,
      praisedItems: topPost?.praisedItems,
      distanceLabel: place.distanceLabel,
    };
  });

  return { results, placeIds: top.map((s) => s.place.id) };
}

// --- Reply template --------------------------------------------------------

export function buildReply(
  intent: ExtractedIntent,
  results: ChatResult[],
): string {
  if (results.length === 0) {
    return "I couldn't find a good match — try a different cuisine or area?";
  }
  // Only mention cuisine/neighborhood when they actually fired for at least
  // one result. Otherwise the reply claims matches the ranker didn't find.
  const firedTerms = new Set<string>();
  for (const r of results) {
    for (const t of r.matchedTerms) firedTerms.add(t.toLowerCase());
  }
  const cuisineHits = (intent.cuisines ?? []).filter((c) =>
    firedTerms.has(c.toLowerCase()),
  );
  const hoodHit =
    intent.neighborhood && firedTerms.has(intent.neighborhood.toLowerCase())
      ? intent.neighborhood
      : undefined;

  const parts: string[] = [];
  if (cuisineHits.length > 0) parts.push(cuisineHits.join(" / "));
  if (hoodHit) parts.push(`in ${hoodHit}`);
  if (intent.priceHint === "cheap" && firedTerms.has("cheap"))
    parts.push("(cheap)");
  else if (intent.priceHint === "premium" && firedTerms.has("premium"))
    parts.push("(premium)");

  if (parts.length === 0) {
    return `Here are ${results.length} picks you might like.`;
  }
  return `Found ${results.length} ${parts.join(" ")} for you.`;
}

// --- Intent merge helper (used by route handler) --------------------------

export function mergeIntents(
  prior: ExtractedIntent | undefined,
  next: Partial<ExtractedIntent>,
): ExtractedIntent {
  const base = prior ?? {};
  const out: ExtractedIntent = { ...base, ...next };
  // vibes extend, don't overwrite.
  const priorVibes = base.vibes ?? [];
  const nextVibes = next.vibes ?? [];
  if (priorVibes.length > 0 || nextVibes.length > 0) {
    const combined = Array.from(new Set([...priorVibes, ...nextVibes]));
    if (combined.length > 0) out.vibes = combined;
  }
  return out;
}
