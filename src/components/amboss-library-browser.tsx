import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  BookOpen, ChevronDown, ChevronRight, Search, X, ArrowLeft,
  Highlighter, Trash2, ZoomIn, ZoomOut, RotateCcw, Copy, Check,
} from "lucide-react";
import { copyImageToClipboard } from "@/lib/ai-study-export";
import { getAmbossToc, getAmbossDoc, searchAmboss, type AmbossNode } from "@/lib/amboss-library.functions";
import { useLibraryMediaToken } from "@/lib/use-media-token";
import { withMediaToken } from "@/lib/media";
import { Input } from "@/components/ui/input";
import { Loader } from "@/components/loader";
import { LibrarySourceSwitch } from "@/components/library-source-switch";
import { cn } from "@/lib/utils";

type Tree = AmbossNode & { children: Tree[] };
type Target = { id?: number; lc?: string; anchor?: string };
type TextHighlight = { id: string; start: number; end: number; color: string; text: string };

const HIGHLIGHT_COLORS = [
  { id: "yellow", label: "Yellow", bg: "#fef08a", swatch: "#facc15" },
  { id: "green",  label: "Green",  bg: "#bbf7d0", swatch: "#4ade80" },
  { id: "blue",   label: "Blue",   bg: "#bfdbfe", swatch: "#60a5fa" },
  { id: "pink",   label: "Pink",   bg: "#fbcfe8", swatch: "#f472b6" },
] as const;

const LAST_DOC_KEY = "sf:amboss:lastDoc:v1";
const hlStorageKey = (lc: string) => `sf:amboss:hl:v1:${lc}`;

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function getTextOffset(root: HTMLElement, targetNode: Node, targetOffset: number): number | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let total = 0;
  let current = walker.nextNode();
  while (current) {
    if (current === targetNode) return total + targetOffset;
    total += current.textContent?.length ?? 0;
    current = walker.nextNode();
  }
  return null;
}

function unwrapHighlights(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("mark[data-sf-hl]").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  });
  root.normalize();
}

function applyHighlightsToDom(root: HTMLElement, highlights: TextHighlight[]) {
  unwrapHighlights(root);
  if (!highlights.length) return;
  const sorted = [...highlights]
    .filter((h) => h.end > h.start)
    .sort((a, b) => a.start - b.start);

  for (let i = sorted.length - 1; i >= 0; i--) {
    const h = sorted[i];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = 0;
    const segments: Array<{ node: Text; start: number; end: number }> = [];
    let node = walker.nextNode() as Text | null;
    while (node) {
      const len = node.textContent?.length ?? 0;
      const nodeStart = offset;
      const nodeEnd = offset + len;
      if (nodeEnd > h.start && nodeStart < h.end) {
        segments.push({
          node,
          start: Math.max(0, h.start - nodeStart),
          end: Math.min(len, h.end - nodeStart),
        });
      }
      offset = nodeEnd;
      if (offset >= h.end) break;
      node = walker.nextNode() as Text | null;
    }
    for (let s = segments.length - 1; s >= 0; s--) {
      const seg = segments[s];
      const range = document.createRange();
      range.setStart(seg.node, seg.start);
      range.setEnd(seg.node, seg.end);
      const mark = document.createElement("mark");
      mark.dataset.sfHl = h.id;
      mark.title = "Click to remove highlight";
      mark.style.backgroundColor = h.color;
      mark.style.color = "#111827";
      mark.style.borderRadius = "2px";
      mark.style.padding = "0 1px";
      mark.style.cursor = "pointer";
      try {
        range.surroundContents(mark);
      } catch {
        // Skip malformed boundary if any
      }
    }
  }
}

function buildTree(rows: AmbossNode[]): Tree[] {
  const map = new Map<number, Tree>();
  rows.forEach((r) => map.set(r.id, { ...r, children: [] }));
  const roots: Tree[] = [];
  map.forEach((n) => {
    const p = n.parentId ? map.get(n.parentId) : undefined;
    if (p) p.children.push(n);
    else roots.push(n);
  });
  return roots;
}

