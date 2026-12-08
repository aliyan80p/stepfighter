import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { z } from "zod";
import { internalError } from "./errors";
import { assertAnyQbankAccess } from "./entitlements.functions";

/**
 * Amboss medical library. The contents list and a short text index live in the
 * database; each cleaned article lives as an HTML file in the private
 * "amboss-library" storage bucket (articles are far too large for the database).
 * Access is enforced by row-level security and a storage policy (active plan or admin).
 */
export type AmbossNode = { id: number; name: string; docId: number | null; parentId: number | null; leaf: number | null };

const TTL = 30 * 60 * 1000;
let tocCache: { rows: AmbossNode[]; expiresAt: number } | null = null;

export const getAmbossToc = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAnyQbankAccess(context.supabase, context.userId);
    const now = Date.now();
    if (tocCache && tocCache.expiresAt > now) return tocCache.rows;
    const page = 1000;
    const { count, error: cErr } = await context.supabase
      .from("amboss_library_toc" as any)
      .select("id", { count: "exact", head: true });
    if (cErr) throw internalError(cErr);
    const offsets: number[] = [];
    for (let f = 0; f < (count ?? 0); f += page) offsets.push(f);
    const chunks = await Promise.all(
      offsets.map(async (from) => {
        const { data, error } = await context.supabase
          .from("amboss_library_toc" as any)
          .select("id,name,doc_id,parent_id,leaf")
          .order("id")
          .range(from, from + page - 1);
        if (error) throw internalError(error);
        return (data ?? []) as any[];
      }),
    );
    const rows: AmbossNode[] = chunks.flat().map((r) => ({
      id: r.id,
      name: r.name,
      docId: r.doc_id ?? null,
      parentId: r.parent_id ?? null,
      leaf: r.leaf ?? null,
    }));
    if (rows.length) tocCache = { rows, expiresAt: now + TTL };
    return rows;
  });

type DocOut = { id: number; lc: string; title: string; html: string };
const docCache = new Map<string, { row: DocOut; expiresAt: number }>();

/** One article, by numeric id or by its Amboss link code (used by in-article links). */
export const getAmbossDoc = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ id: z.number().int().optional(), lc: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional() })
      .refine((v) => v.id !== undefined || v.lc !== undefined)
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertAnyQbankAccess(context.supabase, context.userId);
    const key = data.id !== undefined ? `i${data.id}` : `l${data.lc}`;
    const now = Date.now();
    const hit = docCache.get(key);
    if (hit && hit.expiresAt > now) return hit.row;
    let q = context.supabase.from("amboss_library_docs" as any).select("id,lc,title");
    q = data.id !== undefined ? q.eq("id", data.id) : q.eq("lc", data.lc!);
    const { data: metaRows, error } = await q.order("id").limit(1);
    const meta = (metaRows ?? [])[0];
    if (error) throw internalError(error);
    if (!meta) return null;
    const m = meta as unknown as { id: number; lc: string; title: string };
    const { data: file, error: fErr } = await context.supabase.storage
      .from("amboss-library")
      .download(`articles/${m.lc}.html`);
    if (fErr || !file) throw internalError(fErr ?? new Error("Article file missing"));
    const row: DocOut = { id: m.id, lc: m.lc, title: m.title, html: await file.text() };
    if (docCache.size >= 60) {
      const k = docCache.keys().next().value;
      if (k !== undefined) docCache.delete(k);
    }
    docCache.set(key, { row, expiresAt: now + TTL });
    docCache.set(data.id !== undefined ? `l${m.lc}` : `i${m.id}`, { row, expiresAt: now + TTL });
    return row;
  });

/** Title matches first, then matches inside the article's opening text. */
export const searchAmboss = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ q: z.string().trim().min(2).max(100) }).parse(d))
  .handler(async ({ data, context }) => {
    const pat = `%${data.q.replace(/[%_\\,()]/g, " ")}%`;
    const [t, p] = await Promise.all([
      context.supabase.from("amboss_library_docs" as any).select("id,title").ilike("title", pat).order("title").limit(30),
      context.supabase.from("amboss_library_docs" as any).select("id,title").ilike("plain", pat).limit(30),
    ]);
    if (t.error) throw internalError(t.error);
    if (p.error) throw internalError(p.error);
    const seen = new Set<number>();
    const out: { id: number; title: string; inTitle: boolean }[] = [];
    for (const r of (t.data ?? []) as any[]) if (!seen.has(r.id)) { seen.add(r.id); out.push({ id: r.id, title: r.title, inTitle: true }); }
    for (const r of (p.data ?? []) as any[]) if (!seen.has(r.id)) { seen.add(r.id); out.push({ id: r.id, title: r.title, inTitle: false }); }
    return out.slice(0, 40);
  });
