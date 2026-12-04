import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { BookOpen, ChevronDown, ChevronRight, Search, X, ArrowLeft } from "lucide-react";
import { getAmbossToc, getAmbossDoc, searchAmboss, type AmbossNode } from "@/lib/amboss-library.functions";
import { useLibraryMediaToken } from "@/lib/use-media-token";
import { withMediaToken } from "@/lib/media";
import { Input } from "@/components/ui/input";
import { Loader } from "@/components/loader";
import { LibrarySourceSwitch } from "@/components/library-source-switch";
import { cn } from "@/lib/utils";

type Tree = AmbossNode & { children: Tree[] };
type Target = { id?: number; lc?: string; anchor?: string };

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

function imageUrl(name: string, token: string) {
  return withMediaToken(`/api/media/step1/${encodeURIComponent(name)}?v=amboss1`, token);
}

export function AmbossLibraryBrowser() {
  const tocFn = useServerFn(getAmbossToc);
  const docFn = useServerFn(getAmbossDoc);
  const searchFn = useServerFn(searchAmboss);
  const token = useLibraryMediaToken();
  const [target, setTarget] = useState<Target | null>(null);
  const [history, setHistory] = useState<Target[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState<{ src: string; caption: string; desc: string } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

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

  const openDoc = useCallback((t: Target) => {
    setTarget((cur) => {
      if (cur) setHistory((h) => [...h.slice(-30), cur]);
      return t;
    });
    setTip(null);
  }, []);

  // Inject images and scroll to anchor after the article renders.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !doc.data) return;
    if (token) {
      el.querySelectorAll<HTMLElement>("figure[data-img]").forEach((fig) => {
        if (fig.querySelector("img")) return;
        const name = fig.dataset.img || "";
        if (!name) return;
        const img = document.createElement("img");
        img.loading = "lazy";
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
    else el.parentElement?.scrollTo({ top: 0 });
  }, [doc.data, token, target?.anchor]);

  const onBodyClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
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
            <p className="mt-1 text-sm">Pick a topic on the left or search for an article. Underlined words show short definitions; blue links open related articles.</p>
          </div>
        ) : doc.isLoading ? (
          <Loader />
        ) : !doc.data ? (
          <p className="p-10 text-center text-muted-foreground">This article isn't available.</p>
        ) : (
          <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8">
            {history.length > 0 && (
              <button type="button" onClick={() => { const h = [...history]; const prev = h.pop()!; setHistory(h); setTarget(prev); }}
                className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                <ArrowLeft className="h-4 w-4" /> Back
              </button>
            )}
            <div ref={bodyRef} onClick={onBodyClick} className="amboss-article" dangerouslySetInnerHTML={{ __html: doc.data.html }} />
          </div>
        )}
      </main>

      {tip && (
        <div className="fixed z-50 max-w-xs rounded-md border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg" style={{ left: Math.max(8, tip.x), top: tip.y }}>
          <button type="button" aria-label="Close" onClick={() => setTip(null)} className="float-right ml-2 opacity-60 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
          {tip.text}
        </div>
      )}
      {zoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom(null)} role="dialog" aria-label="Image">
          <div className="max-h-full max-w-5xl overflow-auto rounded-lg bg-card p-3" onClick={(e) => e.stopPropagation()}>
            <img src={zoom.src} alt={zoom.caption} className="mx-auto max-h-[70vh] object-contain" />
            <p className="mt-2 font-semibold">{zoom.caption}</p>
            {zoom.desc && <p className="mt-1 text-sm text-muted-foreground">{zoom.desc}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
