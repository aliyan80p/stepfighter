import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { z } from "zod";
import { internalError } from "./errors";
import { assertQbankAccess } from "./entitlements.functions";

const qb = () => z.number().int().min(1);

/**
 * AI provider abstraction.
 *
 * Inside Lovable the AI gateway is used (LOVABLE_API_KEY, provisioned by the
 * platform). On an independently hosted deployment there is no gateway, so a
 * plain Google Gemini key is used instead through Gemini's OpenAI-compatible
 * endpoint — same request/response shape, so call sites are unchanged.
 * Both are read inside handlers only.
 */
function hasAiProvider(): boolean {
  return Boolean(process.env.LOVABLE_API_KEY || process.env.GEMINI_API_KEY);
}

function aiChat(prompt: string): Promise<Response> {
  const lovableKey = process.env.LOVABLE_API_KEY;
  if (lovableKey) {
    return fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Lovable-API-Key": lovableKey },
      body: JSON.stringify({
        model: "google/gemini-3.5-flash",
        messages: [{ role: "user", content: prompt }],
      }),
    });
  }
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return Promise.resolve(new Response("no AI provider configured", { status: 503 }));
  return fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${geminiKey}` },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
      messages: [{ role: "user", content: prompt }],
    }),
  });
}


// ============ Paginated question loader (avoids Supabase's 1,000-row PostgREST cap) ============
async function fetchAllQuestionsBySource<T = any>(
  client: any,
  selectCols: string,
  qbankId: number,
  sources?: string[],
): Promise<T[]> {
  let countQ = client.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", qbankId);
  if (sources?.length) countQ = countQ.in("source", sources);
  const { count } = await countQ;
  const total = count ?? 0;
  if (total === 0) return [];
  const PAGE = 1000;
  const offsets: number[] = [];
  for (let from = 0; from < total; from += PAGE) offsets.push(from);
  const pages = await Promise.all(
    offsets.map(async (from) => {
      let q = client
        .from("questions")
        .select(selectCols)
        .eq("qbank_id", qbankId)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (sources?.length) q = q.in("source", sources);
      const { data } = await q;
      return (data ?? []) as T[];
    }),
  );
  return pages.flat();
}

// Paginated attempts loader (avoids Supabase's 1,000-row PostgREST cap for users with 1,000+ attempts)
async function fetchAllAttempts<T = any>(
  client: any,
  selectCols: string,
  qbankId: number,
  opts?: { userId?: string; sinceIso?: string; orderAsc?: boolean },
): Promise<T[]> {
  const out: T[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let q = client
      .from("attempts")
      .select(selectCols)
      .eq("qbank_id", qbankId)
      .range(from, from + PAGE - 1);
    if (opts?.userId) q = q.eq("user_id", opts.userId);
    if (opts?.sinceIso) q = q.gte("created_at", opts.sinceIso);
    if (opts?.orderAsc) q = q.order("created_at", { ascending: true }).order("id", { ascending: true });
    const { data: rows, error } = await q;
    if (error) throw internalError(error);
    const batch = (rows ?? []) as T[];
    out.push(...batch);
    if (batch.length < PAGE) break;
  }
  return out;
}

// ============ Performance Graphs ============
export const getPerformanceGraphs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbankId: qb(),
      sources: z.array(z.string()).optional(),
      days: z.number().int().min(7).max(365).default(90),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const since = new Date(Date.now() - data.days * 86_400_000);

    // Resolve FULL question set for source filter (paginated past Supabase's 1,000-row cap)
    let sourceQIdSet: Set<number> | null = null;
    if (data.sources && data.sources.length) {
      const qs = await fetchAllQuestionsBySource<{ id: number }>(supabase, "id", data.qbankId, data.sources);
      sourceQIdSet = new Set(qs.map((r) => r.id));
    }

    const [rawAttempts, { data: completedTests }] = await Promise.all([
      fetchAllAttempts<{
        question_id: number;
        is_correct: boolean | null;
        selected_answer: number | null;
        created_at: string;
        time_seconds: number | null;
        test_id: number | null;
      }>(supabase, "question_id,is_correct,selected_answer,created_at,time_seconds,test_id", data.qbankId, {
        userId,
        sinceIso: since.toISOString(),
        orderAsc: true,
      }),
      supabase
        .from("tests")
        .select("id,question_ids,created_at")
        .eq("user_id", userId)
        .eq("qbank_id", data.qbankId)
        .eq("done", true)
        .gte("created_at", since.toISOString())
        .limit(2000),
    ]);

    // Include omitted questions from completed tests that have no row in `attempts` yet
    // so subject/system/daily % accurately count omitted as wrong before and after overtime solving.
    const attemptedTestQ = new Set<string>();
    for (const a of rawAttempts) {
      if (a.test_id != null) attemptedTestQ.add(`${a.test_id}:${a.question_id}`);
    }
    const implicitOmittedRows: Array<{
      question_id: number;
      is_correct: boolean | null;
      selected_answer: number | null;
      created_at: string;
      time_seconds: number | null;
      test_id: number | null;
    }> = [];
    for (const t of completedTests ?? []) {
      const qids = Array.isArray(t.question_ids) ? (t.question_ids as number[]) : [];
      const seenInTest = new Set<number>();
      for (const qid of qids) {
        if (seenInTest.has(qid)) continue;
        seenInTest.add(qid);
        if (!attemptedTestQ.has(`${t.id}:${qid}`)) {
          implicitOmittedRows.push({
            question_id: qid,
            is_correct: false,
            selected_answer: null,
            created_at: t.created_at as string,
            time_seconds: null,
            test_id: Number(t.id),
          });
        }
      }
    }

    const allAttempts = [...rawAttempts, ...implicitOmittedRows];
    const attempts = sourceQIdSet
      ? allAttempts.filter((a) => sourceQIdSet!.has(a.question_id))
      : allAttempts;

    // question -> subject/system map (chunked in 500s to avoid URI limits)
    const attemptedIds = Array.from(new Set(attempts.map((a) => a.question_id)));
    const qMeta: { id: number; subject_id: number | null; system_id: number | null }[] = [];
    if (attemptedIds.length) {
      const chunks: number[][] = [];
      for (let i = 0; i < attemptedIds.length; i += 500) chunks.push(attemptedIds.slice(i, i + 500));
      const resChunks = await Promise.all(
        chunks.map(async (chunk) => {
          const { data: qs } = await supabase
            .from("questions")
            .select("id,subject_id,system_id")
            .eq("qbank_id", data.qbankId)
            .in("id", chunk);
          return (qs ?? []) as { id: number; subject_id: number | null; system_id: number | null }[];
        }),
      );
      for (const rows of resChunks) qMeta.push(...rows);
    }
    const [{ data: subjects }, { data: systems }] = await Promise.all([
      supabase.from("subjects").select("id,name").eq("qbank_id", data.qbankId),
      supabase.from("systems").select("id,name").eq("qbank_id", data.qbankId),
    ]);
    const subjectName = new Map((subjects ?? []).map((s) => [s.id, s.name]));
    const systemName = new Map((systems ?? []).map((s) => [s.id, s.name]));
    const qSubject = new Map(qMeta.map((q) => [q.id, q.subject_id]));
    const qSystem = new Map(qMeta.map((q) => [q.id, q.system_id]));

    // Daily buckets
    const dayMap = new Map<string, { correct: number; incorrect: number; omitted: number; total: number }>();
    for (let i = 0; i < data.days; i++) {
      const d = new Date(Date.now() - (data.days - 1 - i) * 86_400_000);
      const key = d.toISOString().slice(0, 10);
      dayMap.set(key, { correct: 0, incorrect: 0, omitted: 0, total: 0 });
    }
    // Subject / system tallies (merge duplicate IDs that share the same name across UWorld & AMBOSS)
    const canonicalize = (rows: { id: number; name: string }[] | null | undefined) => {
      const sorted = [...(rows ?? [])].sort((a, b) => a.id - b.id);
      const byLower = new Map<string, { id: number; name: string }>();
      const idToCanon = new Map<number, { key: string; id: number; name: string }>();
      for (const r of sorted) {
        const clean = (r.name ?? "").trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        let c = byLower.get(key);
        if (!c) {
          c = { id: r.id, name: clean };
          byLower.set(key, c);
        }
        idToCanon.set(r.id, { key, id: c.id, name: c.name });
      }
      return idToCanon;
    };
    const subjCanon = canonicalize(subjects as any);
    const sysCanon = canonicalize(systems as any);

    const subjAgg = new Map<string, { id: number; name: string; correct: number; total: number }>();
    const sysAgg = new Map<string, { id: number; name: string; correct: number; total: number }>();
    let totalTime = 0, timeSamples = 0;

    for (const a of attempts ?? []) {
      const key = new Date(a.created_at).toISOString().slice(0, 10);
      const bucket = dayMap.get(key);
      if (bucket) {
        bucket.total++;
        if (a.selected_answer == null) bucket.omitted++;
        else if (a.is_correct) bucket.correct++;
        else bucket.incorrect++;
      }
      if (a.time_seconds != null && a.time_seconds > 0 && a.time_seconds <= 600) { totalTime += a.time_seconds; timeSamples++; }
      const sid = qSubject.get(a.question_id) ?? null;
      const syid = qSystem.get(a.question_id) ?? null;
      const sc = sid != null ? subjCanon.get(sid) : undefined;
      if (sc) {
        const x = subjAgg.get(sc.key) ?? { id: sc.id, name: sc.name, correct: 0, total: 0 };
        x.total++; if (a.is_correct) x.correct++;
        subjAgg.set(sc.key, x);
      }
      const syc = syid != null ? sysCanon.get(syid) : undefined;
      if (syc) {
        const x = sysAgg.get(syc.key) ?? { id: syc.id, name: syc.name, correct: 0, total: 0 };
        x.total++; if (a.is_correct) x.correct++;
        sysAgg.set(syc.key, x);
      }
    }

    const daily = Array.from(dayMap.entries()).map(([date, v]) => ({
      date,
      ...v,
      pct: v.total ? Math.round((v.correct / v.total) * 1000) / 10 : 0,
    }));

    // Cumulative unique-question count over time
    const seen = new Set<number>();
    const cumulative: { date: string; answered: number }[] = [];
    const byDate = new Map<string, number[]>();
    for (const a of attempts ?? []) {
      if (a.selected_answer == null) continue;
      const key = new Date(a.created_at).toISOString().slice(0, 10);
      const arr = byDate.get(key) ?? [];
      arr.push(a.question_id);
      byDate.set(key, arr);
    }
    for (const { date } of daily) {
      const ids = byDate.get(date) ?? [];
      for (const id of ids) seen.add(id);
      cumulative.push({ date, answered: seen.size });
    }

    const subjectBreakdown = Array.from(subjAgg.values()).map((v) => ({
      id: v.id, name: v.name,
      correct: v.correct, total: v.total,
      pct: v.total ? Math.round((v.correct / v.total) * 1000) / 10 : 0,
    })).sort((a, b) => b.total - a.total);

    const systemBreakdown = Array.from(sysAgg.values()).map((v) => ({
      id: v.id, name: v.name,
      correct: v.correct, total: v.total,
      pct: v.total ? Math.round((v.correct / v.total) * 1000) / 10 : 0,
    })).sort((a, b) => b.total - a.total);

    return {
      daily, cumulative, subjectBreakdown, systemBreakdown,
      totalAttempts: attempts?.length ?? 0,
      avgTimeSec: timeSamples ? Math.round(totalTime / timeSamples) : 0,
    };
  });

// ============ Peer Ranking ============
// Aggregates across all users; uses admin client for cross-user reads.
export const getPeerRanking = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await assertQbankAccess(context.supabase, userId, data.qbankId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const qs = await fetchAllQuestionsBySource<{ id: number; ppl_taken: number | null; corr_taken: number | null }>(
      supabaseAdmin,
      "id,ppl_taken,corr_taken",
      data.qbankId,
      data.sources,
    );
    const sourceQIdSet = data.sources && data.sources.length
      ? new Set(qs.map((r) => r.id))
      : null;

    // Global peer benchmark from question-level corr_taken / ppl_taken (skips NBME/CMS placeholder 1/100 rows)
    let globalSum = 0;
    let globalCnt = 0;
    let globalPplSum = 0;
    for (const q of qs ?? []) {
      const ppl = Number(q.ppl_taken ?? 0);
      const corr = Number(q.corr_taken ?? 0);
      if (ppl > 0 && corr >= 0 && corr <= ppl && !(ppl === 100 && corr <= 1)) {
        globalSum += corr / ppl;
        globalCnt++;
        globalPplSum += ppl;
      }
    }
    const globalMean = globalCnt ? globalSum / globalCnt : 0;
    const globalPeerPool = globalCnt ? Math.max(100, Math.round(globalPplSum / globalCnt)) : 0;

    const rawRows = await fetchAllAttempts<{
      user_id: string;
      question_id: number;
      is_correct: boolean | null;
      selected_answer: number | null;
    }>(supabaseAdmin, "user_id,question_id,is_correct,selected_answer", data.qbankId);
    const rows = sourceQIdSet
      ? rawRows.filter((r) => sourceQIdSet!.has(r.question_id))
      : rawRows;

    const perUser = new Map<string, { correct: number; total: number; unique: Set<number> }>();
    for (const r of rows ?? []) {
      const u = perUser.get(r.user_id) ?? { correct: 0, total: 0, unique: new Set<number>() };
      u.total++;
      if (r.is_correct) u.correct++;
      u.unique.add(r.question_id);
      perUser.set(r.user_id, u);
    }

    const stats = Array.from(perUser.entries()).map(([uid, v]) => ({
      uid,
      accuracy: v.total ? v.correct / v.total : 0,
      answered: v.unique.size,
      attempts: v.total,
    }));
    const sitePeers = stats.length;

    const you = perUser.get(userId);
    const yourAccuracy = you && you.total ? you.correct / you.total : 0;
    const yourAnswered = you ? you.unique.size : 0;
    const yourAttempts = you?.total ?? 0;

    // Normal CDF helper for global question-benchmark percentile when site has <=1 peer
    const normalCdf = (z: number) => {
      const t = 1 / (1 + 0.2316419 * Math.abs(z));
      const d = 0.3989423 * Math.exp((-z * z) / 2);
      const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
      return z > 0 ? 1 - p : p;
    };

    // Always prefer real global question peer benchmarks (corr_taken / ppl_taken) when available
    // so solo/private QBank users get real USMLE test-taker comparisons instead of tiny local pools.
    const useGlobalBenchmark = globalCnt >= 10;
    const totalPeers = useGlobalBenchmark ? globalPeerPool : sitePeers;

    // percentile: fraction of other peers you beat (0..100)
    const otherPeers = stats.filter((s) => s.uid !== userId);
    const beatOn = (val: number, key: "accuracy" | "answered" | "attempts") => {
      if (useGlobalBenchmark) {
        if (key === "accuracy") {
          if (yourAttempts === 0) return 0;
          const z = (val - globalMean) / 0.11;
          return Math.max(1, Math.min(99, Math.round(normalCdf(z) * 100)));
        }
        return 0;
      }
      return otherPeers.length > 0
        ? Math.round((otherPeers.filter((s) => s[key] < val).length / otherPeers.length) * 100)
        : 0;
    };

    const meanAccuracy = useGlobalBenchmark
      ? globalMean
      : sitePeers ? stats.reduce((a, s) => a + s.accuracy, 0) / sitePeers : 0;
    const meanAnswered = sitePeers ? stats.reduce((a, s) => a + s.answered, 0) / sitePeers : 0;
    const meanAttempts = sitePeers ? stats.reduce((a, s) => a + s.attempts, 0) / sitePeers : 0;

    const sortedAcc = [...stats].sort((a, b) => a.accuracy - b.accuracy);
    const mid = Math.floor(sitePeers / 2);
    const median = useGlobalBenchmark
      ? globalMean
      : sitePeers === 0
        ? 0
        : sitePeers % 2 === 1
          ? sortedAcc[mid].accuracy
          : (sortedAcc[mid - 1].accuracy + sortedAcc[mid].accuracy) / 2;

    // Distribution bins (accuracy 0-100 in 10% bins)
    const bins = Array.from({ length: 10 }, (_, i) => ({
      label: `${i * 10}-${(i + 1) * 10}%`,
      count: 0,
      you: false,
    }));
    for (const s of stats) {
      const idx = Math.min(9, Math.floor(s.accuracy * 10));
      bins[idx].count++;
    }
    const yourBin = Math.min(9, Math.floor(yourAccuracy * 10));
    if (totalPeers) bins[yourBin].you = true;

    return {
      totalPeers,
      you: {
        accuracy: Math.round(yourAccuracy * 1000) / 10,
        answered: yourAnswered,
        attempts: yourAttempts,
      },
      peers: {
        avgAccuracy: Math.round(meanAccuracy * 1000) / 10,
        medianAccuracy: Math.round(median * 1000) / 10,
        avgAnswered: Math.round(meanAnswered),
        avgAttempts: Math.round(meanAttempts),
      },
      percentile: {
        accuracy: beatOn(yourAccuracy, "accuracy"),
        answered: beatOn(yourAnswered, "answered"),
        attempts: beatOn(yourAttempts, "attempts"),
      },
      distribution: bins,
    };
  });

// ============ Peer Ranking by Category (Subjects / Systems) ============
export const getPeerCategoryBreakdown = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await assertQbankAccess(context.supabase, userId, data.qbankId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Resolve FULL question set + subject/system mapping + global question peer stats (paginated)
    const qs = await fetchAllQuestionsBySource<{
      id: number;
      subject_id: number | null;
      system_id: number | null;
      ppl_taken: number | null;
      corr_taken: number | null;
    }>(supabaseAdmin, "id,subject_id,system_id,ppl_taken,corr_taken", data.qbankId, data.sources);

    const qSubject = new Map<number, number | null>();
    const qSystem = new Map<number, number | null>();
    const globalSubj = new Map<number, { sum: number; cnt: number }>();
    const globalSys = new Map<number, { sum: number; cnt: number }>();
    const ids: number[] = [];
    for (const q of qs ?? []) {
      qSubject.set(q.id, q.subject_id);
      qSystem.set(q.id, q.system_id);
      ids.push(q.id);
      const ppl = Number(q.ppl_taken ?? 0);
      const corr = Number(q.corr_taken ?? 0);
      if (ppl > 0 && corr >= 0 && corr <= ppl && !(ppl === 100 && corr <= 1)) {
        const pct = corr / ppl;
        if (q.subject_id != null) {
          const cur = globalSubj.get(q.subject_id) ?? { sum: 0, cnt: 0 };
          cur.sum += pct; cur.cnt++;
          globalSubj.set(q.subject_id, cur);
        }
        if (q.system_id != null) {
          const cur = globalSys.get(q.system_id) ?? { sum: 0, cnt: 0 };
          cur.sum += pct; cur.cnt++;
          globalSys.set(q.system_id, cur);
        }
      }
    }

    if (!ids.length) return { subjects: [], systems: [] };

    const idSet = new Set(ids);
    const rawRows = await fetchAllAttempts<{
      user_id: string;
      question_id: number;
      is_correct: boolean | null;
    }>(supabaseAdmin, "user_id,question_id,is_correct", data.qbankId);
    const rows = rawRows.filter((r) => idSet.has(r.question_id));

    // per (category, user) totals
    type Agg = Map<number, Map<string, { c: number; t: number }>>;
    const subjAgg: Agg = new Map();
    const sysAgg: Agg = new Map();
    const bump = (agg: Agg, catId: number | null, uid: string, correct: boolean) => {
      if (catId == null) return;
      let m = agg.get(catId);
      if (!m) { m = new Map(); agg.set(catId, m); }
      const x = m.get(uid) ?? { c: 0, t: 0 };
      x.t++; if (correct) x.c++;
      m.set(uid, x);
    };
    for (const r of rows ?? []) {
      bump(subjAgg, qSubject.get(r.question_id) ?? null, r.user_id, !!r.is_correct);
      bump(sysAgg, qSystem.get(r.question_id) ?? null, r.user_id, !!r.is_correct);
    }

    const [{ data: subjectsRows }, { data: systemsRows }] = await Promise.all([
      supabaseAdmin.from("subjects").select("id,name").eq("qbank_id", data.qbankId),
      supabaseAdmin.from("systems").select("id,name").eq("qbank_id", data.qbankId),
    ]);
    const subjectName = new Map((subjectsRows ?? []).map((s) => [s.id, s.name]));
    const systemName = new Map((systemsRows ?? []).map((s) => [s.id, s.name]));

    const build = (agg: Agg, globalBench: Map<number, { sum: number; cnt: number }>, names: Map<number, string>) => {
      // Group duplicate subject/system IDs that share the same name (case-insensitive) across UWorld & AMBOSS
      const catIds = Array.from(new Set<number>([...agg.keys(), ...globalBench.keys()])).sort((a, b) => a - b);
      const merged = new Map<string, {
        id: number;
        name: string;
        youC: number;
        youT: number;
        peerRates: number[];
        gSum: number;
        gCnt: number;
      }>();

      for (const catId of catIds) {
        const rawName = (names.get(catId) ?? "").trim();
        if (!rawName) continue;
        const key = rawName.toLowerCase();
        let entry = merged.get(key);
        if (!entry) {
          entry = { id: catId, name: rawName, youC: 0, youT: 0, peerRates: [], gSum: 0, gCnt: 0 };
          merged.set(key, entry);
        }
        const m = agg.get(catId);
        const you = m?.get(userId);
        if (you) { entry.youC += you.c; entry.youT += you.t; }
        if (m) {
          for (const [uid, v] of m.entries()) {
            if (uid !== userId && v.t) entry.peerRates.push(v.c / v.t);
          }
        }
        const g = globalBench.get(catId);
        if (g && g.cnt) { entry.gSum += g.sum; entry.gCnt += g.cnt; }
      }

      const out: { id: number; name: string; you: number | null; peer: number; peerCount: number }[] = [];
      for (const e of merged.values()) {
        if (!e.peerRates.length && !e.youT && !e.gCnt) continue;
        const peerAvg = e.gCnt
          ? e.gSum / e.gCnt
          : e.peerRates.length
            ? e.peerRates.reduce((a, b) => a + b, 0) / e.peerRates.length
            : 0;
        out.push({
          id: e.id,
          name: e.name,
          you: e.youT ? Math.round((e.youC / e.youT) * 1000) / 10 : null,
          peer: Math.round(peerAvg * 1000) / 10,
          peerCount: e.gCnt || e.peerRates.length,
        });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    };

    return {
      subjects: build(subjAgg, globalSubj, subjectName),
      systems: build(sysAgg, globalSys, systemName),
    };
  });

// ============ Performance Charts (per-test scores) ============
export const getPerformanceCharts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Optionally resolve FULL question set for source filter (paginated past 1,000-row cap)
    let sourceQIds: Set<number> | null = null;
    if (data.sources?.length) {
      const qs = await fetchAllQuestionsBySource<{ id: number }>(supabase, "id", data.qbankId, data.sources);
      sourceQIds = new Set(qs.map((r) => r.id));
    }

    const { data: tests, error } = await supabase
      .from("tests")
      .select("id,name,question_ids,right_count,wrong_count,done,created_at")
      .eq("user_id", userId)
      .eq("qbank_id", data.qbankId)
      .eq("done", true)
      .order("created_at", { ascending: true })
      .limit(2000);
    if (error) throw internalError(error);

    const rows = (tests ?? [])
      .filter((t) => {
        if (!sourceQIds) return true;
        const qids = (t.question_ids ?? []) as number[];
        return qids.some((id) => sourceQIds!.has(id));
      })
      .map((t) => {
        const qids = (t.question_ids ?? []) as number[];
        const total = qids.length || 1;
        const score = Math.round(((t.right_count ?? 0) / total) * 1000) / 10;
        return {
          id: Number(t.id),
          name: t.name ?? `Test ${t.id}`,
          date: (t.created_at as string).slice(0, 10),
          score,
        };
      });

    return { tests: rows };
  });

// ============ AI Test Analysis ============
export const getAiTestAnalysis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number().int().min(1) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    const { data: test, error: e1 } = await supabase
      .from("tests")
      .select("id,qbank_id,name,question_ids,mode,done,right_count,wrong_count,created_at")
      .eq("id", data.testId)
      .eq("user_id", userId)
      .single();
    if (e1 || !test) throw new Error(e1?.message ?? "Test not found");

    const qIds = (test.question_ids ?? []) as number[];
    if (!qIds.length) throw new Error("Test has no questions");

    const [{ data: attempts }, { data: qs }, { data: subjects }, { data: systems }] = await Promise.all([
      supabase.from("attempts").select("question_id,is_correct,selected_answer,time_seconds")
        .eq("user_id", userId).eq("test_id", test.id),
      supabase.from("questions").select("id,subject_id,system_id,title")
        .eq("qbank_id", test.qbank_id).in("id", qIds).limit(200),
      supabase.from("subjects").select("id,name").eq("qbank_id", test.qbank_id),
      supabase.from("systems").select("id,name").eq("qbank_id", test.qbank_id),
    ]);
    const subjectName = new Map((subjects ?? []).map((s) => [s.id, s.name]));
    const systemName = new Map((systems ?? []).map((s) => [s.id, s.name]));
    const qById = new Map((qs ?? []).map((q) => [q.id, q]));

    const bySubject = new Map<string, { correct: number; total: number }>();
    const bySystem = new Map<string, { correct: number; total: number }>();
    let totalTime = 0, timeSamples = 0, correct = 0, incorrect = 0, omitted = 0;
    for (const a of attempts ?? []) {
      const q = qById.get(a.question_id);
      const sName = q?.subject_id != null ? subjectName.get(q.subject_id) ?? "Unknown" : "Unknown";
      const syName = q?.system_id != null ? systemName.get(q.system_id) ?? "Unknown" : "Unknown";
      const sx = bySubject.get(sName) ?? { correct: 0, total: 0 };
      sx.total++; if (a.is_correct) sx.correct++;
      bySubject.set(sName, sx);
      const syx = bySystem.get(syName) ?? { correct: 0, total: 0 };
      syx.total++; if (a.is_correct) syx.correct++;
      bySystem.set(syName, syx);
      if (a.time_seconds != null && a.time_seconds > 0 && a.time_seconds <= 600) { totalTime += a.time_seconds; timeSamples++; }
      if (a.selected_answer == null) omitted++;
      else if (a.is_correct) correct++; else incorrect++;
    }

    const subjRows = Array.from(bySubject.entries()).map(([name, v]) => ({
      name, ...v, pct: v.total ? Math.round((v.correct / v.total) * 100) : 0,
    }));
    const sysRows = Array.from(bySystem.entries()).map(([name, v]) => ({
      name, ...v, pct: v.total ? Math.round((v.correct / v.total) * 100) / 1 : 0,
    }));

    const totalAttempted = correct + incorrect + omitted;
    const totalQ = qIds.length;
    const summary = {
      name: test.name,
      mode: test.mode,
      total: totalQ,
      answered: correct + incorrect,
      correct, incorrect, omitted,
      // UWorld convention: omitted counts as wrong. Score = correct / total questions.
      score: totalQ ? Math.round((correct / totalQ) * 100) : 0,
      // Secondary metric: accuracy on answered only (excludes omitted).
      accuracyOnAnswered: (correct + incorrect) ? Math.round((correct / (correct + incorrect)) * 100) : 0,
      avgTimeSec: timeSamples ? Math.round(totalTime / timeSamples) : 0,
      subjects: subjRows.sort((a, b) => a.pct - b.pct),
      systems: sysRows.sort((a, b) => a.pct - b.pct),
    };

    if (!hasAiProvider()) throw new Error("No AI provider configured");


    // Privacy: only aggregate performance numbers go to the AI provider. The
    // user-authored test name is deliberately omitted — it is free text that
    // can contain personal details and the model does not need it.
    const prompt = `You are a USMLE tutor. Analyze this test result and produce a concise, personalized study plan in Markdown.