function readInitialTarget(): Target | null {
  if (typeof window === "undefined") return null;
  try {
    const sp = new URLSearchParams(window.location.search);
    const docParam = sp.get("doc");
    if (docParam && /^\d+$/.test(docParam)) return { id: Number(docParam) };
    const lcParam = sp.get("lc");
    if (lcParam && /^[A-Za-z0-9_-]{1,32}$/.test(lcParam)) return { lc: lcParam };
    const saved = readJson<Target | null>(LAST_DOC_KEY, null);
    if (saved && (saved.id !== undefined || saved.lc)) return saved;
  } catch {}
  return null;
}

/** Point directly to root qbank-media-plain where all 7,800+ big_* AMBOSS images live. */
function imageUrl(name: string, token: string) {
  return withMediaToken(`/api/media/${encodeURIComponent(name)}?v=amboss1`, token);
}

export function AmbossLibraryBrowser() {
  const tocFn = useServerFn(getAmbossToc);
  const docFn = useServerFn(getAmbossDoc);
  const searchFn = useServerFn(searchAmboss);
  const token = useLibraryMediaToken();
  const [target, setTarget] = useState<Target | null>(() => readInitialTarget());
  const [history, setHistory] = useState<Target[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState<{ src: string; caption: string; desc: string } | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [copiedImg, setCopiedImg] = useState(false);

  // Highlighter state
  const [highlights, setHighlights] = useState<TextHighlight[]>([]);
  const [activeColor, setActiveColor] = useState<string>(HIGHLIGHT_COLORS[0].bg);
  const [quickHighlight, setQuickHighlight] = useState(false);
  const [selPopup, setSelPopup] = useState<{ start: number; end: number; text: string; x: number; y: number } | null>(null);

  const bodyRef = useRef<HTMLDivElement>(null);
  const seededKeyRef = useRef<string>("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const toc = useQuery({ queryKey: ["amboss-toc"], queryFn: () => tocFn(), staleTime: Infinity });
  const tree = useMemo(() => buildTree(toc.data ?? []), [toc.data]);
  const results = useQuery({
    queryKey: ["amboss-search", debounced],
    queryFn: () => searchFn({ data: { q: debounced } }),
    enabled: debounced.length >= 2,
  });
  const docKey = target?.id !== undefined ? { id: target.id } : target?.lc ? { lc: target.lc } : null;
  const doc = useQuery({
    queryKey: ["amboss-doc", docKey],
    queryFn: () => docFn({ data: docKey! }),
    enabled: !!docKey,
    staleTime: 30 * 60 * 1000,
  });

  // Persist active article in URL (?doc=...) and localStorage so page refresh keeps your place.
  useEffect(() => {
    if (!doc.data || typeof window === "undefined") return;
    writeJson(LAST_DOC_KEY, { id: doc.data.id });
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("doc", String(doc.data.id));
      url.searchParams.delete("lc");
      window.history.replaceState({}, "", url.toString());
    } catch {}
  }, [doc.data]);

  // Auto-expand sidebar folders leading to the active article on load.
  useEffect(() => {
    const activeId = doc.data?.id;
    if (!activeId || !toc.data?.length) return;
    const byId = new Map<number, AmbossNode>();
    let match: AmbossNode | undefined;
    for (const r of toc.data) {
      byId.set(r.id, r);
      if (r.docId === activeId && !match) match = r;
    }
    if (!match) return;
    const ancestors: number[] = [];
    let cur = match.parentId ? byId.get(match.parentId) : undefined;
    let guard = 0;
    while (cur && guard++ < 20) {
      ancestors.push(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    if (ancestors.length) {
      setOpen((prev) => {
        const next = new Set(prev);
        for (const a of ancestors) next.add(a);
        return next;
      });
    }
  }, [doc.data?.id, toc.data]);

  // Load saved highlights whenever the active article changes.
  useEffect(() => {
    if (!doc.data?.lc) {
      setHighlights([]);
      return;
    }
    setHighlights(readJson<TextHighlight[]>(hlStorageKey(doc.data.lc), []));
    setSelPopup(null);
  }, [doc.data?.lc]);

  // Close zoom lightbox on Escape.
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  const openDoc = useCallback((t: Target) => {
    setTarget((cur) => {
      if (cur) setHistory((h) => [...h.slice(-30), cur]);
      return t;
    });
    setTip(null);
    setSelPopup(null);
  }, []);

  // Imperatively seed article HTML, inject figures, apply saved highlights, and scroll to anchor.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !doc.data) return;
    const seedKey = `${doc.data.lc}:${doc.data.html.length}`;
    if (seededKeyRef.current !== seedKey) {
      seededKeyRef.current = seedKey;
      el.innerHTML = doc.data.html;
      applyHighlightsToDom(el, readJson<TextHighlight[]>(hlStorageKey(doc.data.lc), []));
    }
    if (token) {
      el.querySelectorAll<HTMLElement>("figure[data-img]").forEach((fig, idx) => {
        if (fig.querySelector("img")) return;
        const name = fig.dataset.img || "";
        if (!name) return;
        const img = document.createElement("img");
        img.loading = idx < 2 ? "eager" : "lazy";
        if (idx < 2) (img as any).fetchPriority = "high";
        img.decoding = "async";
        img.alt = fig.querySelector("figcaption")?.textContent || "Figure";
        img.src = imageUrl(name, token);
        img.onerror = () => { fig.dataset.missing = "1"; img.remove(); };
        fig.prepend(img);
      });
    }
    const anchor = target?.anchor;
    const node = anchor ? el.querySelector(`[id="${CSS.escape(anchor)}"]`) : null;
    if (node) node.scrollIntoView({ block: "start" });
    else if (seededKeyRef.current === seedKey) el.parentElement?.scrollTo({ top: 0 });
  }, [doc.data, token, target?.anchor]);

  // Re-apply highlights to DOM whenever highlights state changes for the active article.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !doc.data || !seededKeyRef.current.startsWith(`${doc.data.lc}:`)) return;
    applyHighlightsToDom(el, highlights);
  }, [highlights, doc.data]);

  const addHighlight = useCallback(
    (start: number, end: number, text: string, color: string) => {
      if (!doc.data?.lc || end <= start) return;
      const nextItem: TextHighlight = {
        id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        start,
        end,
        color,
        text,
      };
      setHighlights((prev) => {
        const next = [...prev, nextItem];
        writeJson(hlStorageKey(doc.data!.lc), next);
        return next;
      });
      setSelPopup(null);
      window.getSelection()?.removeAllRanges();
    },
    [doc.data],
  );

  const clearHighlights = () => {
    if (!doc.data?.lc || highlights.length === 0) return;
    setHighlights([]);
    writeJson(hlStorageKey(doc.data.lc), []);
  };

  const onBodyMouseUp = () => {
    const el = bodyRef.current;
    if (!el || !doc.data) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelPopup(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) {
      setSelPopup(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelPopup(null);
      return;
    }
    const start = getTextOffset(el, range.startContainer, range.startOffset);
    const end = getTextOffset(el, range.endContainer, range.endOffset);
    if (start == null || end == null || end <= start) {
      setSelPopup(null);
      return;
    }
    if (quickHighlight) {
      addHighlight(start, end, text, activeColor);
      return;
    }
    const rect = range.getBoundingClientRect();
    setSelPopup({
      start,
      end,
      text,
      x: Math.max(12, Math.min(rect.left + rect.width / 2 - 80, window.innerWidth - 180)),
      y: Math.max(12, rect.top - 44),
    });
  };

  const onBodyClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const mark = t.closest<HTMLElement>("mark[data-sf-hl]");
    if (mark && bodyRef.current?.contains(mark) && doc.data?.lc) {
      const hlId = mark.dataset.sfHl;
      if (hlId) {
        setHighlights((prev) => {
          const next = prev.filter((h) => h.id !== hlId);
          writeJson(hlStorageKey(doc.data!.lc), next);
          return next;
        });
      }
      return;
    }
    const link = t.closest<HTMLElement>("a[data-lc]");
    if (link) {
      e.preventDefault();
      const lc = link.dataset.lc!;
      const anchor = link.dataset.anchor;
      if (doc.data && lc === doc.data.lc) {
        const node = anchor && bodyRef.current?.querySelector(`[id="${CSS.escape(anchor)}"]`);
        if (node) node.scrollIntoView({ behavior: "smooth", block: "start" });
      } else openDoc({ lc, anchor });
      return;
    }
    const tipEl = t.closest<HTMLElement>(".tip");
    if (tipEl?.dataset.tip) {
      const r = tipEl.getBoundingClientRect();
      setTip({ text: tipEl.dataset.tip, x: Math.min(r.left, window.innerWidth - 340), y: r.bottom + 6 });
      return;
    }
    const vid = t.closest<HTMLElement>("figure[data-yt]");
    if (vid && !vid.querySelector("iframe")) {
      const key = vid.dataset.yt || "";
      if (/^[A-Za-z0-9_-]{6,20}$/.test(key)) {
        const f = document.createElement("iframe");
        f.src = `https://www.youtube-nocookie.com/embed/${key}?autoplay=1&rel=0`;
        f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        f.allowFullscreen = true;
        f.title = vid.textContent || "Video";
        vid.prepend(f);
      }
      return;
    }
    const fig = t.closest<HTMLElement>("figure[data-img]");
    const img = fig?.querySelector("img");
    if (fig && img) {
      const cap = fig.querySelector("figcaption");
      setZoomScale(1);
      setZoom({ src: img.src, caption: cap?.textContent || "", desc: cap?.getAttribute("title") || "" });
      return;
    }
    setTip(null);
  };

  const toggle = (id: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const renderNode = (n: Tree, depth: number) => {
    const isOpen = open.has(n.id);
    const active = n.docId !== null && doc.data?.id === n.docId;
    return (
      <li key={n.id}>
        <button
          type="button"
          onClick={() => (n.children.length ? toggle(n.id) : n.docId && openDoc({ id: n.docId }))}
          className={cn(
            "flex w-full items-start gap-1.5 rounded px-2 py-1 text-left text-sm hover:bg-muted",
            active && "bg-primary/10 font-semibold text-primary",
          )}
          style={{ paddingLeft: 8 + depth * 12 }}
        >
          {n.children.length ? (
            isOpen ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 opacity-60" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 opacity-60" />
          ) : (
            <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-muted-foreground/50" />
          )}
          <span className="min-w-0">{n.name}</span>
        </button>
        {isOpen && n.children.length > 0 && <ul>{n.children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="flex min-h-[calc(100vh-56px)] flex-col lg:h-[calc(100vh-56px)] lg:flex-row">
      <aside className="flex max-h-[45vh] w-full shrink-0 flex-col border-b border-border bg-card lg:h-full lg:max-h-none lg:w-80 lg:border-b-0 lg:border-r">
        <div className="space-y-2.5 border-b border-border p-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
            <BookOpen className="h-4 w-4 text-primary" /> Amboss Library
          </div>
          <LibrarySourceSwitch active="amboss" />
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search 7,500+ articles" className="pl-8" aria-label="Search Amboss library" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {debounced.length >= 2 ? (
            results.isLoading ? <Loader /> : (results.data ?? []).length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">No articles found.</p>
            ) : (
              <ul>
                {results.data!.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => openDoc({ id: r.id })} className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
                      {r.title}
                      {!r.inTitle && <span className="ml-1 text-xs text-muted-foreground">· mentioned</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : toc.isLoading ? <Loader /> : toc.isError ? (
            <p className="p-3 text-sm text-destructive">Could not load the library. You need an active plan to read it.</p>
          ) : (
            <ul>{tree.map((n) => renderNode(n, 0))}</ul>
          )}
        </div>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto bg-background">
        {!target ? (
          <div className="mx-auto max-w-xl p-10 text-center text-muted-foreground">
            <BookOpen className="mx-auto mb-3 h-10 w-10 text-primary/60" />
            <h1 className="text-lg font-semibold text-foreground">Amboss Medical Library</h1>
            <p className="mt-1 text-sm">Pick a topic on the left or search for an article. Underlined words show short definitions; blue links open related articles; select any text to highlight.</p>
          </div>
        ) : doc.isLoading ? (
          <Loader />
        ) : !doc.data ? (
          <p className="p-10 text-center text-muted-foreground">This article isn't available.</p>
        ) : (
          <div className="mx-auto max-w-3xl px-4 py-5 sm:px-8">
            {/* Compact Sticky Highlighter & Navigation Bar */}
            <div className="sticky top-0 z-20 -mx-4 mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/95 px-4 py-2 backdrop-blur sm:-mx-8 sm:px-8">
              <div className="flex items-center gap-2">
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const h = [...history];
                      const prev = h.pop()!;
                      setHistory(h);
                      setTarget(prev);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setQuickHighlight((v) => !v)}
                  title={quickHighlight ? "Quick highlight ON: drag text to highlight immediately" : "Enable quick highlight mode"}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                    quickHighlight
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <Highlighter className="h-3.5 w-3.5" />
                  <span>{quickHighlight ? "Highlighting" : "Highlight"}</span>
                </button>
                <div className="flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-1">
                  {HIGHLIGHT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={c.label}
                      onClick={() => {
                        setActiveColor(c.bg);
                        setQuickHighlight(true);
                      }}
                      className={cn(
                        "h-4 w-4 rounded-full transition-transform",
                        activeColor === c.bg ? "ring-2 ring-primary ring-offset-1 scale-110" : "opacity-75 hover:opacity-100",
                      )}
                      style={{ backgroundColor: c.swatch }}
                    />
                  ))}
                </div>
                {highlights.length > 0 && (
                  <button
                    type="button"
                    onClick={clearHighlights}
                    title="Clear all highlights in this article"
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:border-destructive/40 hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span className="tabular-nums">{highlights.length}</span>
                  </button>
                )}
              </div>
            </div>

            <div
              ref={bodyRef}
              onClick={onBodyClick}
              onMouseUp={onBodyMouseUp}
              className="amboss-article"
            />
          </div>
        )}
      </main>

      {/* Floating Highlight Color Picker on Text Selection */}
      {selPopup && (
        <div
          className="fixed z-50 flex items-center gap-1.5 rounded-full border border-border bg-popover px-2.5 py-1.5 shadow-lg"
          style={{ left: selPopup.x, top: selPopup.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <Highlighter className="h-3.5 w-3.5 text-muted-foreground" />
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              title={`Highlight ${c.label}`}
              onClick={() => {
                setActiveColor(c.bg);
                addHighlight(selPopup.start, selPopup.end, selPopup.text, c.bg);
              }}
              className="h-5 w-5 rounded-full border border-black/15 transition-transform hover:scale-110"
              style={{ backgroundColor: c.swatch }}
            />
          ))}
          <button
            type="button"
            aria-label="Close"
            onClick={() => setSelPopup(null)}
            className="ml-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {tip && (
        <div className="fixed z-50 max-w-xs rounded-md border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg" style={{ left: Math.max(8, tip.x), top: tip.y }}>
          <button type="button" aria-label="Close" onClick={() => setTip(null)} className="float-right ml-2 opacity-60 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
          {tip.text}
        </div>
      )}

      {zoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom(null)} role="dialog" aria-label="Image">
          <div className="flex max-h-[92vh] max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
              <span className="truncate text-sm font-semibold">{zoom.caption || "Figure"}</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
                  className="rounded-md border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="min-w-[3rem] text-center text-xs font-medium tabular-nums text-muted-foreground">
                  {Math.round(zoomScale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}
                  className="rounded-md border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                {zoomScale !== 1 && (
                  <button
                    type="button"
                    onClick={() => setZoomScale(1)}
                    className="rounded-md border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label="Reset zoom"
                  >
                    <RotateCcw className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyImageToClipboard(zoom.src);
                    if (ok) {
                      setCopiedImg(true);
                      setTimeout(() => setCopiedImg(false), 2000);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="Copy image to clipboard"
                >
                  {copiedImg ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedImg ? "Copied" : "Copy"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(null)}
                  className="ml-1 rounded-md border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 text-center">
              <img
                src={zoom.src}
                alt={zoom.caption}
                className="mx-auto max-h-[70vh] object-contain transition-transform duration-150"
                style={{ transform: `scale(${zoomScale})`, transformOrigin: "top center" }}
              />
              {zoom.desc && <p className="mt-3 text-left text-sm text-muted-foreground">{zoom.desc}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
