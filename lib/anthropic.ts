// Server-side Anthropic client. Reads ANTHROPIC_API_KEY + optional
// ANTHROPIC_BASE_URL (Microsoft Foundry deployment) + ANTHROPIC_MODEL.
// Mirrors scripts/_lib/anthropic.ts but scoped for use inside Next route
// handlers — no "node:" / script-only imports.
import Anthropic from "@anthropic-ai/sdk";

export const CHAT_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5";

export function hasAnthropicKey(): boolean {
  return !!(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim());
}

let cached: Anthropic | null = null;

export function getAnthropic(): Anthropic {
  if (cached) return cached;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY missing");
  const baseURL = process.env.ANTHROPIC_BASE_URL?.trim() || undefined;
  cached = new Anthropic({ apiKey, baseURL });
  return cached;
}

export { Anthropic };