Test mode: ${summary.mode}
Score: ${summary.correct}/${summary.total} = ${summary.score}% (omitted counted as wrong, UWorld-style)
Accuracy on answered only: ${summary.accuracyOnAnswered}%
Incorrect: ${summary.incorrect} | Omitted: ${summary.omitted}
Avg time per question: ${summary.avgTimeSec}s

Subject accuracy (weakest first):
${summary.subjects.map((s) => `- ${s.name}: ${s.correct}/${s.total} (${s.pct}%)`).join("\n")}

System accuracy (weakest first):
${summary.systems.map((s) => `- ${s.name}: ${s.correct}/${s.total} (${s.pct}%)`).join("\n")}

Return sections:
1. **Overall Snapshot** (2–3 sentences)
2. **Top 3 Strengths** (bullets, with subject/system names)
3. **Top 3 Weaknesses** (bullets, with subject/system names)
4. **Timing Insight** (1–2 sentences on pacing given ${summary.avgTimeSec}s avg)
5. **Study Plan for the Next 7 Days** (numbered list, concrete, actionable)
6. **Recommended Resources** (short list — First Aid chapters, UWorld topics, videos)

Keep it under 350 words. Be direct and specific.`;

    const resp = await aiChat(prompt);
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      if (resp.status === 429) throw new Error("AI rate limit reached. Please try again in a moment.");
      if (resp.status === 402) throw new Error("Workspace AI credits exhausted. Please add credits.");
      throw new Error(`AI error (${resp.status}): ${text.slice(0, 200)}`);
    }
    const json = await resp.json() as { choices?: { message?: { content?: string } }[] };
    const analysis = json.choices?.[0]?.message?.content ?? "No analysis generated.";


    return { summary, analysis };
  });

// ============ Improvements Required (AI Study Plan) ============

async function loadAttemptContext(supabase: any, userId: string, qbankId: number, sources?: string[]) {
  const effectiveSources = sources && sources.length > 0 ? sources : ["main", "AMB_main"];
  const [rawAttempts, questions, { data: subjects }, { data: systems }, { data: rawTests }] = await Promise.all([
    fetchAllAttempts(supabase, "question_id,is_correct,selected_answer,created_at,test_id", qbankId, {
      userId,
      orderAsc: true,
    }),
    fetchAllQuestionsBySource(supabase, "id,subject_id,system_id,title,source", qbankId, effectiveSources),
    supabase.from("subjects").select("id,name").eq("qbank_id", qbankId),
    supabase.from("systems").select("id,name").eq("qbank_id", qbankId),
    supabase.from("tests").select("id,name,question_ids,right_count,wrong_count,done,created_at,study_plan_index")
      .eq("user_id", userId).eq("qbank_id", qbankId).order("created_at", { ascending: true }).limit(5000),
  ]);
  const validQIds = new Set<number>(questions.map((q: any) => q.id as number));
  const attempts = rawAttempts.filter((a: any) => validQIds.has(a.question_id));
  const tests = (rawTests ?? []).filter((t: any) => {
    const qids = (t.question_ids ?? []) as number[];
    return qids.length > 0 && qids.some((id) => validQIds.has(id));
  });
  return {
    attempts,
    questions,
    subjectName: new Map<number, string>((subjects ?? []).map((s: any) => [s.id, s.name])),
    systemName: new Map<number, string>((systems ?? []).map((s: any) => [s.id, s.name])),
    tests,
  };
}

/**
 * Latest attempt per question. Uses the last selected/omitted attempt to compute
 * overall accuracy and category breakdowns.
 */
function latestByQuestion(attempts: any[]) {
  const map = new Map<number, any>();
  for (const a of attempts) map.set(a.question_id, a);
  return Array.from(map.values());
}

export const getImprovementsOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { attempts, questions, subjectName, systemName, tests } = await loadAttemptContext(supabase, userId, data.qbankId, data.sources);

    const qSub = new Map<number, number | null>(questions.map((q: any) => [q.id, q.subject_id]));
    const qSys = new Map<number, number | null>(questions.map((q: any) => [q.id, q.system_id]));

    const latest = latestByQuestion(attempts);
    const answered = latest.filter((a) => a.selected_answer != null);
    const correct = answered.filter((a) => a.is_correct).length;
    const overallPct = answered.length ? Math.round((correct / answered.length) * 100) : 0;

    // Subject accuracy
    const subjAgg = new Map<number, { c: number; t: number }>();
    const sysAgg = new Map<number, { c: number; t: number }>();
    const subjSys = new Map<number, Map<number, { c: number; t: number }>>();
    for (const a of answered) {
      const sid = qSub.get(a.question_id) ?? null;
      const syid = qSys.get(a.question_id) ?? null;
      if (sid != null) {
        const x = subjAgg.get(sid) ?? { c: 0, t: 0 };
        x.t++; if (a.is_correct) x.c++;
        subjAgg.set(sid, x);
        if (syid != null) {
          let m = subjSys.get(sid); if (!m) { m = new Map(); subjSys.set(sid, m); }
          const y = m.get(syid) ?? { c: 0, t: 0 };
          y.t++; if (a.is_correct) y.c++;
          m.set(syid, y);
        }
      }
      if (syid != null) {
        const x = sysAgg.get(syid) ?? { c: 0, t: 0 };
        x.t++; if (a.is_correct) x.c++;
        sysAgg.set(syid, x);
      }
    }

    const subjRows = Array.from(subjAgg.entries())
      .filter(([, v]) => v.t >= 3)
      .map(([id, v]) => ({ id, name: subjectName.get(id) ?? `Subject ${id}`, pct: Math.round((v.c / v.t) * 100), total: v.t }))
      .sort((a, b) => a.pct - b.pct);

    const under40 = subjRows.filter((s) => s.pct < 40).slice(0, 3);
    const weakList = under40.length
      ? under40
      : subjRows.filter((s) => s.pct <= 90).slice(0, 3);

    const weakAreas = weakList.map((s) => {
      const sysMap = subjSys.get(s.id);
      let weakestSystem = "—";
      if (sysMap) {
        const rows = Array.from(sysMap.entries())
          .filter(([, v]) => v.t >= 2)
          .map(([id, v]) => ({ id, pct: v.c / v.t }))
          .sort((a, b) => a.pct - b.pct);
        if (rows.length) weakestSystem = systemName.get(rows[0].id) ?? "—";
      }
      return { subject: s.name, subjectId: s.id, weakestSystem, pct: s.pct };
    });

    // Per-test scores (chronological)
    const perfOverTime = tests
      .filter((t: any) => t.done)
      .map((t: any) => {
        const total = (t.question_ids ?? []).length || 1;
        return {
          testId: Number(t.id),
          name: t.name ?? `Test ${t.id}`,
          pct: Math.round(((t.right_count ?? 0) / total) * 100),
          date: (t.created_at as string).slice(0, 10),
        };
      });

    // Trend: recent half vs earlier half
    let trendDelta: number | null = null;
    if (perfOverTime.length >= 4) {
      const half = Math.floor(perfOverTime.length / 2);
      const earlier = perfOverTime.slice(0, half);
      const recent = perfOverTime.slice(perfOverTime.length - half);
      const avg = (arr: any[]) => arr.reduce((a, r) => a + r.pct, 0) / arr.length;
      trendDelta = Math.round((avg(recent) - avg(earlier)) * 10) / 10;
    }

    // Worst Recurring Topics Board (UWorld / UWSA real medical topics with >= 1 miss)
    const qTitle = new Map<number, string>(questions.map((q: any) => [q.id, String(q.title ?? "").trim()]));
    const topicAgg = new Map<string, {
      topic: string;
      subject: string;
      system: string;
      correct: number;
      total: number;
      missedIds: number[];
      allIds: number[];
    }>();
    for (const a of answered) {
      const rawTitle = qTitle.get(a.question_id) ?? "";
      if (!rawTitle || /^Question\s*-\s*\d+$/i.test(rawTitle)) continue;
      const key = rawTitle.toLowerCase();
      let entry = topicAgg.get(key);
      if (!entry) {
        const sid = qSub.get(a.question_id);
        const syid = qSys.get(a.question_id);
        entry = {
          topic: rawTitle,
          subject: sid != null ? (subjectName.get(sid) ?? "") : "",
          system: syid != null ? (systemName.get(syid) ?? "") : "",
          correct: 0,
          total: 0,
          missedIds: [],
          allIds: [],
        };
        topicAgg.set(key, entry);
      }
      entry.total++;
      entry.allIds.push(a.question_id);
      if (a.is_correct) entry.correct++;
      else entry.missedIds.push(a.question_id);
    }
    const worstTopics = Array.from(topicAgg.values())
      .filter((t) => t.missedIds.length > 0 && t.total >= 2)
      .map((t) => ({
        ...t,
        pct: Math.round((t.correct / t.total) * 100),
      }))
      .sort((a, b) => a.pct - b.pct || b.missedIds.length - a.missedIds.length || b.total - a.total)
      .slice(0, 30);

    // Fallback if user has fewer multi-question topics: include single-miss topics too
    const fallbackTopics = worstTopics.length >= 5
      ? worstTopics
      : Array.from(topicAgg.values())
          .filter((t) => t.missedIds.length > 0)
          .map((t) => ({
            ...t,
            pct: Math.round((t.correct / t.total) * 100),
          }))
          .sort((a, b) => b.missedIds.length - a.missedIds.length || a.pct - b.pct)
          .slice(0, 20);

    return { overallPct, totalAnswered: answered.length, weakAreas, perfOverTime, trendDelta, worstTopics: fallbackTopics };
  });

export const getCategoryStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    qbankId: qb(),
    kind: z.enum(["subject", "system", "topic"]),
    sources: z.array(z.string()).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { attempts, questions, subjectName, systemName } = await loadAttemptContext(supabase, userId, data.qbankId, data.sources);
    const qMeta = new Map<number, any>(questions.map((q: any) => [q.id, q]));
    const latest = latestByQuestion(attempts).filter((a) => a.selected_answer != null);

    const agg = new Map<string, { c: number; t: number }>();
    for (const a of latest) {
      const q = qMeta.get(a.question_id);
      if (!q) continue;
      let key: string | null = null;
      if (data.kind === "subject") key = q.subject_id != null ? (subjectName.get(q.subject_id) ?? null) : null;
      else if (data.kind === "system") key = q.system_id != null ? (systemName.get(q.system_id) ?? null) : null;
      else {
        const raw = String(q.title ?? "").trim();
        key = raw && !/^Question\s*-\s*\d+$/i.test(raw) ? raw : null;
      }
      if (!key) continue;
      const x = agg.get(key) ?? { c: 0, t: 0 };
      x.t++; if (a.is_correct) x.c++;
      agg.set(key, x);
    }
    const rows = Array.from(agg.entries())
      .map(([name, v]) => ({ name, count: v.t, pct: Math.round((v.c / v.t) * 1000) / 10 }))
      .sort((a, b) => b.pct - a.pct);
    return { rows };
  });

export const getStudyPlan = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { attempts, questions, subjectName, tests } = await loadAttemptContext(supabase, userId, data.qbankId, data.sources);

    const qSub = new Map<number, number | null>(questions.map((q: any) => [q.id, q.subject_id]));
    const latest = latestByQuestion(attempts);
    const answered = latest.filter((a) => a.selected_answer != null);

    // Find weakest subjects (same rule as overview)
    const subjAgg = new Map<number, { c: number; t: number }>();
    for (const a of answered) {
      const sid = qSub.get(a.question_id) ?? null;
      if (sid == null) continue;
      const x = subjAgg.get(sid) ?? { c: 0, t: 0 };
      x.t++; if (a.is_correct) x.c++;
      subjAgg.set(sid, x);
    }
    const subjRanked = Array.from(subjAgg.entries())
      .filter(([, v]) => v.t >= 3)
      .map(([id, v]) => ({ id, pct: v.c / v.t }))
      .sort((a, b) => a.pct - b.pct);
    const weakSubjectIds = new Set(subjRanked.slice(0, 6).map((s) => s.id));

    // Wrong-answered questions in weak subjects (deterministic order by q id)
    const wrongIds = Array.from(new Set(
      answered
        .filter((a) => !a.is_correct)
        .map((a) => a.question_id)
        .filter((qid) => {
          const sid = qSub.get(qid) ?? null;
          return sid != null && weakSubjectIds.has(sid);
        })
    )).sort((a, b) => a - b);

    // Chunk into up to 5 quizzes of 40
    const CHUNK = 40, MAX = 5;
    const quizzes: {
      index: number;
      questionIds: number[];
      subjects: string[];
      unlocked: boolean;
      completedTestId: number | null;
      score: number | null;
    }[] = [];

    const completedByIndex = new Map<number, any>();
    for (const t of tests as any[]) {
      if (t.study_plan_index && t.done) completedByIndex.set(t.study_plan_index, t);
    }

    for (let i = 0; i < MAX; i++) {
      const slice = wrongIds.slice(i * CHUNK, (i + 1) * CHUNK);
      if (!slice.length) break;
      const subjNames = new Set<string>();
      for (const qid of slice) {
        const sid = qSub.get(qid);
        if (sid != null) subjNames.add(subjectName.get(sid) ?? `Subject ${sid}`);
      }
      const prevDone = i === 0 || completedByIndex.has(i);
      const completed = completedByIndex.get(i + 1);
      quizzes.push({
        index: i + 1,
        questionIds: slice,
        subjects: Array.from(subjNames),
        unlocked: prevDone,
        completedTestId: completed ? Number(completed.id) : null,
        score: completed ? Math.round(((completed.right_count ?? 0) / (slice.length || 1)) * 100) : null,
      });
    }

    const totalQuestions = quizzes.reduce((a, q) => a + q.questionIds.length, 0);
    return { quizzes, totalQuestions };
  });

export const generatePerformancePrediction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    qbankId: qb(),
    overallPct: z.number(),
    totalAnswered: z.number().int().min(0).default(0),
    studyPlanTotal: z.number(),
  }).parse(d))
  .handler(async ({ data }) => {
    const exactPredicted = () => {
      if (data.totalAnswered > 0) {
        const currentCorrect = (data.overallPct / 100) * data.totalAnswered;
        const gained = 0.7 * data.studyPlanTotal;
        return Math.min(100, Math.round(((currentCorrect + gained) / data.totalAnswered) * 100));
      }
      return Math.min(100, Math.round(data.overallPct));
    };
    const predicted = exactPredicted();
    return {
      text: `Your current latest-attempt score is **${data.overallPct}%** across **${data.totalAnswered.toLocaleString()}** questions. Your study plan targets **${data.studyPlanTotal}** currently missed questions — if you answer **70%** of them correctly on retake, your latest-attempt score will rise to **${predicted}%**.`,
    };
  });


// ============ Self-Assessment Report ============
export const getAssessmentReport = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ qbankId: qb(), sources: z.array(z.string()).min(1) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertQbankAccess(supabase, userId, data.qbankId);

    // Resolve questions for this assessment
    const { data: qs } = await supabase
      .from("questions")
      .select("id,subject_id,system_id")
      .eq("qbank_id", data.qbankId)
      .in("source", data.sources)
      .limit(50000);
    const qids = (qs ?? []).map((r: any) => r.id);
    const totalQuestions = qids.length;

    if (!totalQuestions) {
      return {
        totalQuestions: 0, totalCorrect: 0, totalIncorrect: 0, totalOmitted: 0,
        scorePct: 0, passingPct: 65,
        timedCorrect: 0, timedIncorrect: 0, timedOmitted: 0, timedScorePct: 0,
        overtimeSolved: 0, overtimeRight: 0,
        percentile: 0, peerCount: 0,
        chance: "borderline" as const,
        answerChanges: { correctToCorrect: 0, correctToIncorrect: 0, incorrectToCorrect: 0, incorrectToIncorrect: 0 },
        subjectBreakdown: [] as any[], systemBreakdown: [] as any[],
      };
    }

    // User's attempts on these questions (chronological)
    const { data: attempts } = await supabase
      .from("attempts")
      .select("question_id,is_correct,selected_answer,time_seconds,created_at")
      .eq("user_id", userId).eq("qbank_id", data.qbankId)
      .in("question_id", qids)
      .order("created_at", { ascending: true })
      .limit(100000);
    const rows = attempts ?? [];

    const isOvertime = (r: any) => typeof r?.time_seconds === "number" && r.time_seconds < 0;

    // Latest attempt per question -> adjusted score (includes overtime-solved omitted Qs)
    // AND official timed score (excludes overtime-solved Qs, counting them as omitted).
    const latest = new Map<number, any>();
    for (const a of rows) latest.set(a.question_id, a);
    let correct = 0, incorrect = 0;
    let timedCorrect = 0, timedIncorrect = 0;
    let overtimeSolved = 0, overtimeRight = 0;
    for (const a of latest.values()) {
      if (a.selected_answer == null) continue;
      if (a.is_correct) correct++; else incorrect++;
      if (isOvertime(a)) {
        overtimeSolved++;
        if (a.is_correct) overtimeRight++;
      } else {
        if (a.is_correct) timedCorrect++; else timedIncorrect++;
      }
    }
    const attemptedQuestionCount = correct + incorrect;
    const omitted = totalQuestions - attemptedQuestionCount;
    const timedOmitted = totalQuestions - (timedCorrect + timedIncorrect);
    const scorePct = totalQuestions ? Math.round((correct / totalQuestions) * 100) : 0;
    const timedScorePct = totalQuestions ? Math.round((timedCorrect / totalQuestions) * 100) : 0;

    // Answer changes across chronological attempts per question
    const byQ = new Map<number, any[]>();
    for (const a of rows) {
      if (!byQ.has(a.question_id)) byQ.set(a.question_id, []);
      byQ.get(a.question_id)!.push(a);
    }
    let cc = 0, ci = 0, ic = 0, ii = 0;
    for (const arr of byQ.values()) {
      const answered = arr.filter((x) => x.selected_answer != null);
      for (let i = 1; i < answered.length; i++) {
        const prev = answered[i - 1], cur = answered[i];
        if (prev.is_correct && cur.is_correct) cc++;
        else if (prev.is_correct && !cur.is_correct) ci++;
        else if (!prev.is_correct && cur.is_correct) ic++;
        else ii++;
      }
    }

    // Peer scores on same source (all users via service-role admin client to bypass per-user RLS)
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: peerAtt } = await supabaseAdmin
      .from("attempts")
      .select("user_id,question_id,is_correct,selected_answer,created_at")
      .eq("qbank_id", data.qbankId)
      .in("question_id", qids)
      .order("created_at", { ascending: true })
      .limit(500000);
    const perUserLatest = new Map<string, Map<number, any>>();
    for (const a of (peerAtt ?? []) as any[]) {
      let m = perUserLatest.get(a.user_id);
      if (!m) { m = new Map(); perUserLatest.set(a.user_id, m); }
      m.set(a.question_id, a);
    }
    const peerScores: number[] = [];
    for (const [uid, m] of perUserLatest.entries()) {
      if (uid === userId) continue;
      let c = 0;
      for (const a of m.values()) if (a.selected_answer != null && a.is_correct) c++;
      peerScores.push(c / totalQuestions);
    }
    const myScore = correct / totalQuestions;
    const below = peerScores.filter((s) => s < myScore).length;
    const percentile = peerScores.length ? Math.round((below / peerScores.length) * 10000) / 100 : 0;

    // Chance of passing
    let chance: "low" | "borderline" | "high" | "very-high" = "borderline";
    if (scorePct >= 85) chance = "very-high";
    else if (scorePct >= 65) chance = "high";
    else if (scorePct >= 50) chance = "borderline";
    else chance = "low";

    // Breakdowns
    const [{ data: subs }, { data: sysm }] = await Promise.all([
      supabase.from("subjects").select("id,name").eq("qbank_id", data.qbankId),
      supabase.from("systems").select("id,name").eq("qbank_id", data.qbankId),
    ]);
    const subjName = new Map<number, string>((subs ?? []).map((s: any) => [s.id, s.name]));
    const sysName = new Map<number, string>((sysm ?? []).map((s: any) => [s.id, s.name]));
    const qMeta = new Map<number, any>((qs ?? []).map((q: any) => [q.id, q]));
    type Agg = { c: number; i: number; t: number };
    const subjAgg = new Map<number, Agg>();
    const sysAgg = new Map<number, Agg>();
    // total per subject/system from questions
    for (const q of qs ?? []) {
      if (q.subject_id != null) {
        const x = subjAgg.get(q.subject_id) ?? { c: 0, i: 0, t: 0 };
        x.t++; subjAgg.set(q.subject_id, x);
      }
      if (q.system_id != null) {
        const x = sysAgg.get(q.system_id) ?? { c: 0, i: 0, t: 0 };
        x.t++; sysAgg.set(q.system_id, x);
      }
    }
    for (const a of latest.values()) {
      if (a.selected_answer == null) continue;
      const q = qMeta.get(a.question_id); if (!q) continue;
      if (q.subject_id != null) {
        const x = subjAgg.get(q.subject_id)!;
        if (a.is_correct) x.c++; else x.i++;
      }
      if (q.system_id != null) {
        const x = sysAgg.get(q.system_id)!;
        if (a.is_correct) x.c++; else x.i++;
      }
    }
    const toRows = (map: Map<number, Agg>, names: Map<number, string>, prefix: string) =>
      Array.from(map.entries()).map(([id, v]) => ({
        name: names.get(id) ?? `${prefix} ${id}`,
        correct: v.c, incorrect: v.i, omitted: v.t - v.c - v.i, total: v.t,
        pct: v.t ? Math.round((v.c / v.t) * 100) : 0,
      })).sort((a, b) => a.name.localeCompare(b.name));
    const subjectBreakdown = toRows(subjAgg, subjName, "Subject");
    const systemBreakdown = toRows(sysAgg, sysName, "System");


    return {
      totalQuestions, totalCorrect: correct, totalIncorrect: incorrect, totalOmitted: omitted,
      scorePct, passingPct: 65,
      timedCorrect, timedIncorrect, timedOmitted, timedScorePct,
      overtimeSolved, overtimeRight,
      percentile, peerCount: peerScores.length,
      chance,
      answerChanges: { correctToCorrect: cc, correctToIncorrect: ci, incorrectToCorrect: ic, incorrectToIncorrect: ii },
      subjectBreakdown, systemBreakdown,
    };
  });

/** Aggregate user's NBME, UWSA, and main QBank performance for automatic 3-digit score prediction. */
export const getScorePredictorData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Fetch all user attempts for this qbank in paginated 1,000-row batches
    const attempts: Array<{ question_id: number; is_correct: boolean | null; selected_answer: number | null; created_at: string }> = [];
    for (let from = 0; ; from += 1000) {
      const { data: batch, error } = await supabase
        .from("attempts")
        .select("question_id,is_correct,selected_answer,created_at")
        .eq("user_id", userId)
        .eq("qbank_id", data.qbankId)
        .order("created_at", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      const rows = batch ?? [];
      attempts.push(...(rows as any));
      if (rows.length < 1000) break;
    }

    if (!attempts.length) {
      return { assessments: [] as Array<{ source: string; attempted: number; correct: number; lastDate: string }>, mainAttempted: 0, mainAccuracy: 0 };
    }

    // Latest attempt per question
    const latestByQ = new Map<number, { is_correct: boolean; created_at: string }>();
    for (const a of attempts) {
      if (a.selected_answer == null) continue;
      latestByQ.set(a.question_id, { is_correct: !!a.is_correct, created_at: a.created_at });
    }

    const qIds = Array.from(latestByQ.keys());
    const sourceByQ = new Map<number, string>();
    const chunks: number[][] = [];
    for (let i = 0; i < qIds.length; i += 500) chunks.push(qIds.slice(i, i + 500));
    const chunkResults = await Promise.all(
      chunks.map((chunk) =>
        supabase
          .from("questions")
          .select("id,source")
          .eq("qbank_id", data.qbankId)
          .in("id", chunk)
          .then((r) => r.data ?? []),
      ),
    );
    for (const qRows of chunkResults) {
      for (const r of qRows) {
        sourceByQ.set(r.id, (r.source ?? "main") as string);
      }
    }

    let mainAttempted = 0;
    let mainCorrect = 0;
    const bySource = new Map<string, { attempted: number; correct: number; lastDate: string }>();

    for (const [qId, a] of latestByQ.entries()) {
      const src = sourceByQ.get(qId) ?? "main";
      if (src === "main" || src === "AMB_main") {
        mainAttempted++;
        if (a.is_correct) mainCorrect++;
      } else if (/^(NBME\d+|SA\d+)$/i.test(src)) {
        const cur = bySource.get(src) ?? { attempted: 0, correct: 0, lastDate: a.created_at };
        cur.attempted++;
        if (a.is_correct) cur.correct++;
        if (a.created_at > cur.lastDate) cur.lastDate = a.created_at;
        bySource.set(src, cur);
      }
    }

    // Only include assessments with at least 20 answered questions for meaningful score prediction
    const assessments = Array.from(bySource.entries())
      .filter(([, v]) => v.attempted >= 20)
      .map(([source, v]) => ({ source, ...v }))
      .sort((a, b) => a.lastDate.localeCompare(b.lastDate));

    return {
      assessments,
      mainAttempted,
      mainAccuracy: mainAttempted ? Math.round((mainCorrect / mainAttempted) * 100) : 0,
    };
  });

// ============ Full Progress Snapshot for Claude Study Coach ============
export const getFullProgressForClaude = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbankId: qb(),
      sources: z.array(z.string()).optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const sourcesFilter = data.sources && data.sources.length ? data.sources : null;
    const sourceSet = sourcesFilter ? new Set(sourcesFilter) : null;

    let totalQuery = supabase.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", data.qbankId);
    if (sourcesFilter) totalQuery = totalQuery.in("source", sourcesFilter);

    const [totalRes, rawAttempts, testsRes, subjectsRes, systemsRes] = await Promise.all([
      totalQuery,
      fetchAllAttempts<{
        question_id: number;
        is_correct: boolean | null;
        selected_answer: number | null;
        time_seconds: number | null;
        created_at: string;
      }>(supabase, "question_id,is_correct,selected_answer,time_seconds,created_at", data.qbankId, {
        userId,
        orderAsc: true,
      }),
      supabase
        .from("tests")
        .select("id,name,created_at,right_count,question_ids,done")
        .eq("user_id", userId)
        .eq("qbank_id", data.qbankId)
        .eq("done", true)
        .order("created_at", { ascending: false })
        .limit(20),
      supabase.from("subjects").select("id,name").eq("qbank_id", data.qbankId),
      supabase.from("systems").select("id,name").eq("qbank_id", data.qbankId),
    ]);

    const allAttemptedIds = Array.from(new Set(rawAttempts.map((a) => a.question_id)));
    const qMetaRows: Array<{ id: number; subject_id: number | null; system_id: number | null; title: string | null; source: string | null }> = [];
    for (let i = 0; i < allAttemptedIds.length; i += 500) {
      const chunk = allAttemptedIds.slice(i, i + 500);
      const { data: rows } = await supabase
        .from("questions")
        .select("id,subject_id,system_id,title,source")
        .eq("qbank_id", data.qbankId)
        .in("id", chunk);
      if (rows) qMetaRows.push(...rows);
    }
    const qMap = new Map(qMetaRows.map((q) => [q.id, q]));

    // When a specific QBank filter is active, keep only attempts belonging to those sources.
    // When viewing "All QBanks" (sourceSet === null), exclude NBME/UWSA from daily QBank timing/accuracy.
    const isSaSource = (s: string) => /^(NBME\d+|SA\d+)$/i.test(s);
    const attempts = rawAttempts.filter((a) => {
      const src = (qMap.get(a.question_id)?.source ?? "main").trim();
      if (sourceSet) return sourceSet.has(src);
      return true;
    });

    // Track latest attempt per question, answer changes across retries, and timing stats
    const latestByQ = new Map<number, { is_correct: boolean; created_at: string; time_seconds: number | null }>();
    const perQHistory = new Map<number, Array<{ correct: boolean; answered: boolean }>>();

    let corrTimeSum = 0;
    let corrTimeCnt = 0;
    let wrongTimeSum = 0;
    let wrongTimeCnt = 0;
    let fastMisses = 0;
    let slowMisses = 0;

    for (const a of attempts) {
      const src = (qMap.get(a.question_id)?.source ?? "main").trim();
      const answered = a.selected_answer != null;
      const isCorr = Boolean(a.is_correct);
      const tSec = typeof a.time_seconds === "number" && a.time_seconds > 0 && a.time_seconds < 1200 ? a.time_seconds : null;

      latestByQ.set(a.question_id, { is_correct: isCorr, created_at: a.created_at, time_seconds: tSec });

      // When viewing All QBanks, exclude NBME/UWSA from QBank timing & answer-change habits
      if (!sourceSet && isSaSource(src)) continue;

      const hist = perQHistory.get(a.question_id) ?? [];
      hist.push({ correct: isCorr, answered });
      perQHistory.set(a.question_id, hist);

      if (answered && tSec != null) {
        if (isCorr) {
          corrTimeSum += tSec;
          corrTimeCnt++;
        } else {
          wrongTimeSum += tSec;
          wrongTimeCnt++;
          if (tSec < 35) fastMisses++;
          if (tSec > 110) slowMisses++;
        }
      }
    }

    let c2i = 0;
    let i2c = 0;
    let i2i = 0;
    for (const hist of perQHistory.values()) {
      for (let i = 1; i < hist.length; i++) {
        const prev = hist[i - 1];
        const cur = hist[i];
        if (!prev.answered || !cur.answered) continue;
        if (prev.correct && !cur.correct) c2i++;
        else if (!prev.correct && cur.correct) i2c++;
        else if (!prev.correct && !cur.correct) i2i++;
      }
    }

    const subjMap = new Map((subjectsRes.data ?? []).map((s) => [s.id, s.name]));
    const sysMap = new Map((systemsRes.data ?? []).map((s) => [s.id, s.name]));

    const bySubj = new Map<string, { correct: number; total: number }>();
    const bySys = new Map<string, { correct: number; total: number }>();
    const byTopic = new Map<string, { correct: number; total: number }>();
    const byAssessment = new Map<string, { correct: number; total: number }>();

    let qbankAttemptedUnique = 0;
    let qbankCorrectUnique = 0;
    const recentMissedRaw: Array<{ id: number; subject: string; system: string; topic: string; timeSec: number | null; createdAt: string }> = [];

    for (const [qid, st] of latestByQ.entries()) {
      const meta = qMap.get(qid);
      const src = (meta?.source ?? "main").trim();
      const isSelfAssessment = isSaSource(src);

      // In All-QBanks view, keep NBME / UWSA Self-Assessments strictly separate from daily QBank stats
      if (!sourceSet && isSelfAssessment) {
        const cur = byAssessment.get(src) ?? { correct: 0, total: 0 };
        cur.total++;
        if (st.is_correct) cur.correct++;
        byAssessment.set(src, cur);
        continue;
      }

      qbankAttemptedUnique++;
      if (st.is_correct) qbankCorrectUnique++;
      const sName = (meta?.subject_id != null && subjMap.get(meta.subject_id)) || "Other";
      const yName = (meta?.system_id != null && sysMap.get(meta.system_id)) || "Other";
      const tName = (meta?.title ?? "").trim();

      const sb = bySubj.get(sName) ?? { correct: 0, total: 0 };
      sb.total++;
      if (st.is_correct) sb.correct++;
      bySubj.set(sName, sb);

      const sy = bySys.get(yName) ?? { correct: 0, total: 0 };
      sy.total++;
      if (st.is_correct) sy.correct++;
      bySys.set(yName, sy);

      if (tName) {
        const tp = byTopic.get(tName) ?? { correct: 0, total: 0 };
        tp.total++;
        if (st.is_correct) tp.correct++;
        byTopic.set(tName, tp);
      }

      if (!st.is_correct) {
        recentMissedRaw.push({ id: qid, subject: sName, system: yName, topic: tName, timeSec: st.time_seconds, createdAt: st.created_at });
      }
    }

    const recentMissed = recentMissedRaw
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 25)
      .map(({ id, subject, system, topic, timeSec }) => ({ id, subject, system, topic, timeSec }));

    const selfAssessments = Array.from(byAssessment.entries())
      .filter(([, v]) => v.total >= 20)
      .map(([source, v]) => ({ source, correct: v.correct, total: v.total, pct: Math.round((v.correct / v.total) * 100) }))
      .sort((a, b) => a.source.localeCompare(b.source));

    const toSorted = (m: Map<string, { correct: number; total: number }>) =>
      Array.from(m.entries())
        .map(([name, v]) => ({ name, correct: v.correct, total: v.total, pct: Math.round((v.correct / v.total) * 100) }))
        .sort((a, b) => a.pct - b.pct || b.total - a.total);

    const weakestTopics = toSorted(byTopic)
      .filter((t) => t.total - t.correct > 0)
      .sort((a, b) => a.pct - b.pct || (b.total - b.correct) - (a.total - a.correct))
      .slice(0, 30);

    const recentTests = (testsRes.data ?? [])
      .filter((t: any) => !/^(NBME\s*\d+|SA\d+|UWorld Self Assessment)/i.test(String(t.name ?? "")))
      .map((t: any) => {
        const total = Array.isArray(t.question_ids) ? t.question_ids.length : 0;
        return {
          id: t.id,
          name: t.name || `Test #${t.id}`,
          date: new Date(t.created_at).toLocaleDateString(),
          correct: t.right_count ?? 0,
          total,
          pct: total ? Math.round(((t.right_count ?? 0) / total) * 100) : 0,
        };
      });

    const attemptedUnique = qbankAttemptedUnique;
    const correctUnique = qbankCorrectUnique;
    return {
      totalQuestions: totalRes.count ?? 0,
      attemptedUnique,
      correctUnique,
      incorrectUnique: attemptedUnique - correctUnique,
      accuracyPct: attemptedUnique ? Math.round((correctUnique / attemptedUnique) * 100) : 0,
      timing: {
        avgCorrectSec: corrTimeCnt ? Math.round(corrTimeSum / corrTimeCnt) : null,
        avgIncorrectSec: wrongTimeCnt ? Math.round(wrongTimeSum / wrongTimeCnt) : null,
        fastMisses,
        slowMisses,
      },
      answerChanges: { cToI: c2i, iToC: i2c, iToI: i2i },
      selfAssessments,
      weakestSubjects: toSorted(bySubj),
      weakestSystems: toSorted(bySys),
      weakestTopics,
      recentTests,
      recentMissed,
    };
  });

