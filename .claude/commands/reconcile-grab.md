---
description: Reconcile Google-seeded places with GrabMaps POI IDs. Run only on Friday after getting GrabMaps access.
---

Swap each `places.source='google'` row over to `source='grabmaps'` with the correct `grabmaps_place_id`, preserving all `post_place_links`.

**Prerequisites** (verify before proceeding):
- `GRABMAPS_API_KEY` is set in `.env.local`
- `lib/grabmaps.ts` has a working `nearby(lat, lng, radius)` function (test with curl first)
- `docs/grabmaps-api.md` is populated with the Places/Search endpoint shape

**Procedure**:
1. Run `scripts/reconcile-grab.ts` in dry-run mode first (prints matches without updating DB). Review the output.
2. Use `db-explorer` to spot-check: pick 5 random places, verify the matched Grab POI by name and distance.
3. If >90% of places matched with confidence >0.8, run reconcile for real.
4. For unmatched places (should be <10%): either hand-match by looking up the Grab ID manually, or drop the place with `source='unmatched'` flag (do not delete — preserves posts table referential integrity).
5. After reconciliation, re-run the query that your app's main list endpoint uses, confirm the same places come back.

**Time budget**: 20 min. If this blows past 30 min, stop and fall back to Google-only demo — do not eat into UI polish time.

Report: how many places matched, how many manual overrides, how many dropped.
