import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { z } from "zod";
import { schedule, type Rating } from "@/lib/srs";
import { internalError } from "./errors";

function mediaPrefixForQbank(qbankId: number): string {
  if (qbankId === 2) return "step1/";
  if (qbankId === 3) return "step3/";
  return "";
}

/** Rewrite relative <img src="foo.jpg"> references to StepFighter's authenticated media proxy. */
export function rewriteFlashcardMediaUrls(html: string, qbankId: number): string {
  if (!html) return "";
  const prefix = mediaPrefixForQbank(qbankId);
  return html.replace(
    /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'])/gi,
    (_m, pre: string, src: string, post: string) => {
      const clean = src.trim();
      if (/^(https?:|data:|\/api\/media\/)/i.test(clean)) return `${pre}${clean}${post}`;
      const base = clean.split("/").pop()?.split("?")[0]?.trim() ?? clean;
      return `${pre}/api/media/${prefix}${encodeURIComponent(base)}${post}`;
    },
  );
}

async function assertAdminFlashcards(supabase: any, userId: string): Promise<void> {
  const { data: role } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (!role) throw new Error("Admin access required");
}

export type PrebuiltDeckSummary = {
  id: number;
  qbank_id: number;
  name: string;
  category: string | null;
  card_count: number;
  new_count: number;
  learning_count: number;
  due_count: number;
  mastered_count: number;
};

export type PrebuiltCardItem = {
  id: number;
  qbank_id: number;
  deck_id: number;
  external_id: string;
  front_html: string;
  back_html: string;
  subject: string | null;
  system: string | null;
  tags: string[];
  state: "new" | "learning" | "review";
  due_at: string | null;
  interval_days: number;
  ease: number;
  reps: number;
  lapses: number;
};

export const listPrebuiltDecks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: z.number().int() }).parse(d))
  .handler(async ({ context, data }): Promise<{ decks: PrebuiltDeckSummary[]; totalCards: number }> => {
    const { userId } = context;
    const supabase = context.supabase as any;
    const { data: deckRows, error } = await supabase
      .from("prebuilt_flashcard_decks")
      .select("id, qbank_id, name, category, card_count")
      .eq("qbank_id", data.qbankId)
      .order("name", { ascending: true });
    if (error) throw internalError(error);

    const decks = deckRows ?? [];
    if (!decks.length) return { decks: [], totalCards: 0 };

    const deckIds = decks.map((d: any) => d.id);
    const { data: progRows, error: progErr } = await supabase
      .from("prebuilt_flashcard_progress")
      .select("deck_id, state, due_at, interval_days")
      .eq("user_id", userId)
      .in("deck_id", deckIds);
    if (progErr) throw internalError(progErr);

    const nowIso = new Date().toISOString();
    const byDeck = new Map<number, { seen: number; learning: number; due: number; mastered: number }>();
    for (const p of progRows ?? []) {
      const entry = byDeck.get(p.deck_id) ?? { seen: 0, learning: 0, due: 0, mastered: 0 };
      entry.seen++;
      if (p.state === "learning") {
        entry.learning++;
        if (!p.due_at || p.due_at <= nowIso) entry.due++;
      } else if (p.state === "review") {
        if (!p.due_at || p.due_at <= nowIso) entry.due++;
        if ((p.interval_days ?? 0) >= 21) entry.mastered++;
      }
      byDeck.set(p.deck_id, entry);
    }

    let totalCards = 0;
    const out: PrebuiltDeckSummary[] = decks.map((d: any) => {
      const s = byDeck.get(d.id) ?? { seen: 0, learning: 0, due: 0, mastered: 0 };
      totalCards += d.card_count ?? 0;
      return {
        id: d.id,
        qbank_id: d.qbank_id,
        name: d.name,
        category: d.category ?? null,
        card_count: d.card_count ?? 0,
        new_count: Math.max(0, (d.card_count ?? 0) - s.seen),
        learning_count: s.learning,
        due_count: s.due,
        mastered_count: s.mastered,
      };
    });

    return { decks: out, totalCards };
  });

