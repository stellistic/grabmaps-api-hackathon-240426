import Anthropic from "@anthropic-ai/sdk";

import { env, requireEnv } from "./env.js";

// Model string sent in `model`. When running against Microsoft Foundry this
// MUST be the deployment name, not the upstream Claude ID — Foundry ignores
// model IDs it doesn't recognize as a local deployment. Defaults to the
// upstream Haiku 4.5 ID for direct Anthropic API use.
export const ENRICHMENT_MODEL = env("ANTHROPIC_MODEL") ?? "claude-haiku-4-5";

export type Sentiment = "positive" | "mixed" | "negative";

export interface EnrichmentInput {
  id: string;
  platform: "xhs" | "tiktok" | "ig";
  language: string;
  placeName: string;
  title?: string;
  description?: string;
  hashtags?: string[];
}

export interface Enrichment {
  id: string;
  socialProofSnippet: string;
  praisedItems: string[];
  sentiment: Sentiment;
  translationEn?: string;
  placeConfidence: number;
  negativeSignals: string[];
}

let cachedClient: Anthropic | null = null;
export function getClient(): Anthropic {
  if (cachedClient) return cachedClient;
  const apiKey = requireEnv("ANTHROPIC_API_KEY");
  // ANTHROPIC_BASE_URL lets us point at a Microsoft Foundry deployment
  // (e.g. https://<resource>.services.ai.azure.com/anthropic) while keeping
  // the native /v1/messages wire protocol. Omit → direct Anthropic API.
  const baseURL = env("ANTHROPIC_BASE_URL");
  cachedClient = new Anthropic({ apiKey, baseURL });
  return cachedClient;
}

const SYSTEM_PROMPT = `You extract social-proof signals from short-form social posts about Singapore restaurants.

For each input post, return an enrichment object via the report_enrichments tool. Every input post id MUST appear exactly once in the output.

Field rules:
- socialProofSnippet: ONE English sentence, under 140 chars, phrased like a quotable testimonial ("Diners rave about the tomato soup base and attentive service."). No hashtags, no emoji, no first-person. If the post is not actually about the given place, say so briefly.
- praisedItems: 0-6 items. Lowercase English nouns naming specific dishes, drinks, or experiences praised ("tomato broth", "hand-pulled noodles", "attentive service"). Skip generic adjectives. Dedupe.
- sentiment: "positive" | "mixed" | "negative" — holistic read of the post.
- translationEn: required iff language is not "en". Natural English translation of description (max ~300 chars). Omit otherwise.
- placeConfidence: 0.0-1.0. How confidently the post is about the given place, from TEXT SIGNALS ONLY (name match, handle match, neighborhood, dish overlap). Do not use location data. 0.9+ means the place name or handle is explicit; 0.5 means plausible but ambiguous; 0.1 means likely unrelated.
- negativeSignals: markers that the post is NOT about Singapore/this place: ["jb","johor","johorbahru","malaysia","kl","kuala-lumpur","penang"]. Include only those actually present. Empty array if none.

Return valid tool input only. Never invent ids.`;

// report_enrichments tool schema. Mirrors Enrichment shape above.
const ENRICHMENT_TOOL: Anthropic.Tool = {
  name: "report_enrichments",
  description:
    "Report enrichment signals for each input social post. Every input id must appear exactly once.",
  input_schema: {
    type: "object",
    properties: {
      enrichments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            socialProofSnippet: { type: "string" },
            praisedItems: {
              type: "array",
              items: { type: "string" },
            },
            sentiment: {
              type: "string",
              enum: ["positive", "mixed", "negative"],
            },
            translationEn: { type: "string" },
            placeConfidence: {
              type: "number",
              minimum: 0,
              maximum: 1,
            },
            negativeSignals: {
              type: "array",
              items: { type: "string" },
            },
          },
          required: [
            "id",
            "socialProofSnippet",
            "praisedItems",
            "sentiment",
            "placeConfidence",
            "negativeSignals",
          ],
        },
      },
    },
    required: ["enrichments"],
  },
};

function formatPostsForPrompt(posts: EnrichmentInput[]): string {
  // Compact, deterministic serialization so the prefix stays stable across batches.
  return JSON.stringify(
    posts.map((p) => ({
      id: p.id,
      platform: p.platform,
      language: p.language,
      placeName: p.placeName,
      title: p.title ?? "",
      description: p.description ?? "",
      hashtags: p.hashtags ?? [],
    })),
    null,
    2,
  );
}

function normalize(raw: Record<string, unknown>, expectedId: string): Enrichment {
  const id = typeof raw.id === "string" ? raw.id : expectedId;
  const snippet = typeof raw.socialProofSnippet === "string" ? raw.socialProofSnippet.trim() : "";
  const praised = Array.isArray(raw.praisedItems)
    ? (raw.praisedItems as unknown[])
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase())
    : [];
  const sentiment = (raw.sentiment === "positive" || raw.sentiment === "mixed" || raw.sentiment === "negative")
    ? raw.sentiment
    : "positive";
  const translationEn = typeof raw.translationEn === "string" && raw.translationEn.trim().length > 0
    ? raw.translationEn.trim()
    : undefined;
  const confidenceRaw = typeof raw.placeConfidence === "number" ? raw.placeConfidence : 0.5;
  const placeConfidence = Math.max(0, Math.min(1, confidenceRaw));
  const negativeSignals = Array.isArray(raw.negativeSignals)
    ? (raw.negativeSignals as unknown[])
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase())
    : [];

  return {
    id,
    socialProofSnippet: snippet,
    praisedItems: Array.from(new Set(praised)),
    sentiment,
    translationEn,
    placeConfidence,
    negativeSignals: Array.from(new Set(negativeSignals)),
  };
}

/**
 * Batch-enrich up to ~25 posts in a single Haiku 4.5 request.
 *
 * Forces structured output via the report_enrichments tool, so the assistant
 * always returns a parseable tool_use block. Throws on API errors (caller
 * handles retry / fallback). The system prompt is marked with cache_control;
 * note Haiku 4.5's minimum cacheable prefix is 4096 tokens, so caching only
 * fires when the prompt grows past that.
 */
export async function enrichBatch(posts: EnrichmentInput[]): Promise<Enrichment[]> {
  if (posts.length === 0) return [];

  const client = getClient();
  const response = await client.messages.create({
    model: ENRICHMENT_MODEL,
    max_tokens: 4096,
    system: [
      {
        type: "text",
        text: SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      },
    ],
    tools: [ENRICHMENT_TOOL],
    tool_choice: { type: "tool", name: "report_enrichments" },
    messages: [
      {
        role: "user",
        content: `Enrich these ${posts.length} post(s):\n\n${formatPostsForPrompt(posts)}`,
      },
    ],
  });

  const toolBlock = response.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
  );
  if (!toolBlock) {
    throw new Error(
      `Model did not return a tool_use block (stop_reason=${response.stop_reason})`,
    );
  }

  const input = toolBlock.input as { enrichments?: unknown };
  const rawList = Array.isArray(input.enrichments) ? input.enrichments : [];

  // Index by id so a missing post falls through as a partial response
  // rather than shifting the whole batch by position.
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of rawList) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.id === "string") byId.set(rec.id, rec);
    }
  }

  return posts.map((post) => {
    const raw = byId.get(post.id);
    if (!raw) {
      return {
        id: post.id,
        socialProofSnippet: "",
        praisedItems: [],
        sentiment: "positive" as const,
        placeConfidence: 0.5,
        negativeSignals: [],
      };
    }
    return normalize(raw, post.id);
  });
}

export { Anthropic };
