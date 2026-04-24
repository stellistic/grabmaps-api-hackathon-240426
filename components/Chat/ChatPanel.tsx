"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type {
  ChatAction,
  ChatResponse,
  ChatResult,
  ChatState,
  ChatTurn,
} from "@/lib/chat-search";

const SUGGESTIONS = [
  "Italian dinner near Buona Vista",
  "Brunch cafés in Holland Village",
  "Cheap hawker bites at Timbre+",
];

type Exchange = {
  user: string;
  assistant?: string;
  results?: ChatResult[];
  action?: ChatAction;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onSelectPlace: (placeId: string) => void;
  onRoutePlace: (placeId: string) => void;
};

export default function ChatPanel({
  open,
  onClose,
  onSelectPlace,
  onRoutePlace,
}: Props) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [state, setState] = useState<ChatState>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the transcript scrolled to the bottom as new turns arrive.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [exchanges, loading]);

  function historyForApi(): ChatTurn[] {
    const out: ChatTurn[] = [];
    for (const ex of exchanges) {
      out.push({ role: "user", content: ex.user });
      if (ex.assistant) out.push({ role: "assistant", content: ex.assistant });
    }
    return out;
  }

  function closeOnMobile(): void {
    if (typeof window === "undefined") return;
    if (!window.matchMedia("(min-width: 640px)").matches) onClose();
  }

  async function submit(text: string): Promise<void> {
    const msg = text.trim();
    if (!msg || loading) return;
    setInput("");
    setError(null);
    setExchanges((prev) => [...prev, { user: msg }]);
    setLoading(true);
    try {
      const res = await fetch("/api/chat-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg,
          history: historyForApi(),
          state,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as ChatResponse;
      setExchanges((prev) => {
        if (prev.length === 0) return prev;
        const head = prev.slice(0, -1);
        const last = prev[prev.length - 1];
        return [
          ...head,
          {
            ...last,
            assistant: json.reply,
            results: json.results,
            action: json.action,
          },
        ];
      });
      setState(json.state ?? {});
      if (json.action && json.action.type !== "none") {
        if (json.action.type === "select_place") {
          onSelectPlace(json.action.placeId);
        } else if (json.action.type === "route_to_place") {
          onRoutePlace(json.action.placeId);
        }
        closeOnMobile();
      }
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setError(m);
    } finally {
      setLoading(false);
    }
  }

  function onResultTap(placeId: string): void {
    onSelectPlace(placeId);
    setState((prev) => ({ ...prev, selectedPlaceId: placeId }));
    closeOnMobile();
  }

  if (!open) return null;

  return (
    <section
      role="dialog"
      aria-label="Ask for food"
      className={
        "fixed z-50 flex flex-col bg-white shadow-2xl " +
        "inset-x-4 bottom-4 max-h-[72dvh] rounded-2xl " +
        "sm:inset-x-auto sm:left-4 sm:top-4 sm:bottom-4 sm:w-[360px] sm:max-h-[calc(100dvh-32px)]"
      }
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <header className="flex items-center justify-between px-4 pb-2 pt-4">
        <h3 className="text-sm font-semibold text-zinc-900">Ask for food</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close chat"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
        >
          <span aria-hidden className="text-lg leading-none">×</span>
        </button>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pb-2">
        {exchanges.length === 0 && (
          <div className="flex flex-col gap-2 pb-3 pt-1">
            <p className="text-xs text-zinc-500">Try one of these:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => submit(s)}
                disabled={loading}
                className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-left text-sm text-zinc-700 hover:border-emerald-500 hover:bg-emerald-50 disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {exchanges.map((ex, i) => (
          <div key={i} className="flex flex-col gap-2 py-2">
            <div className="self-end max-w-[85%] rounded-2xl bg-emerald-600 px-3 py-2 text-sm text-white">
              {ex.user}
            </div>
            {ex.assistant && (
              <div className="self-start max-w-[90%] rounded-2xl bg-zinc-100 px-3 py-2 text-sm text-zinc-900">
                {ex.assistant}
              </div>
            )}
            {ex.results && ex.results.length > 0 && (
              <ul className="flex flex-col gap-2">
                {ex.results.map((r) => (
                  <li key={r.placeId}>
                    <button
                      type="button"
                      onClick={() => onResultTap(r.placeId)}
                      className="flex w-full gap-3 rounded-xl border border-zinc-100 bg-white p-2 text-left hover:border-emerald-500 hover:bg-emerald-50/30"
                    >
                      {r.imageUrl ? (
                        <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-zinc-100">
                          <Image
                            src={r.imageUrl}
                            alt=""
                            fill
                            sizes="64px"
                            unoptimized
                            style={{ objectFit: "cover" }}
                          />
                        </div>
                      ) : (
                        <div className="h-16 w-16 shrink-0 rounded-lg bg-zinc-100" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-zinc-900">
                          {r.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-x-1.5 gap-y-0.5 text-[10px] text-zinc-500">
                          {r.neighborhood && <span>{r.neighborhood}</span>}
                          {r.distanceLabel && <span>· {r.distanceLabel}</span>}
                          {r.category && (
                            <span>
                              · {r.category.split("::").slice(-1)[0]}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 line-clamp-2 text-[11px] text-zinc-600">
                          {r.reason}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {loading && (
          <div className="self-start rounded-2xl bg-zinc-100 px-3 py-2 text-sm text-zinc-500">
            Thinking…
          </div>
        )}
        {error && <p className="pt-2 text-xs text-rose-600">{error}</p>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(input);
        }}
        className="flex gap-2 border-t border-zinc-100 p-3"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask for food…"
          className="flex-1 rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm outline-none focus:border-emerald-500"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="rounded-full bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:bg-zinc-300"
        >
          {loading ? "…" : "Ask"}
        </button>
      </form>
    </section>
  );
}