export const listPrebuiltDeckCards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      deckId: z.number().int(),
      search: z.string().optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(50),
    }).parse(d),
  )
  .handler(async ({ context, data }): Promise<{ cards: PrebuiltCardItem[]; total: number }> => {
    const { userId } = context;
    const supabase = context.supabase as any;
    let q = supabase
      .from("prebuilt_flashcards")
      .select("id, qbank_id, deck_id, external_id, front_html, back_html, subject, system, tags", { count: "exact" })
      .eq("deck_id", data.deckId)
      .order("id", { ascending: true })
      .range(data.offset, data.offset + data.limit - 1);

    const term = data.search?.trim();
    if (term) {
      const like = `%${term.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      const quoted = `"${like.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      q = q.or(`front_html.ilike.${quoted},back_html.ilike.${quoted},subject.ilike.${quoted},system.ilike.${quoted}`);
    }

    const { data: rows, count, error } = await q;
    if (error) throw internalError(error);

    const cardIds = (rows ?? []).map((r: any) => r.id);
    const progMap = new Map<number, any>();
    if (cardIds.length) {
      const { data: prog } = await supabase
        .from("prebuilt_flashcard_progress")
        .select("card_id, state, due_at, interval_days, ease, reps, lapses")
        .eq("user_id", userId)
        .in("card_id", cardIds);
      for (const p of prog ?? []) progMap.set(p.card_id, p);
    }

    const cards: PrebuiltCardItem[] = (rows ?? []).map((r: any) => {
      const p = progMap.get(r.id);
      return {
        id: r.id,
        qbank_id: r.qbank_id,
        deck_id: r.deck_id,
        external_id: r.external_id,
        front_html: rewriteFlashcardMediaUrls(r.front_html, r.qbank_id),
        back_html: rewriteFlashcardMediaUrls(r.back_html, r.qbank_id),
        subject: r.subject ?? null,
        system: r.system ?? null,
        tags: r.tags ?? [],
        state: (p?.state as any) ?? "new",
        due_at: p?.due_at ?? null,
        interval_days: p?.interval_days ?? 0,
        ease: p?.ease ?? 2.5,
        reps: p?.reps ?? 0,
        lapses: p?.lapses ?? 0,
      };
    });

    return { cards, total: count ?? cards.length };
  });

export const getPrebuiltStudyQueue = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      deckId: z.number().int(),
      newLimit: z.number().int().min(1).max(200).default(25),
      reviewLimit: z.number().int().min(1).max(300).default(100),
    }).parse(d),
  )
  .handler(async ({ context, data }): Promise<{ queue: PrebuiltCardItem[]; counts: { new: number; learning: number; review: number } }> => {
    const { userId } = context;
    const supabase = context.supabase as any;
    const { data: progRows, error: pErr } = await supabase
      .from("prebuilt_flashcard_progress")
      .select("card_id, state, due_at, interval_days, ease, reps, lapses")
      .eq("user_id", userId)
      .eq("deck_id", data.deckId);
    if (pErr) throw internalError(pErr);

    const nowIso = new Date().toISOString();
    const progMap = new Map<number, any>();
    const dueLearningIds: number[] = [];
    const dueReviewIds: number[] = [];
    for (const p of progRows ?? []) {
      progMap.set(p.card_id, p);
      if (p.state === "learning" && (!p.due_at || p.due_at <= nowIso)) dueLearningIds.push(p.card_id);
      else if (p.state === "review" && (!p.due_at || p.due_at <= nowIso)) dueReviewIds.push(p.card_id);
    }

    const { data: allDeckCards, error: cErr } = await supabase
      .from("prebuilt_flashcards")
      .select("id, qbank_id, deck_id, external_id, front_html, back_html, subject, system, tags")
      .eq("deck_id", data.deckId)
      .order("id", { ascending: true })
      .limit(1500);
    if (cErr) throw internalError(cErr);

    const learning: PrebuiltCardItem[] = [];
    const review: PrebuiltCardItem[] = [];
    const fresh: PrebuiltCardItem[] = [];

    for (const r of allDeckCards ?? []) {
      const p = progMap.get(r.id);
      const item: PrebuiltCardItem = {
        id: r.id,
        qbank_id: r.qbank_id,
        deck_id: r.deck_id,
        external_id: r.external_id,
        front_html: rewriteFlashcardMediaUrls(r.front_html, r.qbank_id),
        back_html: rewriteFlashcardMediaUrls(r.back_html, r.qbank_id),
        subject: r.subject ?? null,
        system: r.system ?? null,
        tags: r.tags ?? [],
        state: (p?.state as any) ?? "new",
        due_at: p?.due_at ?? null,
        interval_days: p?.interval_days ?? 0,
        ease: p?.ease ?? 2.5,
        reps: p?.reps ?? 0,
        lapses: p?.lapses ?? 0,
      };
      if (!p) fresh.push(item);
      else if (p.state === "learning" && (!p.due_at || p.due_at <= nowIso)) learning.push(item);
      else if (p.state === "review" && (!p.due_at || p.due_at <= nowIso)) review.push(item);
    }

    return {
      queue: [...learning, ...review.slice(0, data.reviewLimit), ...fresh.slice(0, data.newLimit)],
      counts: { new: fresh.length, learning: learning.length, review: review.length },
    };
  });

