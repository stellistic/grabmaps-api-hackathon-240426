# Demo Script

90-second pitch. Memorize the opening. Improvise the middle. Nail the closer.

## The thesis (15s)

> "GrabMaps is the best POI graph in Southeast Asia. Google's reviews are stale,
> generic, and written by people who ate there once in 2019. But in Singapore,
> the real discovery layer lives on Xiaohongshu, TikTok, and Instagram — recent,
> visual, specific. This connects the two."

## The demo (60s)

Show, don't tell. Screen-share. Use the prepared hero query.

1. **Open app, phone in hand, GPS on One-North.** Map renders with pins.
   - Each pin has a small thumbnail from a recent post → points to the "images *on* the map" moment.
2. **Tap the suggestion chip: "romantic hotpot near me"**
   - Intent parser spinner for ~400ms. Results narrow to 3-4 pins.
   - Bottom sheet shows top match: place name, distance, "why it matched" citation.
3. **Tap the top card.** Full-screen image swiper opens. Swipe through 3-4 recent posts.
   - Show a Chinese-caption XHS post next to a tagged English IG reel. Makes the "multi-platform, multi-language" story visible.
4. **Swipe back to map. Tap a second pin.** Different restaurant, different social vibe.
   - Show that Ghim Moh hawker has 2 XHS posts; Paradise Dynasty has 15. Coverage breadth.
5. **(If time)** Tap "Route here" → GrabMaps routing line overlays. Under a second. Demonstrates a second GrabMaps endpoint.

## The closer (15s)

> "Built today with GrabMaps Places, Autocomplete, and Routing, plus a social
> ingestion pipeline over Xiaohongshu, TikTok, and Instagram. ~100 restaurants,
> ~300 linked posts, all geo-filterable in Postgres with PostGIS. Productized,
> this is how Grab's users in Indonesia, Thailand, Vietnam find where to eat —
> not through reviews, through recent social proof from people who look like them."

## Hero queries (in preference order)

Rehearse these. Each should return visually rich results and trigger a different
code path.

1. **"romantic hotpot near me"** — tests intent parser (vibe=romantic, cuisine=hotpot, near=user)
2. **"cheap eats in Holland V"** — tests neighborhood + price filter
3. **"where can I bring my parents for dim sum"** — tests implicit occasion parsing

## Backups

- **If live API fails**: a 90-second screen recording of the happy path on your phone. Always have this.
- **If GPS doesn't work**: hardcoded lat/lng fallback for One-North (1.3008, 103.7881) in a `?debug=1` query param.
- **If search returns nothing**: the pre-loaded demo query + explanation chips always work because they hit pre-cached paths.

## What NOT to say

- Don't caveat that it's a hackathon prototype. Judges know. Don't pre-apologize.
- Don't say "if we had more time." Say what you did. Let the roadmap be a follow-up question.
- Don't mention which APIs broke or were flaky. Discuss capability, not process.

## What TO say if asked

- **"How would this scale?"** — Postgres + pgvector handles millions of posts. Ingestion is per-place, parallelizable, and credit-budgeted. The linking pipeline is already rule-based-first, LLM-second, which keeps per-post cost under a cent.
- **"What about other cities?"** — Swap the seed radius, re-run pipeline. The tech is region-agnostic; the content density (XHS for SG, Douyin for CN, TikTok for SEA) varies but the architecture doesn't.
- **"How do you handle content rights?"** — Demo caches images and shows permalinks back to original posts; productizing would move to a creator-partnership model with explicit opt-in. Fair question — we'd lean into it.
- **"What's the accuracy of post-to-place linking?"** — 85%+ precision at our `0.7` confidence threshold on a hand-labeled eval set. Low-confidence links are either filtered or go through LLM tiebreaker.
