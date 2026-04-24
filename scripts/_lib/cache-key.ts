import { createHash } from "node:crypto";

export function cacheKey(platform: string, query: string, extra = ""): string {
  return createHash("sha1")
    .update(`${platform}|${query}|${extra}`)
    .digest("hex")
    .slice(0, 16);
}