export const reviewPrebuiltCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      cardId: z.number().int(),
      deckId: z.number().int(),
      rating: z.enum(["again", "hard", "good", "easy"]),
    }).parse(d),
  )
  .handler(async ({ context, data }) => {
    const { userId } = context;
    const supabase = context.supabase as any;
    const { data: cur } = await supabase
      .from("prebuilt_flashcard_progress")
      .select("state, interval_days, ease, reps, lapses")
      .eq("user_id", userId)
      .eq("card_id", data.cardId)
      .maybeSingle();

    const next = schedule(
      {
        state: (cur?.state as any) ?? "new",
        interval_days: cur?.interval_days ?? 0,
        ease: cur?.ease ?? 2.5,
        reps: cur?.reps ?? 0,
        lapses: cur?.lapses ?? 0,
      },
      data.rating as Rating,
    );

    const { error } = await supabase.from("prebuilt_flashcard_progress").upsert(
      {
        user_id: userId,
        card_id: data.cardId,
        deck_id: data.deckId,
        state: next.state,
        due_at: next.due_at,
        interval_days: next.interval_days,
        ease: next.ease,
        reps: next.reps,
        lapses: next.lapses,
        last_reviewed_at: new Date().toISOString(),
      },
      { onConflict: "user_id,card_id" },
    );
    if (error) throw internalError(error);
    return { ok: true, next };
  });

// ---------------- Admin Importer & Management ----------------

const ImportCardSchema = z.object({
  external_id: z.string().min(1).max(200),
  deck: z.string().min(1).max(200),
  category: z.string().max(200).optional().nullable(),
  front_html: z.string().max(50000),
  back_html: z.string().max(50000),
  subject: z.string().max(200).optional().nullable(),
  system: z.string().max(200).optional().nullable(),
  tags: z.array(z.string().max(60)).max(20).default([]),
  media_names: z.array(z.string().max(300)).max(50).default([]),
});

export const importPrebuiltFlashcardsChunk = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbank_id: z.number().int(),
      cards: z.array(ImportCardSchema).max(250),
      finalize: z.boolean().optional(),
    }).parse(d),
  )
  .handler(async ({ context, data }): Promise<{ ok: true; imported: number }> => {
    await assertAdminFlashcards(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;

    if (data.cards.length > 0) {
      // 1. Ensure all referenced decks exist for this qbank
      const uniqueDecks = new Map<string, string | null>();
      for (const c of data.cards) {
        if (!uniqueDecks.has(c.deck)) uniqueDecks.set(c.deck, c.category ?? null);
      }
      const deckPayload = Array.from(uniqueDecks.entries()).map(([name, category]) => ({
        qbank_id: data.qbank_id,
        name,
        category,
      }));
      const { error: deckErr } = await admin
        .from("prebuilt_flashcard_decks")
        .upsert(deckPayload, { onConflict: "qbank_id,name" });
      if (deckErr) throw internalError(deckErr);

      const { data: deckRows, error: fetchDeckErr } = await admin
        .from("prebuilt_flashcard_decks")
        .select("id, name")
        .eq("qbank_id", data.qbank_id)
        .in("name", Array.from(uniqueDecks.keys()));
      if (fetchDeckErr) throw internalError(fetchDeckErr);

      const deckIdByName = new Map<string, number>();
      for (const r of deckRows ?? []) deckIdByName.set(r.name as string, r.id as number);

      // 2. Upsert flashcards
      const cardRows = data.cards
        .map((c) => {
          const deck_id = deckIdByName.get(c.deck);
          if (!deck_id) return null;
          return {
            qbank_id: data.qbank_id,
            deck_id,
            external_id: c.external_id,
            front_html: c.front_html,
            back_html: c.back_html,
            subject: c.subject ?? null,
            system: c.system ?? null,
            tags: c.tags,
            media_names: c.media_names,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const { error: cardErr } = await admin
        .from("prebuilt_flashcards")
        .upsert(cardRows, { onConflict: "qbank_id,external_id" });
      if (cardErr) throw internalError(cardErr);
    }

    if (data.finalize) {
      const { error: rpcErr } = await admin.rpc("refresh_prebuilt_flashcard_deck_counts", {
        p_qbank_id: data.qbank_id,
      });
      if (rpcErr) throw internalError(rpcErr);
    }

    return { ok: true, imported: data.cards.length };
  });

export const deletePrebuiltDeck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbank_id: z.number().int(), deck_id: z.number().int() }).parse(d))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    await assertAdminFlashcards(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const { error } = await admin
      .from("prebuilt_flashcard_decks")
      .delete()
      .eq("id", data.deck_id)
      .eq("qbank_id", data.qbank_id);
    if (error) throw internalError(error);
    return { ok: true };
  });

export const clearPrebuiltFlashcards = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbank_id: z.number().int() }).parse(d))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    await assertAdminFlashcards(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const { error } = await admin
      .from("prebuilt_flashcard_decks")
      .delete()
      .eq("qbank_id", data.qbank_id);
    if (error) throw internalError(error);
    return { ok: true };
  });