// ============ Smart Weakness Drills & Mistake-Reason Breakdown ============
export type WeaknessDrillType =
  | "repeat_misses"
  | "high_yield_missed"
  | "time_traps"
  | "mistake_knowledge_gap"
  | "mistake_misread"
  | "mistake_second_guessed"
  | "mistake_time_pressure";

async function computeWeaknessPools(
  supabase: any,
  userId: string,
  qbankId: number,
  sources?: string[],
  cooldownDays = 0,
) {
  let sourceQIdSet: Set<number> | null = null;
  if (sources && sources.length > 0) {
    const qs = await fetchAllQuestionsBySource<{ id: number }>(supabase, "id", qbankId, sources);
    sourceQIdSet = new Set(qs.map((r) => r.id));
  }

  const rawAttempts = await fetchAllAttempts<{
    question_id: number;
    is_correct: boolean | null;
    selected_answer: number | null;
    time_seconds: number | null;
    mistake_reason: string | null;
    created_at: string;
  }>(
    supabase,
    "question_id,is_correct,selected_answer,time_seconds,mistake_reason,created_at",
    qbankId,
    { userId, orderAsc: true },
  );

  const attempts = sourceQIdSet
    ? rawAttempts.filter((a) => sourceQIdSet!.has(a.question_id))
    : rawAttempts;

  type QState = {
    wrongCount: number;
    latestCorrect: boolean;
    latestTimeSec: number;
    maxWrongTimeSec: number;
    latestAttemptMs: number;
    latestReason: string | null;
  };
  const cutoffMs = cooldownDays > 0 ? Date.now() - cooldownDays * 86_400_000 : 0;
  const byQ = new Map<number, QState>();
  const reasonCounts: Record<string, number> = {
    knowledge_gap: 0,
    misread: 0,
    second_guessed: 0,
    time_pressure: 0,
  };
  const reasonQIds: Record<string, Set<number>> = {
    knowledge_gap: new Set(),
    misread: new Set(),
    second_guessed: new Set(),
    time_pressure: new Set(),
  };

  for (const a of attempts) {
    const qid = a.question_id;
    const isCorrect = a.selected_answer != null && a.is_correct === true;
    const t = Number(a.time_seconds ?? 0);
    const tsMs = Date.parse(a.created_at) || 0;
    let st = byQ.get(qid);
    if (!st) {
      st = { wrongCount: 0, latestCorrect: false, latestTimeSec: 0, maxWrongTimeSec: 0, latestAttemptMs: 0, latestReason: null };
      byQ.set(qid, st);
    }
    if (!isCorrect) {
      st.wrongCount++;
      if (t > st.maxWrongTimeSec && t <= 600) st.maxWrongTimeSec = t;
    }
    st.latestCorrect = isCorrect;
    st.latestTimeSec = t;
    if (tsMs > st.latestAttemptMs) st.latestAttemptMs = tsMs;
    const cleanReason =
      typeof a.mistake_reason === "string" && a.mistake_reason.startsWith("overtime_solved:")
        ? a.mistake_reason.slice("overtime_solved:".length)
        : a.mistake_reason;
    if (cleanReason && cleanReason in reasonCounts) {
      st.latestReason = cleanReason;
      reasonCounts[cleanReason]++;
      reasonQIds[cleanReason].add(qid);
    }
  }

  const passesCooldown = (st: QState) => cutoffMs <= 0 || st.latestAttemptMs < cutoffMs;

  // Repeat misses: missed 2+ times and STILL unresolved (clears automatically once answered correctly)
  const repeatMisses = Array.from(byQ.entries())
    .filter(([, st]) => st.wrongCount >= 2 && !st.latestCorrect && passesCooldown(st))
    .sort((a, b) => b[1].wrongCount - a[1].wrongCount)
    .map(([qid]) => qid);

  // Time traps: latest attempt wrong/omitted AND took >= 90 seconds
  const timeTraps = Array.from(byQ.entries())
    .filter(([, st]) => !st.latestCorrect && st.maxWrongTimeSec >= 90 && passesCooldown(st))
    .sort((a, b) => b[1].maxWrongTimeSec - a[1].maxWrongTimeSec)
    .map(([qid]) => qid);

  // Fetch peer stats (ppl_taken, corr_taken) for currently-wrong questions to compute High-Yield Missed (>= 65% peers right)
  const currentlyWrongIds = Array.from(byQ.entries())
    .filter(([, st]) => !st.latestCorrect && passesCooldown(st))
    .map(([qid]) => qid);

  const highYieldPairs: { qid: number; peerPct: number }[] = [];
  for (let i = 0; i < currentlyWrongIds.length; i += 500) {
    const chunk = currentlyWrongIds.slice(i, i + 500);
    const { data: qRows } = await supabase
      .from("questions")
      .select("id,ppl_taken,corr_taken")
      .eq("qbank_id", qbankId)
      .in("id", chunk);
    for (const q of qRows ?? []) {
      const ppl = Number(q.ppl_taken ?? 0);
      const corr = Number(q.corr_taken ?? 0);
      const isPlaceholder = ppl === 100 && corr <= 1;
      if (!isPlaceholder && ppl > 0) {
        const pct = (corr / ppl) * 100;
        if (pct >= 65) highYieldPairs.push({ qid: q.id as number, peerPct: pct });
      }
    }
  }
  highYieldPairs.sort((a, b) => b.peerPct - a.peerPct);
  const highYieldMissed = highYieldPairs.map((x) => x.qid);

  return {
    repeatMisses,
    highYieldMissed,
    timeTraps,
    reasonCounts,
    reasonQIds: {
      knowledge_gap: Array.from(reasonQIds.knowledge_gap),
      misread: Array.from(reasonQIds.misread),
      second_guessed: Array.from(reasonQIds.second_guessed),
      time_pressure: Array.from(reasonQIds.time_pressure),
    },
  };
}

