export type Neighborhood =
  | "One-North"
  | "Holland Village"
  | "Rochester"
  | "Ghim Moh";

// UI shape consumed by Map/Sheet/Chip components. The schema-aligned Place
// lives in lib/types.ts; lib/data-source.ts flattens that into this shape.
export type UiPlace = {
  id: string;
  name: string;
  lngLat: [number, number];
  cuisines: string[];
  neighborhood: Neighborhood;
  distanceLabel: string;
  priceLevel: 1 | 2 | 3 | 4;
  vibes: string[];
  goodFor: string[];
  images: string[];
  citation: string;
};

const img = (id: string, n: number) =>
  `https://picsum.photos/seed/${id}-${n}/600/400`;

// Mocks. The real Haidilao One-North entry lives in data/real/ and is merged
// in at request time by lib/data-source.ts.
export const MOCK_PLACES: UiPlace[] = [
  {
    id: "crystal-jade-hv",
    name: "Crystal Jade Kitchen Holland V",
    lngLat: [103.7945, 1.3119],
    cuisines: ["dim sum", "chinese"],
    neighborhood: "Holland Village",
    distanceLabel: "1.2 km",
    priceLevel: 2,
    vibes: ["family", "romantic"],
    goodFor: ["parents", "date"],
    images: [
      img("crystal-jade-hv", 1),
      img("crystal-jade-hv", 2),
      img("crystal-jade-hv", 3),
    ],
    citation:
      "3 XHS posts praise the xiao long bao · 2 IG posts on weekend brunch with family",
  },
  {
    id: "paradise-dynasty",
    name: "Paradise Dynasty Holland V",
    lngLat: [103.7964, 1.3119],
    cuisines: ["dim sum", "chinese"],
    neighborhood: "Holland Village",
    distanceLabel: "1.3 km",
    priceLevel: 3,
    vibes: ["family"],
    goodFor: ["parents"],
    images: [
      img("paradise-dynasty", 1),
      img("paradise-dynasty", 2),
      img("paradise-dynasty", 3),
    ],
    citation:
      "5 XHS posts on the 8-coloured xiao long bao · 3 IG reels, 1 TikTok on parents-approved lunch",
  },
  {
    id: "cedele-rochester",
    name: "Cedele Rochester",
    lngLat: [103.789, 1.305],
    cuisines: ["cafe", "western"],
    neighborhood: "Rochester",
    distanceLabel: "0.7 km",
    priceLevel: 2,
    vibes: ["casual"],
    goodFor: ["budget", "work"],
    images: [
      img("cedele-rochester", 1),
      img("cedele-rochester", 2),
      img("cedele-rochester", 3),
    ],
    citation:
      "2 XHS posts tag 'laptop-friendly' · 4 IG photos of the avocado toast",
  },
  {
    id: "ghim-moh-chwee-kueh",
    name: "Ghim Moh Chwee Kueh",
    lngLat: [103.785, 1.3122],
    cuisines: ["hawker", "chinese"],
    neighborhood: "Ghim Moh",
    distanceLabel: "1.1 km",
    priceLevel: 1,
    vibes: ["casual"],
    goodFor: ["budget"],
    images: [
      img("ghim-moh-chwee-kueh", 1),
      img("ghim-moh-chwee-kueh", 2),
      img("ghim-moh-chwee-kueh", 3),
    ],
    citation:
      "6 XHS posts on the best chwee kueh in the west · 1 TikTok 7am queue",
  },
];
