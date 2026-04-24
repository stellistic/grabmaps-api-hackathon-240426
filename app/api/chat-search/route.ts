import { NextResponse } from "next/server";
import { hasAnthropicKey } from "@/lib/anthropic";
import { getChatPlaces } from "@/lib/data-source";
import {
  buildReply,
  detectMerge,
  detectPureAction,
  isFreshQuery,
  keywordExtract,
  llmExtractIntent,
  mergeIntents,
  rank,
  type ChatRequest,
  type ChatResponse,
  type ChatState,
  type ExtractedIntent,
} from "@/lib/chat-search";

export const runtime = "nodejs";

export async function POST(req: Request): Promise<NextResponse> {
  let body: ChatRequest;
  try {
    body = (await req.json()) as ChatRequest;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const message = (body.message ?? "").trim();
  if (!message) {
    return NextResponse.json({ error: "message required" }, { status: 400 });
  }

  const state: ChatState = body.state ?? {};
  const places = getChatPlaces();

  // Branch A — pure-action phrases (select / route), deterministic short-circuit.
  const action = detectPureAction(message, state);
  if (action) {
    const target = places.find((p) => p.id === action.placeId);
    const name = target?.name ?? "that place";
    const reply =
      action.type === "select_place"
        ? `Opening ${name}.`
        : `Routing to ${name}.`;
    const resp: ChatResponse = {
      reply,
      results: [],
      action,
      state: {
        intent: state.intent,
        lastResults: state.lastResults ?? [],
        selectedPlaceId: action.placeId,
      },
    };
    return NextResponse.json(resp);
  }

  // Branch B — deterministic merge phrases (no LLM). Only short-circuits when
  // there's a prior intent to merge into; on a first turn the phrase is part
  // of a fresh query ("romantic hotpot near me") and must go through Branch C
  // so cuisines/vibes are also extracted.
  const merge = detectMerge(message);
  let intent: ExtractedIntent;

  if (merge && state.intent) {
    intent = mergeIntents(state.intent, merge);
  } else {
    // Branch C — full extraction with the freshness heuristic.
    let extracted: ExtractedIntent | null = null;
    if (hasAnthropicKey()) {
      extracted = await llmExtractIntent(message);
    }
    if (!extracted || Object.keys(extracted).length === 0) {
      extracted = keywordExtract(message);
    }

    const fresh = isFreshQuery(message);
    if (fresh || !state.intent) {
      intent = extracted;
    } else {
      intent = mergeIntents(state.intent, extracted);
    }
  }

  const { results, placeIds } = rank(places, intent);
  const reply = buildReply(intent, results);

  const resp: ChatResponse = {
    reply,
    results,
    action: { type: "none" },
    state: {
      intent,
      lastResults: placeIds,
      selectedPlaceId: state.selectedPlaceId,
    },
  };
  return NextResponse.json(resp);
}