export const getWeaknessDrills = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbankId: qb(),
      sources: z.array(z.string()).optional(),
      cooldownDays: z.number().int().min(0).max(365).default(0),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const pools = await computeWeaknessPools(context.supabase, context.userId, data.qbankId, data.sources, data.cooldownDays);
    const totalTagged =
      pools.reasonCounts.knowledge_gap +
      pools.reasonCounts.misread +
      pools.reasonCounts.second_guessed +
      pools.reasonCounts.time_pressure;
    return {
      repeatMissesCount: pools.repeatMisses.length,
      highYieldMissedCount: pools.highYieldMissed.length,
      timeTrapsCount: pools.timeTraps.length,
      mistakeBreakdown: {
        totalTagged,
        counts: pools.reasonCounts,
        uniqueCounts: {
          knowledge_gap: pools.reasonQIds.knowledge_gap.length,
          misread: pools.reasonQIds.misread.length,
          second_guessed: pools.reasonQIds.second_guessed.length,
          time_pressure: pools.reasonQIds.time_pressure.length,
        },
      },
    };
  });

export const createWeaknessDrillTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbankId: qb(),
      drillType: z.enum([
        "repeat_misses",
        "high_yield_missed",
        "time_traps",
        "mistake_knowledge_gap",
        "mistake_misread",
        "mistake_second_guessed",
        "mistake_time_pressure",
      ]),
      sources: z.array(z.string()).optional(),
      cooldownDays: z.number().int().min(0).max(365).default(0),
      count: z.number().int().min(1).max(40).default(20),
      mode: z.enum(["practice", "test"]).default("practice"),
      timed: z.boolean().default(false),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertQbankAccess(supabase, userId, data.qbankId);
    const pools = await computeWeaknessPools(supabase, userId, data.qbankId, data.sources, data.cooldownDays);
    const labelMap: Record<WeaknessDrillType, string> = {
      repeat_misses: "Weakness Drill: Repeat Misses (2+×)",
      high_yield_missed: "Weakness Drill: High-Yield Missed",
      time_traps: "Weakness Drill: Time Traps (≥90s)",
      mistake_knowledge_gap: "Mistake Drill: Knowledge Gaps",
      mistake_misread: "Mistake Drill: Misread Questions",
      mistake_second_guessed: "Mistake Drill: Second-Guessed",
      mistake_time_pressure: "Mistake Drill: Time Pressure",
    };
    let pool: number[] = [];
    switch (data.drillType) {
      case "repeat_misses": pool = pools.repeatMisses; break;
      case "high_yield_missed": pool = pools.highYieldMissed; break;
      case "time_traps": pool = pools.timeTraps; break;
      case "mistake_knowledge_gap": pool = pools.reasonQIds.knowledge_gap; break;
      case "mistake_misread": pool = pools.reasonQIds.misread; break;
      case "mistake_second_guessed": pool = pools.reasonQIds.second_guessed; break;
      case "mistake_time_pressure": pool = pools.reasonQIds.time_pressure; break;
    }
    const picked = pool.slice(0, data.count);
    if (!picked.length) throw new Error("No matching questions available for this drill yet.");
    // Shuffle the selected drill questions so they appear in a mixed order like a real exam block
    for (let i = picked.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [picked[i], picked[j]] = [picked[j], picked[i]];
    }
    const { data: inserted, error } = await supabase
      .from("tests")
      .insert({
        user_id: userId,
        qbank_id: data.qbankId,
        name: labelMap[data.drillType],
        mode: data.mode,
        timed: data.timed,
        question_ids: picked,
      })
      .select("id")
      .single();
    if (error) throw internalError(error);
    return { id: inserted.id as number, count: picked.length };
  });
