---
description: Integrate a GrabMaps feature or endpoint using the official local GrabMaps reference
argument-hint: [style|library-init|search|nearby|reverse-geo|directions|mcp]
---

Integrate the GrabMaps `$ARGUMENTS` feature into the codebase.

1. Invoke the `grabmaps-expert` subagent to read `docs/grabmaps-api.md` and summarize:
   - integration surface: library, `GrabMapsLib`, plain MapLibre, HTTP endpoint, or MCP
   - exact URL / method
   - authentication method
   - coordinate order
   - required and optional parameters
   - response fields the UI should use
   - quirks: radius units, `overview=full`, attribution, key exposure

2. Prefer server-side wrappers for protected HTTP calls:
   - `app/api/grabmaps/style/route.ts` for `/api/style.json`
   - `app/api/grabmaps/search/route.ts`
   - `app/api/grabmaps/nearby/route.ts`
   - `app/api/grabmaps/reverse-geo/route.ts`
   - `app/api/grabmaps/directions/route.ts`

3. Put shared request logic in `lib/grabmaps.ts`. Use `fetch`; add no dependencies.

4. Generate a short `rid` correlation ID in every route handler and log:
   - incoming sanitized parameters
   - endpoint called
   - status code
   - summary counts, never the API key

5. For MapLibre sources/layers, add them inside `map.on('load', ...)` only.

6. Update `docs/grabmaps-api.md` under `## Coverage` with the integrated endpoint and file path.

7. Return a minimal local verification command, e.g. `curl 'http://localhost:3000/api/grabmaps/search?keyword=Marina%20Bay%20Sands&lat=1.3521&lng=103.8198'`.

Do not use undocumented `?key=` style URL auth. Do not call `/navigation` for route geometry; use `/direction` with `overview=full`.
