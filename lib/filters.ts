import type { UiPlace } from "./places";

export type Suggestion = {
  id: string;
  label: string;
};

export const SUGGESTIONS: Suggestion[] = [
  { id: "romantic-hotpot", label: "romantic hotpot near me" },
  { id: "cheap-holland", label: "cheap eats in Holland V" },
  { id: "parents-dimsum", label: "where can I bring my parents for dim sum" },
];

export function matchChip(chipId: string, place: UiPlace): boolean {
  switch (chipId) {
    case "romantic-hotpot":
      return (
        place.cuisines.includes("hotpot") && place.vibes.includes("romantic")
      );
    case "cheap-holland":
      return (
        place.priceLevel <= 2 && place.neighborhood === "Holland Village"
      );
    case "parents-dimsum":
      return (
        place.cuisines.includes("dim sum") && place.goodFor.includes("parents")
      );
    default:
      return true;
  }
}

export function highlightedIdsFor(
  chipId: string | null,
  places: UiPlace[]
): Set<string> {
  if (!chipId) return new Set(places.map((p) => p.id));
  return new Set(places.filter((p) => matchChip(chipId, p)).map((p) => p.id));
}
