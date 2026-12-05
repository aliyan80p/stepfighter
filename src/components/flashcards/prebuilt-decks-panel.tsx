import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, BookOpen, GraduationCap, Eye, RotateCw, Search, Layers, CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";
import {
  listPrebuiltDecks,
  listPrebuiltDeckCards,
  getPrebuiltStudyQueue,
  reviewPrebuiltCard,
  type PrebuiltDeckSummary,
  type PrebuiltCardItem,
} from "@/lib/prebuilt-flashcards.functions";
import { useActiveQbankId, QBANKS } from "@/lib/active-qbank";
import { useMediaToken } from "@/lib/use-media-token";
import { rewriteMedia } from "@/lib/media";

function attachMediaToken(
  html: string,
  qbankId: number,
  mediaToken: string | undefined,
  opts?: { lazy?: boolean },
): string {
  if (!html) return "";
  // Avoid firing unauthenticated 401 requests before mediaToken is ready
  if (!mediaToken) {
    return html.replace(/<img\b[^>]*>/gi, '<span class="inline-block h-24 w-32 rounded bg-muted/50 animate-pulse" />');
  }
  let out = rewriteMedia(html, { qbankId, mediaToken });
  const tok = encodeURIComponent(mediaToken);
  out = out.replace(
    /(<img\b[^>]*?\bsrc=["'])(\/api\/media\/[^"'?]+)(["'])/gi,
    `$1$2?t=${tok}$3`,
  );
  if (opts?.lazy) {
    out = out.replace(/<img\b/gi, '<img loading="lazy" decoding="async"');
  } else {
    out = out.replace(/<img\b/gi, '<img decoding="async" fetchpriority="high"');
  }
  return out;
}

