"use client";

import { SUGGESTIONS } from "@/lib/filters";

type Props = {
  active: string | null;
  onToggle: (id: string | null) => void;
};

export default function SuggestionChips({ active, onToggle }: Props) {
  return (
    <div
      className="fixed inset-x-0 z-20 overflow-x-auto px-4"
      style={{
        top: "calc(env(safe-area-inset-top) + 12px)",
        WebkitOverflowScrolling: "touch",
        scrollbarWidth: "none",
      }}
    >
      <div className="flex gap-2 whitespace-nowrap">
        {SUGGESTIONS.map((s) => {
          const isActive = active === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => onToggle(isActive ? null : s.id)}
              className={
                "rounded-full px-3.5 py-2 text-sm font-medium shadow-md backdrop-blur transition-colors " +
                (isActive
                  ? "bg-emerald-600 text-white"
                  : "bg-white/90 text-zinc-800 hover:bg-white")
              }
            >
              {s.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
