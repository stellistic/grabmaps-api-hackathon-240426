---
name: grabmaps-expert
description: Invoke when writing or reviewing code that initializes GrabMaps, uses MapLibre with Grab styles/tiles, calls GrabMaps Places/nearby/reverse-geo/routing endpoints, or configures GrabMaps MCP. Loads docs/grabmaps-api.md and enforces auth, coordinate-order, attribution, and endpoint-shape guardrails.
---

# GrabMaps implementation skill

Use this skill for any code touching GrabMaps or MapLibre with Grab tiles.

## First steps

1. Read `docs/grabmaps-api.md`.
2. Identify the integration surface: `grab-maps` library, `GrabMapsLib`, plain MapLibre, HTTP API, or MCP.
3. Confirm whether the API key remains server-side. Default to server-only unless the user explicitly accepts a browser-visible hackathon demo key.
4. Update the `## Coverage` section in `docs/grabmaps-api.md` after a successful integration.

## Auth rules

- Protected HTTP calls use `Authorization: Bearer <API_KEY>`.
- Map style uses `GET https://maps.grab.com/api/style.json` with the Bearer header.
- Fetch the style JSON and pass the object to `new maplibregl.Map({ style })`.
- Do not use `?key=` on the style URL.
- If using a string style URL, provide a `transformRequest` that injects the Bearer header for `https://maps.grab.com/api/style.json`.

## Coordinate order rules

| Surface | Order |
|---|---|
| MapLibre center / marker / GeoJSON | `[lng, lat]` |
| `MapBuilder.setCenter` | `[lng, lat]` |
| HTTP POI `location`, nearby `location`, reverse-geo `location` | `lat,lng` string |
| HTTP directions `coordinates` default | repeated `lng,lat`; use `lat_first=true` if sending `lat,lng` |
| Library `client.routing.getRoute` | `[lat, lng]` pairs |

Never “fix” all coordinates globally. Convert at each API boundary.

## Endpoint crib sheet

```txt
GET https://maps.grab.com/api/style.json
GET https://maps.grab.com/api/v1/maps/poi/v1/search
GET https://maps.grab.com/api/v1/maps/place/v2/nearby
GET https://maps.grab.com/api/v1/maps/poi/v1/reverse-geo
GET https://maps.grab.com/api/v1/maps/eta/v1/direction
POST https://maps.grab.com/api/v1/mcp  # transport; tools are schema-defined
```

Key parameters:

- Search: `keyword`, optional `country`, `location`, `limit`.
- Nearby: `location`, `radius` in kilometres, `limit`, `rankBy`, `language`.
- Reverse-geo: `location`, optional `type` (`pickup` / `dropoff`).
- Directions: repeated `coordinates`, `profile`, `overview=full`, `avoid`, `alternatives`, optional `lat_first=true`.

## MapLibre rules

- Put `map.addSource` and `map.addLayer` inside `map.on('load', ...)`.
- Use standard MapLibre `Marker`, `GeolocationControl`, and GeoJSON line layers for custom UI.
- Call `map.remove()` on teardown.
- Keep attribution enabled.

## Common implementation pattern

Server route for authenticated style:

```ts
export async function GET() {
  const res = await fetch('https://maps.grab.com/api/style.json', {
    headers: { Authorization: `Bearer ${process.env.GRABMAPS_API_KEY}` },
  });
  return Response.json(await res.json(), { status: res.status });
}
```

Client MapLibre usage:

```ts
const style = await fetch('/api/grabmaps/style').then((r) => r.json());
const map = new maplibregl.Map({ container, style, center: [lng, lat], zoom });
```

## When docs are insufficient

Say clearly that the local GrabMaps docs do not cover the behavior. Provide a minimal curl command using the documented base URL and Bearer header rather than guessing.