export function PrebuiltDecksPanel({
  searchQuery,
  view = "grid",
  hideEmptyWhenAll = false,
}: {
  searchQuery: string;
  view?: "grid" | "table";
  hideEmptyWhenAll?: boolean;
}) {
  const qc = useQueryClient();
  const qbankId = useActiveQbankId();
  const mediaToken = useMediaToken(qbankId);
  const activeBank = QBANKS.find((q) => q.id === qbankId);

  const listDecksFn = useServerFn(listPrebuiltDecks);
  const listCardsFn = useServerFn(listPrebuiltDeckCards);
  const getQueueFn = useServerFn(getPrebuiltStudyQueue);
  const reviewFn = useServerFn(reviewPrebuiltCard);

  const [browseDeck, setBrowseDeck] = useState<PrebuiltDeckSummary | null>(null);
  const [browseSearch, setBrowseSearch] = useState("");
  const [browseOffset, setBrowseOffset] = useState(0);
  const [revealedIds, setRevealedIds] = useState<Set<number>>(new Set());

  const [studyDeck, setStudyDeck] = useState<PrebuiltDeckSummary | null>(null);
  const [studyIndex, setStudyIndex] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const decksQ = useQuery({
    queryKey: ["prebuilt-decks", qbankId],
    queryFn: () => listDecksFn({ data: { qbankId } }),
  });

  const browseQ = useQuery({
    queryKey: ["prebuilt-deck-cards", browseDeck?.id, browseSearch, browseOffset],
    queryFn: () =>
      listCardsFn({
        data: { deckId: browseDeck!.id, search: browseSearch || undefined, offset: browseOffset, limit: 30 },
      }),
    enabled: browseDeck !== null,
  });

  const studyQ = useQuery({
    queryKey: ["prebuilt-study-queue", studyDeck?.id],
    queryFn: () => getQueueFn({ data: { deckId: studyDeck!.id, newLimit: 30, reviewLimit: 100 } }),
    enabled: studyDeck !== null,
  });

  // Preload images for the current card's back + next 3 cards so flipping/advancing is instant (0ms)
  useEffect(() => {
    if (typeof window === "undefined" || !studyDeck || !mediaToken) return;
    const queue = studyQ.data?.queue ?? [];
    const upcoming = queue.slice(studyIndex, studyIndex + 4);
    if (!upcoming.length) return;
    const srcs = new Set<string>();
    for (const card of upcoming) {
      const html = attachMediaToken(`${card.front_html} ${card.back_html}`, card.qbank_id, mediaToken);
      for (const m of html.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["']/gi)) {
        if (m[1]) srcs.add(m[1]);
        if (srcs.size >= 12) break;
      }
      if (srcs.size >= 12) break;
    }
    for (const src of srcs) {
      const img = new Image();
      img.decoding = "async";
      img.src = src;
    }
  }, [studyDeck, studyQ.data, studyIndex, mediaToken]);

  const decks = decksQ.data?.decks ?? [];
  const filteredDecks = useMemo(() => {
    const s = searchQuery.trim().toLowerCase();
    if (!s) return decks;
    return decks.filter(
      (d) =>
        d.name.toLowerCase().includes(s) ||
        (d.category ?? "").toLowerCase().includes(s),
    );
  }, [decks, searchQuery]);

  // --- Study Session View ---
  if (studyDeck) {
    const queue = studyQ.data?.queue ?? [];
    const current: PrebuiltCardItem | undefined = queue[studyIndex];

    const handleRate = async (rating: "again" | "hard" | "good" | "easy") => {
      if (!current || submitting) return;
      setSubmitting(true);
      try {
        await reviewFn({ data: { cardId: current.id, deckId: studyDeck.id, rating } });
        setShowAnswer(false);
        setStudyIndex((i) => i + 1);
        qc.invalidateQueries({ queryKey: ["prebuilt-decks", qbankId] });
      } catch (e: any) {
        toast.error(e?.message ?? "Failed to save review");
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-card border border-border px-4 py-3">
          <button
            type="button"
            onClick={() => { setStudyDeck(null); setStudyIndex(0); setShowAnswer(false); }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Prebuilt Decks
          </button>
          <div className="text-sm font-semibold truncate">{studyDeck.name}</div>
          <div className="text-xs text-muted-foreground tabular-nums">
            {queue.length > 0 ? `${Math.min(studyIndex + 1, queue.length)} / ${queue.length}` : "0 due"}
          </div>
        </div>

        {studyQ.isLoading ? (
          <div className="rounded-xl bg-card border border-border p-10 text-center text-sm text-muted-foreground">
            Loading study queue…
          </div>
        ) : !current ? (
          <div className="rounded-xl bg-card border border-border p-10 text-center space-y-3">
            <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
            <div className="text-base font-semibold">Session complete!</div>
            <p className="text-xs text-muted-foreground">
              You've reviewed all due cards in <strong>{studyDeck.name}</strong>.
            </p>
            <button
              type="button"
              onClick={() => { setStudyDeck(null); setStudyIndex(0); setShowAnswer(false); }}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
            >
              Back to Decks
            </button>
          </div>
        ) : (
          <div className="rounded-xl bg-card border border-border shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-border bg-muted/30 flex items-center justify-between text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                {current.subject && <span className="rounded bg-primary/10 text-primary px-2 py-0.5 font-medium">{current.subject}</span>}
                {current.system && <span className="rounded bg-muted px-2 py-0.5">{current.system}</span>}
              </div>
              <span className="uppercase tracking-wider text-[10px] font-semibold">{current.state}</span>
            </div>

            <div className="p-6 space-y-6 min-h-[260px]">
              <div>
                <div className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground mb-2">Front</div>
                <div
                  className="prose prose-sm dark:prose-invert max-w-none [&_img]:max-h-[420px] [&_img]:rounded-lg [&_img]:border [&_img]:my-2"
                  dangerouslySetInnerHTML={{ __html: attachMediaToken(current.front_html, current.qbank_id, mediaToken) }}
                />
              </div>

              {showAnswer && (
                <div className="pt-5 border-t border-border">
                  <div className="text-[10px] uppercase tracking-wider font-semibold text-emerald-600 dark:text-emerald-400 mb-2">Back</div>
                  <div
                    className="prose prose-sm dark:prose-invert max-w-none [&_img]:max-h-[420px] [&_img]:rounded-lg [&_img]:border [&_img]:my-2"
                    dangerouslySetInnerHTML={{ __html: attachMediaToken(current.back_html, current.qbank_id, mediaToken) }}
                  />
                </div>
              )}
            </div>

            <div className="px-5 py-4 border-t border-border bg-muted/20 flex items-center justify-center gap-2">
              {!showAnswer ? (
                <button
                  type="button"
                  onClick={() => setShowAnswer(true)}
                  className="inline-flex items-center gap-2 h-10 px-6 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90"
                >
                  <RotateCw className="h-4 w-4" /> Show Answer
                </button>
              ) : (
                <div className="grid grid-cols-4 gap-2 w-full max-w-lg">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleRate("again")}
                    className="h-10 rounded-lg border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-500/20"
                  >
                    Again
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleRate("hard")}
                    className="h-10 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-semibold hover:bg-amber-500/20"
                  >
                    Hard
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleRate("good")}
                    className="h-10 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-500/20"
                  >
                    Good
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleRate("easy")}
                    className="h-10 rounded-lg border border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-500/20"
                  >
                    Easy
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- Browse Deck Cards View ---
  if (browseDeck) {
    const cards = browseQ.data?.cards ?? [];
    const total = browseQ.data?.total ?? 0;
    const toggleReveal = (id: number) => {
      setRevealedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card border border-border px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => { setBrowseDeck(null); setBrowseSearch(""); setBrowseOffset(0); setRevealedIds(new Set()); }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
            <div>
              <div className="text-sm font-semibold">{browseDeck.name}</div>
              <div className="text-xs text-muted-foreground">{total.toLocaleString()} cards</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-56">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={browseSearch}
                onChange={(e) => { setBrowseSearch(e.target.value); setBrowseOffset(0); }}
                placeholder="Search cards in deck…"
                className="h-8 w-full pl-8 pr-2.5 rounded-lg border border-border bg-background text-xs outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => { setStudyDeck(browseDeck); setBrowseDeck(null); setStudyIndex(0); setShowAnswer(false); }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
            >
              <GraduationCap className="h-3.5 w-3.5" /> Study Deck
            </button>
          </div>
        </div>

        {browseQ.isLoading ? (
          <div className="rounded-xl bg-card border border-border p-8 text-center text-sm text-muted-foreground">Loading cards…</div>
        ) : (
          <div className="space-y-3">
            {cards.map((c) => {
              const open = revealedIds.has(c.id);
              return (
                <div key={c.id} className="rounded-xl bg-card border border-border p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div
                      className="prose prose-sm dark:prose-invert max-w-none flex-1 [&_img]:max-h-64 [&_img]:rounded"
                      dangerouslySetInnerHTML={{ __html: attachMediaToken(c.front_html, c.qbank_id, mediaToken, { lazy: true }) }}
                    />
                    <button
                      type="button"
                      onClick={() => toggleReveal(c.id)}
                      className="shrink-0 inline-flex items-center gap-1 h-7 px-2.5 rounded-md border text-xs font-medium hover:bg-muted/60"
                    >
                      <Eye className="h-3 w-3" /> {open ? "Hide" : "Reveal"}
                    </button>
                  </div>
                  {open && (
                    <div className="pt-3 border-t border-border">
                      <div
                        className="prose prose-sm dark:prose-invert max-w-none [&_img]:max-h-72 [&_img]:rounded"
                        dangerouslySetInnerHTML={{ __html: attachMediaToken(c.back_html, c.qbank_id, mediaToken, { lazy: true }) }}
                      />
                    </div>
                  )}
                </div>
              );
            })}

            {total > 30 && (
              <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
                <span>Showing {browseOffset + 1}–{Math.min(browseOffset + 30, total)} of {total}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={browseOffset === 0}
                    onClick={() => setBrowseOffset((o) => Math.max(0, o - 30))}
                    className="h-8 px-3 rounded-lg border bg-card disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={browseOffset + 30 >= total}
                    onClick={() => setBrowseOffset((o) => o + 30)}
                    className="h-8 px-3 rounded-lg border bg-card disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // --- Decks Grid View ---
  if (decksQ.isLoading) {
    return <div className="rounded-xl bg-card border border-border p-10 text-center text-sm text-muted-foreground">Loading prebuilt decks…</div>;
  }

  if (!decks.length) {
    if (hideEmptyWhenAll) return null;
    return (
      <div className="rounded-xl bg-card border border-border p-10 text-center space-y-2">
        <Layers className="h-8 w-8 text-muted-foreground mx-auto opacity-60" />
        <div className="text-sm font-semibold">No prebuilt flashcard decks for {activeBank?.name ?? "this course"} yet</div>
        <p className="text-xs text-muted-foreground">
          Admins can import `.db`, `.json`, or `.csv` flashcard decks in <strong>Admin → Flashcards</strong>.
        </p>
      </div>
    );
  }

  if (view === "table") {
    return (
      <div className="rounded-xl bg-card border border-border overflow-hidden">
        <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Prebuilt {activeBank?.name ?? "Course"} Decks ({filteredDecks.length})
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {(decksQ.data?.totalCards ?? 0).toLocaleString()} cards
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs sm:text-sm">
            <thead>
              <tr className="bg-muted/40 border-b border-border text-muted-foreground">
                <th className="text-left font-semibold uppercase tracking-wide text-[11px] py-2.5 px-4">Deck</th>
                <th className="text-center font-semibold uppercase tracking-wide text-[11px] py-2.5 px-3">New</th>
                <th className="text-center font-semibold uppercase tracking-wide text-[11px] py-2.5 px-3">Learning</th>
                <th className="text-center font-semibold uppercase tracking-wide text-[11px] py-2.5 px-3">Due</th>
                <th className="text-center font-semibold uppercase tracking-wide text-[11px] py-2.5 px-3">Mastered</th>
                <th className="text-right font-semibold uppercase tracking-wide text-[11px] py-2.5 px-4">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredDecks.map((d) => (
                <tr key={d.id} className="hover:bg-muted/30 transition-colors">
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => { setStudyDeck(d); setStudyIndex(0); setShowAnswer(false); }}
                      className="flex items-center gap-2.5 text-left group"
                    >
                      <span className="w-7 h-7 rounded-lg bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0">
                        {d.name[0]?.toUpperCase()}
                      </span>
                      <div>
                        <div className="font-medium group-hover:text-primary transition-colors">{d.name}</div>
                        <div className="text-[11px] text-muted-foreground">{d.card_count.toLocaleString()} cards</div>
                      </div>
                    </button>
                  </td>
                  <td className="text-center py-3 px-3 text-blue-600 dark:text-blue-400 font-semibold tabular-nums">{d.new_count}</td>
                  <td className="text-center py-3 px-3 text-amber-600 dark:text-amber-400 font-semibold tabular-nums">{d.learning_count}</td>
                  <td className="text-center py-3 px-3 text-rose-600 dark:text-rose-400 font-semibold tabular-nums">{d.due_count}</td>
                  <td className="text-center py-3 px-3 text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">{d.mastered_count}</td>
                  <td className="text-right py-3 px-4">
                    <button
                      type="button"
                      onClick={() => { setStudyDeck(d); setStudyIndex(0); setShowAnswer(false); }}
                      className="h-7 px-3 rounded-md bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
                    >
                      Study
                    </button>
                  </td>
                </tr>
              ))}
              {!filteredDecks.length && (
                <tr><td colSpan={6} className="py-6 text-center text-xs text-muted-foreground">No matching prebuilt decks.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Prebuilt {activeBank?.name ?? "Course"} Decks ({filteredDecks.length})
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {(decksQ.data?.totalCards ?? 0).toLocaleString()} cards
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredDecks.map((d) => (
          <div key={d.id} className="rounded-xl bg-card border border-border p-4 flex flex-col justify-between gap-4 shadow-xs hover:border-primary/40 transition-colors">
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-semibold leading-snug">{d.name}</div>
                <span className="shrink-0 rounded-full bg-primary/10 text-primary px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                  {d.card_count.toLocaleString()}
                </span>
              </div>
              {d.category && <div className="text-xs text-muted-foreground">{d.category}</div>}
              <div className="flex flex-wrap gap-2 pt-1 text-[11px] text-muted-foreground tabular-nums">
                <span className="text-blue-600 dark:text-blue-400 font-medium">{d.new_count} new</span>
                <span className="text-amber-600 dark:text-amber-400 font-medium">{d.due_count} due</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">{d.mastered_count} mastered</span>
              </div>
            </div>

            <div className="pt-2 border-t border-border">
              <button
                type="button"
                onClick={() => { setBrowseDeck(d); setBrowseOffset(0); setBrowseSearch(""); }}
                className="w-full inline-flex items-center justify-center gap-1.5 h-8 rounded-lg border border-border text-xs font-medium hover:bg-muted/60"
              >
                <BookOpen className="h-3.5 w-3.5" /> Browse Cards
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
