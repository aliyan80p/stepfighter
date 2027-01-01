import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { assertQbankAccess } from "@/lib/entitlements.functions";
import { z } from "zod";


const qb = () => z.number().int().positive().default(1);

export const listQbanks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase.from("qbanks").select("id,slug,name").order("id");
    return data ?? [];
  });

const SOURCE_META_CACHE_TTL_MS = 10 * 60 * 1000;
const sourceMetaCache = new Map<string, { rows: { id: number; subject_id: number | null }[]; expiresAt: number }>();

async function getCachedSourceQuestionMeta(supabase: any, qbankId: number, sources: string[]) {
  const key = `${qbankId}:${sources.slice().sort().join(",")}`;
  const now = Date.now();
  const hit = sourceMetaCache.get(key);
  if (hit && hit.expiresAt > now) return hit.rows;
  const rows = (await fetchAllQuestionRows(supabase, "id,subject_id", { qbankId, sources })) as { id: number; subject_id: number | null }[];
  if (sourceMetaCache.size >= 60) {
    const oldest = sourceMetaCache.keys().next().value;
    if (oldest) sourceMetaCache.delete(oldest);
  }
  sourceMetaCache.set(key, { rows, expiresAt: now + SOURCE_META_CACHE_TTL_MS });
  return rows;
}

export const getDashboardStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), sources: z.array(z.string()).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const qbankId = data.qbankId;
    const sources = data.sources && data.sources.length ? data.sources : undefined;
    if (sources) await assertQbankAccess(supabase, userId, qbankId);

    // Fetch (id, subject_id) ONCE (and cache for 10 min) instead of scanning twice
    const questionMeta = sources ? await getCachedSourceQuestionMeta(supabase, qbankId, sources) : null;
    const sourceQIdSet = questionMeta ? new Set(questionMeta.map((r) => r.id)) : null;

    const questionsCountQ = sources
      ? Promise.resolve({ count: questionMeta!.length })
      : supabase.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", qbankId);

    // Paginate user attempts in 1,000-row chunks to avoid PostgREST's 1,000-row cap
    // and avoid passing thousands of sourceQIds into an `.in()` URL query string.
    const fetchAllUserAttempts = async () => {
      const out: any[] = [];
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data: batch, error } = await supabase
          .from("attempts")
          .select("is_correct,question_id,selected_answer,created_at,test_id")
          .eq("user_id", userId)
          .eq("qbank_id", qbankId)
          .order("created_at", { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        const rows = batch ?? [];
        out.push(...rows);
        if (rows.length < PAGE) break;
      }
      return out;
    };

    const fetchBookmarksCount = async () => {
      if (!sourceQIdSet) {
        const { count } = await supabase
          .from("bookmarks")
          .select("*", { count: "exact", head: true })
          .eq("user_id", userId)
          .eq("qbank_id", qbankId);
        return count ?? 0;
      }
      if (sourceQIdSet.size === 0) return 0;
      const { data: bms } = await supabase
        .from("bookmarks")
        .select("question_id")
        .eq("user_id", userId)
        .eq("qbank_id", qbankId);
      return (bms ?? []).filter((b: any) => sourceQIdSet!.has(b.question_id)).length;
    };

    const testsQ = supabase
      .from("tests")
      .select("id,done,name,question_ids")
      .eq("user_id", userId)
      .eq("qbank_id", qbankId);
    const profileQ = supabase
      .from("profiles")
      .select("target_exam,target_date")
      .eq("id", userId)
      .maybeSingle();

    const [countRes, { data: subjectsRaw }, allAttempts, bookmarks, { data: testsRaw }, { data: profileGoal }] = await Promise.all([
      questionsCountQ,
      supabase.from("subjects").select("id,name,count").eq("qbank_id", qbankId).order("id"),
      fetchAllUserAttempts(),
      fetchBookmarksCount(),
      testsQ,
      profileQ,
    ]);
    const attempts = sourceQIdSet
      ? allAttempts.filter((a: any) => sourceQIdSet!.has(a.question_id))
      : allAttempts;
    let subjects: { id: number; name: string; count: number }[];
    if (questionMeta) {
      const subjectCounts = new Map<number, number>();
      for (const q of questionMeta) {
        if (q.subject_id != null) subjectCounts.set(q.subject_id, (subjectCounts.get(q.subject_id) ?? 0) + 1);
      }
      subjects = (subjectsRaw ?? []).map((s) => ({ ...s, count: subjectCounts.get(s.id) ?? 0 }));
    } else {
      subjects = (subjectsRaw ?? []).map((s) => ({ ...s, count: s.count ?? 0 }));
    }
    const totalQ = countRes?.count ?? subjects.reduce((sum, s) => sum + (s.count ?? 0), 0);


    // Filter tests by source using actual question_ids intersection (works for "main" UWorld tests too)
    let testsFiltered = testsRaw ?? [];
    if (sources && sourceQIdSet) {
      testsFiltered = testsFiltered.filter((t: any) => {
        const qids: number[] = Array.isArray(t.question_ids) ? t.question_ids : [];
        if (qids.length > 0) {
          return qids.some((id) => sourceQIdSet!.has(id));
        }
        const nm: string = t.name ?? "";
        return sources.some((s) => nm.startsWith(`${s} Block #`) || nm.startsWith(`${s} `));
      });
    }
    const testsCreated = testsFiltered.length;
    const testsCompleted = testsFiltered.filter((t: any) => t.done).length;
    const testsSuspended = testsCreated - testsCompleted;

    // Count omitted questions in completed tests that have no row in `attempts` yet,
    // so "omitted counted as wrong, UWorld-style" is accurate before AND after solving omitted Qs.
    const attemptedTestQ = new Set<string>();
    for (const a of allAttempts) {
      if (a.test_id != null) attemptedTestQ.add(`${a.test_id}:${a.question_id}`);
    }
    let implicitOmitted = 0;
    for (const t of testsFiltered as any[]) {
      if (!t.done) continue;
      const qids: number[] = Array.isArray(t.question_ids) ? t.question_ids : [];
      const seenInTest = new Set<number>();
      for (const qid of qids) {
        if (seenInTest.has(qid)) continue;
        seenInTest.add(qid);
        if (sourceQIdSet && !sourceQIdSet.has(qid)) continue;
        if (!attemptedTestQ.has(`${t.id}:${qid}`)) implicitOmitted++;
      }
    }

    const uniqueDone = new Set((attempts ?? []).map((a) => a.question_id)).size;
    const correct = (attempts ?? []).filter((a) => a.is_correct).length;
    const incorrect = (attempts ?? []).filter((a) => a.is_correct === false && a.selected_answer != null).length;
    const omitted = (attempts ?? []).filter((a) => a.selected_answer == null).length + implicitOmitted;
    const total = (attempts ?? []).length + implicitOmitted;

    // Answer changes: for questions attempted more than once, compare each attempt to the previous one
    const perQ = new Map<number, { correct: boolean; answered: boolean }[]>();
    for (const a of attempts ?? []) {
      const arr = perQ.get(a.question_id) ?? [];
      arr.push({ correct: !!a.is_correct, answered: a.selected_answer != null });
      perQ.set(a.question_id, arr);
    }
    let c2c = 0, c2i = 0, i2c = 0, i2i = 0;
    for (const arr of perQ.values()) {
      for (let i = 1; i < arr.length; i++) {
        const prev = arr[i - 1], cur = arr[i];
        if (!prev.answered || !cur.answered) continue;
        if (prev.correct && cur.correct) c2c++;
        else if (prev.correct && !cur.correct) c2i++;
        else if (!prev.correct && cur.correct) i2c++;
        else if (!prev.correct && !cur.correct) i2i++;
      }
    }

    return {
      totalQuestions: totalQ ?? 0,
      subjects: subjects ?? [],
      answered: uniqueDone,
      unused: Math.max(0, (totalQ ?? 0) - uniqueDone),
      totalAttempts: total,
      correctAttempts: correct,
      incorrectAttempts: incorrect,
      omittedAttempts: omitted,
      accuracy: total ? Math.round((correct / total) * 100) : 0,
      usedPct: totalQ ? Math.round((uniqueDone / totalQ) * 1000) / 10 : 0,
      correctPct: total ? Math.round((correct / total) * 1000) / 10 : 0,
      bookmarks: bookmarks ?? 0,
      answerChanges: { correctToCorrect: c2c, correctToIncorrect: c2i, incorrectToCorrect: i2c, incorrectToIncorrect: i2i },
      testCount: { created: testsCreated, completed: testsCompleted, suspended: testsSuspended },
      targetExam: (profileGoal?.target_exam ?? null) as string | null,
      targetDate: (profileGoal?.target_date ?? null) as string | null,
    };
  });


type FiltersResult = {
  subjects: { id: number; name: string; count: number }[];
  systems: { id: number; name: string; count: number }[];
  topics: { name: string; count: number; subjectIds: number[]; systemIds: number[] }[];
  questionMeta: { id: number; title: string; subjectId: number | null; systemId: number | null }[];
  totalQuestions: number;
};

const FILTERS_CACHE_TTL_MS = 5 * 60 * 1000;
const filtersCache = new Map<string, { value: FiltersResult; expiresAt: number }>();

export const getFilters = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), sources: z.array(z.string()).default([]) }).parse(d))
  .handler(async ({ data, context }): Promise<FiltersResult> => {
    const qbankId = data.qbankId;
    await assertQbankAccess(context.supabase, context.userId, qbankId);
    const cacheKey = `${qbankId}:${data.sources.slice().sort().join(",")}`;
    const now = Date.now();
    const hit = filtersCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return hit.value;
    }
    const [{ data: subjectsRaw }, { data: systemsRaw }, qs] = await Promise.all([
      context.supabase.from("subjects").select("id,name").eq("qbank_id", qbankId).order("name"),
      context.supabase.from("systems").select("id,name").eq("qbank_id", qbankId).order("name"),
      fetchAllQuestionRows(context.supabase, "id,title,subject_id,system_id", { qbankId, sources: data.sources }),
    ]);

    const subjectCounts = new Map<number, number>();
    const systemCounts = new Map<number, number>();
    const topicMap = new Map<string, { name: string; count: number; subjectIds: Set<number>; systemIds: Set<number> }>();
    for (const q of qs) {
      if (q.subject_id != null) subjectCounts.set(q.subject_id, (subjectCounts.get(q.subject_id) ?? 0) + 1);
      if (q.system_id != null) systemCounts.set(q.system_id, (systemCounts.get(q.system_id) ?? 0) + 1);
      const name = (q.title ?? "").trim();
      if (!name) continue;
      const t = topicMap.get(name) ?? { name, count: 0, subjectIds: new Set<number>(), systemIds: new Set<number>() };
      t.count++;
      if (q.subject_id != null) t.subjectIds.add(q.subject_id);
      if (q.system_id != null) t.systemIds.add(q.system_id);
      topicMap.set(name, t);
    }
    const subjects = (subjectsRaw ?? []).map((s) => ({ ...s, count: subjectCounts.get(s.id) ?? 0 }));
    const systems = (systemsRaw ?? []).map((s) => ({ ...s, count: systemCounts.get(s.id) ?? 0 }));
    const topics = Array.from(topicMap.values())
      .map((t) => ({ name: t.name, count: t.count, subjectIds: Array.from(t.subjectIds), systemIds: Array.from(t.systemIds) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const questionMeta = qs.map((q) => ({
      id: q.id as number,
      title: (q.title ?? "").trim(),
      subjectId: q.subject_id as number | null,
      systemId: q.system_id as number | null,
    }));
    const result = { subjects, systems, topics, questionMeta, totalQuestions: questionMeta.length };
    if (filtersCache.size >= 40) {
      const oldestKey = filtersCache.keys().next().value;
      if (oldestKey) filtersCache.delete(oldestKey);
    }
    filtersCache.set(cacheKey, { value: result, expiresAt: now + FILTERS_CACHE_TTL_MS });
    return result;
  });

const DifficultySchema = z.enum(["all", "easy", "medium", "hard"]).default("all");

const CreateTestInput = z.object({
  qbankId: qb(),
  subjectIds: z.array(z.number()).default([]),
  systemIds: z.array(z.number()).default([]),
  topicNames: z.array(z.string()).default([]),
  sources: z.array(z.string()).default([]),
  count: z.number().min(1).max(50).default(20),
  mode: z.enum(["practice", "test"]).default("practice"),
  timed: z.boolean().default(false),
  scope: z.enum(["all", "unused", "incorrect", "correct", "omitted", "marked"]).default("all"),
  difficulty: DifficultySchema,
  mediaOnly: z.boolean().default(false),
  cooldownDays: z.number().int().min(0).max(365).default(0),
  name: z.string().trim().max(120).optional(),
});

async function excludeRecentlyAttempted(
  supabase: any,
  userId: string,
  qbankId: number,
  ids: number[],
  cooldownDays: number,
): Promise<number[]> {
  if (cooldownDays <= 0 || !ids.length) return ids;
  const cutoffIso = new Date(Date.now() - cooldownDays * 86_400_000).toISOString();
  const recentSet = new Set<number>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data: rows, error } = await supabase
      .from("attempts")
      .select("question_id")
      .eq("user_id", userId)
      .eq("qbank_id", qbankId)
      .gte("created_at", cutoffIso)
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = rows ?? [];
    for (const r of batch) recentSet.add(r.question_id as number);
    if (batch.length < PAGE) break;
  }
  return ids.filter((id) => !recentSet.has(id));
}

async function filterIdsByCriteria(
  supabase: any,
  qbankId: number,
  ids: number[],
  difficulty: "all" | "easy" | "medium" | "hard",
  mediaOnly: boolean,
): Promise<number[]> {
  if ((difficulty === "all" && !mediaOnly) || !ids.length) return ids;
  const matched: number[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const { data: rows, error } = await supabase
      .from("questions")
      .select("id,ppl_taken,corr_taken,media_name,other_medias")
      .eq("qbank_id", qbankId)
      .in("id", chunk);
    if (error) throw error;
    for (const r of rows ?? []) {
      if (mediaOnly) {
        const hasPrimary = typeof r.media_name === "string" && r.media_name.trim().length > 0;
        const otherStr = r.other_medias != null ? String(r.other_medias).trim() : "";
        const hasOther = otherStr.length > 0 && otherStr !== "[]" && otherStr !== "{}" && otherStr !== "null";
        if (!hasPrimary && !hasOther) continue;
      }
      if (difficulty !== "all") {
        const ppl = Number(r.ppl_taken ?? 0);
        const corr = Number(r.corr_taken ?? 0);
        if (ppl <= 0 || (ppl === 100 && corr <= 1)) continue;
        const pct = (corr / ppl) * 100;
        if (difficulty === "easy" && pct < 70) continue;
        if (difficulty === "medium" && (pct < 45 || pct >= 70)) continue;
        if (difficulty === "hard" && pct >= 45) continue;
      }
      matched.push(r.id);
    }
  }
  return matched;
}

const FIXED_ORDER_SOURCE_RE = /^(CMS_|NBME\d|SA[123]$)/i;

/**
 * Keep sequential 2-item / 3-item vignette sets together in exact order (Item 1 → Item 2 [→ Item 3]),
 * and preserve ascending official exam order for fixed-order exams (CMS, NBME, UWSA).
 */
async function orderAndGroupLinkedItems(
  supabase: any,
  qbankId: number,
  rawIds: number[],
  sources: string[],
): Promise<number[]> {
  if (!rawIds.length) return rawIds;

  // 1. Official fixed-order exams (CMS, NBME, UWSA) should stay in ascending question ID order
  const isFixedExam = sources.length > 0 && sources.every((s) => FIXED_ORDER_SOURCE_RE.test(s));
  const ids = isFixedExam ? [...rawIds].sort((a, b) => a - b) : [...rawIds];

  // 2. Inspect picked questions for linked multi-item vignette markers (Item X of Y / "applies to the next 2/3")
  const { data: qRows } = await supabase
    .from("questions")
    .select("id, source, question")
    .eq("qbank_id", qbankId)
    .in("id", ids);
  if (!qRows?.length) return ids;

  const metaById = new Map<number, { source: string; question: string }>();
  for (const r of qRows as any[]) {
    metaById.set(r.id as number, { source: String(r.source ?? "main"), question: String(r.question ?? "") });
  }

  // Detect linked group [startId .. startId + len - 1] for any picked question that belongs to a set
  const groupForId = new Map<number, number[]>();
  const neededCompanions = new Set<number>();

  for (const id of ids) {
    const m = metaById.get(id);
    if (!m) continue;
    const plain = m.question.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    let group: number[] | null = null;

    const itemOf = plain.match(/\bItem\s+(\d)\s+of\s+(\d)\b/i);
    if (itemOf) {
      const idx = Number(itemOf[1]);
      const total = Number(itemOf[2]);
      if (idx >= 1 && total >= 2 && total <= 4 && idx <= total) {
        const start = id - (idx - 1);
        group = Array.from({ length: total }, (_, k) => start + k);
      }
    } else {
      const nextN = plain.match(/applies\s+to\s+the\s+next\s+(2|3|two|three)\s+items?/i);
      if (nextN) {
        const word = nextN[1].toLowerCase();
        const total = word === "3" || word === "three" ? 3 : 2;
        group = Array.from({ length: total }, (_, k) => id + k);
      }
    }

    if (group) {
      groupForId.set(id, group);
      for (const cid of group) {
        if (!metaById.has(cid)) neededCompanions.add(cid);
      }
    }
  }

  if (!groupForId.size) return ids;

  // Verify any missing companion IDs exist in the same qbank & source
  const validCompanionSource = new Map<number, string>();
  if (neededCompanions.size > 0) {
    const { data: compRows } = await supabase
      .from("questions")
      .select("id, source")
      .eq("qbank_id", qbankId)
      .in("id", Array.from(neededCompanions));
    for (const r of (compRows ?? []) as any[]) {
      validCompanionSource.set(r.id as number, String(r.source ?? "main"));
    }
  }

  // Emit questions in order, placing each linked set adjacent and in ascending order
  const emitted = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (emitted.has(id)) continue;
    const grp = groupForId.get(id);
    if (!grp) {
      emitted.add(id);
      out.push(id);
      continue;
    }
    const baseSource = metaById.get(id)?.source ?? "main";
    for (const cid of grp) {
      if (emitted.has(cid)) continue;
      const cidSource = metaById.get(cid)?.source ?? validCompanionSource.get(cid);
      if (cidSource && cidSource === baseSource) {
        emitted.add(cid);
        out.push(cid);
      }
    }
  }

  return out;
}

export const createTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateTestInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertQbankAccess(supabase, userId, data.qbankId);
    const hasCooldown = data.scope === "incorrect" && data.cooldownDays > 0;
    const needsExtraFilter = data.difficulty !== "all" || data.mediaOnly || hasCooldown;
    const { data: picked, error: pickErr } = await supabase.rpc("pick_question_ids", {
      p_qbank_id: data.qbankId,
      p_sources: data.sources.length ? data.sources : undefined,
      p_subject_ids: data.subjectIds.length ? data.subjectIds : undefined,
      p_system_ids: data.systemIds.length ? data.systemIds : undefined,
      p_topic_names: data.topicNames.length ? data.topicNames : undefined,
      p_scope: data.scope,
      p_count: needsExtraFilter ? 10000 : data.count,
    });
    if (pickErr) throw pickErr;
    let ids = (picked as number[] | null) ?? [];
    if (hasCooldown) {
      ids = await excludeRecentlyAttempted(supabase, userId, data.qbankId, ids, data.cooldownDays);
    }
    if (needsExtraFilter) {
      ids = shuffle(await filterIdsByCriteria(supabase, data.qbankId, ids, data.difficulty, data.mediaOnly)).slice(0, data.count);
    }
    if (!ids.length) throw new Error("No questions match those filters.");
    ids = await orderAndGroupLinkedItems(supabase, data.qbankId, ids, data.sources);
    return await insertTest(supabase, userId, ids, data);
  });

export const createCustomTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    qbankId: qb(),
    questionIds: z.array(z.number().int().positive()).min(1).max(500),
    sourceFilter: z.enum(["uworld", "amboss", "amboss_hy", "cms", "nbme", "uwsa", "all"]).default("uworld"),
    exactSource: z.string().optional(),
    mode: z.enum(["practice", "test"]).default("practice"),
    timed: z.boolean().default(false),
    name: z.string().optional(),
    studyPlanIndex: z.number().int().min(1).max(50).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertQbankAccess(supabase, userId, data.qbankId);
    const uniq = Array.from(new Set(data.questionIds));
    const qDashTitles = uniq.map((n) => `Question - ${n}`);

    const applySourceFilter = (q: any) => {
      if (data.exactSource) return q.eq("source", data.exactSource);
      switch (data.sourceFilter) {
        case "uworld":
          return q.eq("source", "main");
        case "amboss":
          return q.eq("source", "AMB_main");
        case "amboss_hy":
          return q.like("source", "AMB_HY%");
        case "cms":
          return q.like("source", "CMS_%");
        case "nbme":
          return q.like("source", "NBME%");
        case "uwsa":
          return q.like("source", "SA%");
        case "all":
        default:
          return q;
      }
    };

    const byIdQuery = applySourceFilter(
      supabase.from("questions").select("id,source").eq("qbank_id", data.qbankId).in("id", uniq),
    );
    const byTitleQuery = data.sourceFilter === "uworld" || data.sourceFilter === "uwsa"
      ? Promise.resolve({ data: [] as any[], error: null })
      : applySourceFilter(
          supabase.from("questions").select("id,title,source").eq("qbank_id", data.qbankId).in("title", qDashTitles),
        );

    const [{ data: foundById, error }, { data: foundByTitle, error: errTitle }] = await Promise.all([
      byIdQuery,
      byTitleQuery,
    ]);
    if (error) throw error;
    if (errTitle) throw errTitle;
    const directSet = new Set((foundById ?? []).map((r: any) => r.id as number));
    const srcRank = (s: string | null | undefined) =>
      s === "AMB_main" ? 0 : s?.startsWith("AMB_HY") ? 1 : 2;
    const titleToDbId = new Map<number, { id: number; rank: number }>();
    for (const r of foundByTitle ?? []) {
      const m = String((r as any).title ?? "").trim().match(/^Question\s*-\s*(\d+)$/i);
      if (!m) continue;
      const num = Number(m[1]);
      const rank = srcRank((r as any).source);
      const prev = titleToDbId.get(num);
      if (!prev || rank < prev.rank) titleToDbId.set(num, { id: (r as any).id as number, rank });
    }
    const ordered: number[] = [];
    const seen = new Set<number>();
    for (const inputId of uniq) {
      const resolved = directSet.has(inputId) ? inputId : titleToDbId.get(inputId)?.id;
      if (resolved != null && !seen.has(resolved)) {
        seen.add(resolved);
        ordered.push(resolved);
      }
    }
    if (!ordered.length) throw new Error("None of the provided question IDs were found in the selected QBank.");
    const insertRow: any = { user_id: userId, question_ids: ordered, mode: data.mode, qbank_id: data.qbankId, timed: !!data.timed };
    if (data.name) insertRow.name = data.name;
    if (data.studyPlanIndex) insertRow.study_plan_index = data.studyPlanIndex;
    const { data: inserted, error: e2 } = await supabase
      .from("tests")
      .insert(insertRow)
      .select("id")
      .single();
    if (e2) throw e2;
    return { id: inserted.id as number, count: ordered.length, skipped: uniq.length - ordered.length };
  });


export const getTestQuestionIds = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number().int().positive() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: t, error } = await supabase
      .from("tests").select("question_ids,user_id,qbank_id").eq("id", data.testId).maybeSingle();
    if (error) throw error;
    if (!t) throw new Error("Test not found");
    if (t.user_id !== userId) throw new Error("You don't have access to this test.");
    const rawIds = (t.question_ids as number[]) ?? [];
    let sourceFilter: "uworld" | "amboss" | "amboss_hy" | "cms" | "nbme" | "uwsa" | "all" = "uworld";
    let exactSource: string | undefined = undefined;
    if (rawIds.length > 0) {
      const { data: sample } = await supabase
        .from("questions")
        .select("source")
        .in("id", rawIds.slice(0, 10));
      const sources = new Set((sample ?? []).map((r: any) => String(r.source ?? "")));
      if (sources.size === 1) {
        const only = Array.from(sources)[0];
        if (only === "main") sourceFilter = "uworld";
        else if (only === "AMB_main") sourceFilter = "amboss";
        else if (only.startsWith("AMB_HY")) sourceFilter = "amboss_hy";
        else if (only.startsWith("CMS_")) { sourceFilter = "cms"; exactSource = only; }
        else if (only.startsWith("NBME")) { sourceFilter = "nbme"; exactSource = only; }
        else if (only.startsWith("SA")) { sourceFilter = "uwsa"; exactSource = only; }
        else sourceFilter = "all";
      } else {
        sourceFilter = "all";
      }
    }
    return { ids: rawIds, qbankId: (t.qbank_id ?? 1) as number, sourceFilter, exactSource };
  });

export const getPoolCount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    qbankId: qb(),
    subjectIds: z.array(z.number()).default([]),
    systemIds: z.array(z.number()).default([]),
    topicNames: z.array(z.string()).default([]),
    sources: z.array(z.string()).default([]),
    scope: z.enum(["all", "unused", "incorrect", "correct", "omitted", "marked"]).default("all"),
    difficulty: DifficultySchema,
    mediaOnly: z.boolean().default(false),
    cooldownDays: z.number().int().min(0).max(365).default(0),
  }).parse(d))

  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const hasCooldown = data.scope === "incorrect" && data.cooldownDays > 0;
    if (data.difficulty === "all" && !data.mediaOnly && !hasCooldown) {
      const { data: count, error } = await supabase.rpc("pool_count", {
        p_qbank_id: data.qbankId,
        p_sources: data.sources.length ? data.sources : undefined,
        p_subject_ids: data.subjectIds.length ? data.subjectIds : undefined,
        p_system_ids: data.systemIds.length ? data.systemIds : undefined,
        p_topic_names: data.topicNames.length ? data.topicNames : undefined,
        p_scope: data.scope,
      });
      if (error) throw error;
      return { count: (count as number | null) ?? 0 };
    }
    const { data: picked, error } = await supabase.rpc("pick_question_ids", {
      p_qbank_id: data.qbankId,
      p_sources: data.sources.length ? data.sources : undefined,
      p_subject_ids: data.subjectIds.length ? data.subjectIds : undefined,
      p_system_ids: data.systemIds.length ? data.systemIds : undefined,
      p_topic_names: data.topicNames.length ? data.topicNames : undefined,
      p_scope: data.scope,
      p_count: 10000,
    });
    if (error) throw error;
    let ids = (picked as number[] | null) ?? [];
    if (hasCooldown) {
      ids = await excludeRecentlyAttempted(supabase, userId, data.qbankId, ids, data.cooldownDays);
    }
    const filtered = await filterIdsByCriteria(supabase, data.qbankId, ids, data.difficulty, data.mediaOnly);
    return { count: filtered.length };
  });

async function insertTest(supabase: any, userId: string, ids: number[], data: z.infer<typeof CreateTestInput>) {
  const insertRow: any = { user_id: userId, question_ids: ids, mode: data.mode, qbank_id: data.qbankId, timed: !!data.timed };
  if (data.name) insertRow.name = data.name;
  const { data: inserted, error } = await supabase
    .from("tests")
    .insert(insertRow)
    .select("id")
    .single();
  if (error) throw error;
  return { id: inserted.id as number };
}


function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

type QuestionFilters = {
  qbankId: number;
  subjectIds?: number[];
  systemIds?: number[];
  topicNames?: string[];
  sources?: string[];
};

async function fetchAllQuestionRows(supabase: any, columns: string, filters: QuestionFilters) {
  const pageSize = 1000;
  const rows: any[] = [];
  for (let from = 0; ; from += pageSize) {
    let query = supabase
      .from("questions")
      .select(columns)
      .eq("qbank_id", filters.qbankId)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (filters.subjectIds?.length) query = query.in("subject_id", filters.subjectIds);
    if (filters.systemIds?.length) query = query.in("system_id", filters.systemIds);
    if (filters.topicNames?.length) query = query.in("title", filters.topicNames);
    if (filters.sources?.length) query = query.in("source", filters.sources);
    const { data, error } = await query;
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}


export const getTest = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.number() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: test, error } = await supabase.from("tests").select("*").eq("id", data.id).eq("user_id", userId).single();
    if (error || !test) throw new Error("Test not found");
    const qbankId = (test.qbank_id ?? 1) as number;
    const qIds = test.question_ids as number[];

    // Run entitlement check and all data queries in a single parallel batch
    const [
      ,
      { data: questions },
      { data: answers },
      { data: attempts },
      { data: priorAttemptsRaw },
      { data: bookmarks },
      { data: subjects },
      { data: systems },
      { data: refsRaw },
      highlightsRes,
    ] = await Promise.all([
      assertQbankAccess(supabase, userId, qbankId),
      supabase
        .from("questions")
        .select("id,title,question,explanation,correct_answer,subject_id,system_id,media_name,other_medias,ppl_taken,corr_taken")
        .eq("qbank_id", qbankId)
        .in("id", qIds),
      // Chunk answers to <=150 questions per query to avoid PostgREST's 1,000-row cap on large custom tests
      (async () => {
        const out: any[] = [];
        for (let i = 0; i < qIds.length; i += 150) {
          const { data: chunk } = await supabase
            .from("answers")
            .select("id,question_id,answer_index,answer_text,correct_percentage")
            .eq("qbank_id", qbankId)
            .in("question_id", qIds.slice(i, i + 150))
            .order("answer_index");
          if (chunk) out.push(...chunk);
        }
        return { data: out };
      })(),
      supabase
        .from("attempts")
        .select("question_id,selected_answer,is_correct,time_seconds,mistake_reason")
        .eq("user_id", userId)
        .eq("test_id", data.id),
      supabase
        .from("attempts")
        .select("question_id,is_correct,selected_answer,created_at")
        .eq("user_id", userId)
        .eq("qbank_id", qbankId)
        .in("question_id", qIds)
        .lt("created_at", test.created_at)
        .order("created_at", { ascending: false }),
      supabase
        .from("bookmarks")
        .select("question_id")
        .eq("user_id", userId)
        .eq("qbank_id", qbankId)
        .in("question_id", qIds),
      supabase.from("subjects").select("id,name").eq("qbank_id", qbankId),
      supabase.from("systems").select("id,name").eq("qbank_id", qbankId),
      supabase
        .from("refs")
        .select("id,question_id,ref_title,ref_link,ref_type")
        .eq("qbank_id", qbankId)
        .in("question_id", qIds)
        .order("id"),
      (supabase as any)
        .from("question_highlights")
        .select("question_id,highlights")
        .eq("user_id", userId)
        .eq("qbank_id", qbankId)
        .in("question_id", qIds)
        .then((r: any) => (r.error ? [] : (r.data ?? [])))
        .catch(() => []),
    ]);

    const priorByQ: Record<number, { is_correct: boolean; selected_answer: number | null }> = {};
    for (const p of priorAttemptsRaw ?? []) {
      if (priorByQ[p.question_id] === undefined) {
        priorByQ[p.question_id] = { is_correct: !!p.is_correct, selected_answer: p.selected_answer };
      }
    }
    let c2i = 0, i2c = 0, i2i = 0;
    for (const a of attempts ?? []) {
      const prior = priorByQ[a.question_id];
      if (!prior || prior.selected_answer == null || a.selected_answer == null) continue;
      if (prior.is_correct && !a.is_correct) c2i++;
      else if (!prior.is_correct && a.is_correct) i2c++;
      else if (!prior.is_correct && !a.is_correct) i2i++;
    }
    const libTitles = Array.from(
      new Set(
        (refsRaw ?? [])
          .filter((r) => r.ref_type === 18 && r.ref_title)
          .map((r) => r.ref_title!.trim()),
      ),
    );
    const libDocByTitle = new Map<string, number>();
    if (libTitles.length > 0) {
      const { data: libDocs } = await supabase
        .from("library_docs")
        .select("id,title")
        .eq("qbank_id", 2)
        .in("title", libTitles);
      for (const d of libDocs ?? []) {
        if (d.title) libDocByTitle.set(d.title.trim().toLowerCase(), d.id);
      }
    }
    const enrichedRefs = (refsRaw ?? []).map((r) => ({
      id: r.id,
      question_id: r.question_id,
      ref_title: r.ref_title,
      ref_link: r.ref_link,
      ref_type: r.ref_type,
      library_doc_id:
        r.ref_type === 18 && r.ref_title
          ? (libDocByTitle.get(r.ref_title.trim().toLowerCase()) ?? null)
          : null,
    }));
    const subjectMap: Record<number, string> = Object.fromEntries((subjects ?? []).map((s) => [s.id, s.name]));
    const systemMap: Record<number, string> = Object.fromEntries((systems ?? []).map((s) => [s.id, s.name]));
    const highlightsByQ: Record<number, Record<string, string>> = {};
    for (const h of highlightsRes ?? []) {
      if (h?.highlights && typeof h.highlights === "object") {
        highlightsByQ[h.question_id] = h.highlights as Record<string, string>;
      }
    }
    return {
      test,
      qbankId,
      questions: (test.question_ids as number[]).map((id) => (questions ?? []).find((q) => q.id === id)!).filter(Boolean),
      answersByQ: groupBy(answers ?? [], (a) => a.question_id),
      attemptsByQ: Object.fromEntries((attempts ?? []).map((a) => [a.question_id, a])),
      refsByQ: groupBy(enrichedRefs, (r) => r.question_id),
      bookmarkedIds: new Set((bookmarks ?? []).map((b) => b.question_id)),
      highlightsByQ,
      subjectMap,
      systemMap,
      answerChanges: { correctToIncorrect: c2i, incorrectToCorrect: i2c, incorrectToIncorrect: i2i },
    };
  });


function groupBy<T, K extends string | number>(arr: T[], fn: (x: T) => K): Record<K, T[]> {
  const out: Record<string, T[]> = {};
  for (const x of arr) {
    const k = String(fn(x));
    (out[k] ??= []).push(x);
  }
  return out as Record<K, T[]>;
}

export const submitAnswer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    testId: z.number(),
    questionId: z.number(),
    selectedIndex: z.number(),
    timeSeconds: z.number().optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: t } = await supabase
      .from("tests")
      .select("qbank_id,done,question_ids")
      .eq("id", data.testId)
      .eq("user_id", userId)
      .maybeSingle();
    if (!t) {
      throw new Error("Test not found.");
    }
    if ((t as any).done) {
      throw new Error("This block has already been submitted and cannot be modified.");
    }
    const qbankId = (t.qbank_id ?? 1) as number;
    await assertQbankAccess(supabase, userId, qbankId);
    const testQIds = Array.isArray((t as any).question_ids) ? ((t as any).question_ids as number[]) : [];
    if (testQIds.length > 0 && !testQIds.includes(data.questionId)) {
      throw new Error("Question does not belong to this block.");
    }
    // Fetch correct answer and clear any prior attempt for this question in parallel
    const [{ data: q }, { error: delErr }] = await Promise.all([
      supabase.from("questions").select("correct_answer").eq("qbank_id", qbankId).eq("id", data.questionId).single(),
      supabase.from("attempts").delete().eq("user_id", userId).eq("test_id", data.testId).eq("question_id", data.questionId),
    ]);
    if (delErr) throw new Error("Failed to update answer.");
    if (!q) throw new Error("Question not found");
    const isCorrect = q.correct_answer === data.selectedIndex;
    const { error: insErr } = await supabase.from("attempts").insert({
      user_id: userId, test_id: data.testId, question_id: data.questionId, qbank_id: qbankId,
      selected_answer: data.selectedIndex, is_correct: isCorrect, time_seconds: data.timeSeconds,
    });
    if (insErr) throw new Error("Failed to save answer.");
    const { data: attempts } = await supabase.from("attempts").select("is_correct").eq("test_id", data.testId).eq("user_id", userId);
    const right = (attempts ?? []).filter((a) => a.is_correct).length;
    const wrong = (attempts ?? []).filter((a) => a.is_correct === false).length;
    const { error: updErr } = await supabase.from("tests").update({ right_count: right, wrong_count: wrong }).eq("id", data.testId).eq("user_id", userId);
    if (updErr) throw new Error("Failed to update block score.");
    return { isCorrect, correctAnswer: q.correct_answer };
  });

/** Persist QBank question highlights to Supabase so they survive browser cache clears & sync across devices. */
export const saveQuestionHighlights = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      qbankId: qb(),
      questionId: z.number().int().positive(),
      highlights: z.record(z.string(), z.string()),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any)
      .from("question_highlights")
      .upsert(
        {
          user_id: context.userId,
          qbank_id: data.qbankId,
          question_id: data.questionId,
          highlights: data.highlights,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,qbank_id,question_id" },
      );
    if (error) return { ok: false };
    return { ok: true };
  });

export const toggleBookmark = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ questionId: z.number(), qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: existing } = await supabase.from("bookmarks").select("question_id").eq("user_id", userId).eq("qbank_id", data.qbankId).eq("question_id", data.questionId).maybeSingle();
    if (existing) {
      await supabase.from("bookmarks").delete().eq("user_id", userId).eq("qbank_id", data.qbankId).eq("question_id", data.questionId);
      return { bookmarked: false };
    }
    await supabase.from("bookmarks").insert({ user_id: userId, question_id: data.questionId, qbank_id: data.qbankId });
    return { bookmarked: true };
  });

export type MistakeReason = "knowledge_gap" | "misread" | "second_guessed" | "time_pressure";

function isOvertimeAttemptRow(row: { time_seconds?: number | null } | null | undefined): boolean {
  return typeof row?.time_seconds === "number" && row.time_seconds < 0;
}

/**
 * Submit an answer for an omitted question AFTER a timed block was auto-submitted.
 * Preserves the original `tests.right_count` / `tests.wrong_count` (Official Timed Score)
 * and stores negative `time_seconds` (< 0) as the overtime marker so both Official Timed
 * Score and Untimed Adjusted Score can be displayed side-by-side without colliding with
 * `mistake_reason`'s CHECK constraint.
 */
export const submitOmittedAnswer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      testId: z.number().int().positive(),
      questionId: z.number().int().positive(),
      selectedIndex: z.number().int(),
      timeSeconds: z.number().optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: t } = await supabase
      .from("tests")
      .select("qbank_id,done,question_ids")
      .eq("id", data.testId)
      .eq("user_id", userId)
      .maybeSingle();
    if (!t) throw new Error("Test not found.");
    if (!(t as any).done) {
      throw new Error("This block is still in progress.");
    }
    const qbankId = (t.qbank_id ?? 1) as number;
    await assertQbankAccess(supabase, userId, qbankId);
    const testQIds = Array.isArray((t as any).question_ids) ? ((t as any).question_ids as number[]) : [];
    if (testQIds.length > 0 && !testQIds.includes(data.questionId)) {
      throw new Error("Question does not belong to this block.");
    }

    // Ensure we NEVER overwrite a question that was already answered during the timed block
    const { data: existingRows } = await supabase
      .from("attempts")
      .select("id,selected_answer,time_seconds")
      .eq("user_id", userId)
      .eq("test_id", data.testId)
      .eq("question_id", data.questionId);
    const hasTimedAnswer = (existingRows ?? []).some(
      (r: any) => r.selected_answer != null && !isOvertimeAttemptRow(r),
    );
    if (hasTimedAnswer) {
      throw new Error("This question was already answered during the timed block.");
    }

    const [{ data: q }, { error: delErr }] = await Promise.all([
      supabase.from("questions").select("correct_answer").eq("qbank_id", qbankId).eq("id", data.questionId).single(),
      supabase.from("attempts").delete().eq("user_id", userId).eq("test_id", data.testId).eq("question_id", data.questionId),
    ]);
    if (delErr) throw new Error("Failed to update omitted answer.");
    if (!q) throw new Error("Question not found");

    const isCorrect = q.correct_answer === data.selectedIndex;
    const overtimeSecs = -Math.max(1, Math.round(Math.abs(data.timeSeconds ?? 1)));
    const { error: insErr } = await supabase.from("attempts").insert({
      user_id: userId,
      test_id: data.testId,
      question_id: data.questionId,
      qbank_id: qbankId,
      selected_answer: data.selectedIndex,
      is_correct: isCorrect,
      time_seconds: overtimeSecs,
    });
    if (insErr) throw new Error(`Failed to save omitted answer: ${insErr.message}`);
    // Intentionally do NOT modify tests.right_count / tests.wrong_count so the Official Timed Score stays intact.
    return { ok: true, isCorrect };
  });

export const setAttemptMistakeReason = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      testId: z.number().int().positive(),
      questionId: z.number().int().positive(),
      reason: z.enum(["knowledge_gap", "misread", "second_guessed", "time_pressure"]).nullable(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: existing, error: selErr } = await supabase
      .from("attempts")
      .select("id")
      .eq("user_id", userId)
      .eq("test_id", data.testId)
      .eq("question_id", data.questionId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (selErr) throw selErr;
    if (existing?.id) {
      const { error } = await supabase
        .from("attempts")
        .update({ mistake_reason: data.reason })
        .eq("id", existing.id)
        .eq("user_id", userId);
      if (error) throw error;
    } else {
      // Omitted question tagged during review — insert a lightweight omitted attempt row so the tag persists
      const { data: testRow } = await supabase
        .from("tests")
        .select("qbank_id")
        .eq("id", data.testId)
        .eq("user_id", userId)
        .maybeSingle();
      if (!testRow) throw new Error("Test not found");
      const { error } = await supabase.from("attempts").insert({
        user_id: userId,
        test_id: data.testId,
        question_id: data.questionId,
        qbank_id: testRow.qbank_id ?? 1,
        selected_answer: null,
        is_correct: false,
        mistake_reason: data.reason,
      });
      if (error) throw error;
    }
    return { ok: true, reason: data.reason };
  });

export const finishTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await supabase.from("tests").update({ done: true }).eq("id", data.testId).eq("user_id", userId);
    return { ok: true };
  });

export const listTests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const qbankId = data.qbankId;
    const { data: tests } = await context.supabase
      .from("tests")
      .select("id,mode,question_ids,right_count,wrong_count,done,created_at,name,qbank_id")
      .eq("user_id", context.userId)
      .eq("qbank_id", qbankId)
      .order("created_at", { ascending: false })
      .limit(500);
    const allQIds = Array.from(new Set((tests ?? []).flatMap((t) => t.question_ids as number[])));
    // Chunk large ID arrays in parallel to prevent PostgREST URL length limits
    const CHUNK = 500;
    const idChunks: number[][] = [];
    for (let i = 0; i < allQIds.length; i += CHUNK) idChunks.push(allQIds.slice(i, i + CHUNK));
    const [qsChunks, subjRes] = await Promise.all([
      Promise.all(
        idChunks.map((chunk) =>
          context.supabase
            .from("questions")
            .select("id,subject_id,source")
            .eq("qbank_id", qbankId)
            .in("id", chunk)
            .then((r) => (r.data ?? []) as { id: number; subject_id: number | null; source?: string | null }[]),
        ),
      ),
      context.supabase.from("subjects").select("id,name").eq("qbank_id", qbankId),
    ]);
    const qsFlat = qsChunks.flat();
    const subjMap = new Map<number, string>(((subjRes.data ?? []) as { id: number; name: string }[]).map((s) => [s.id, s.name]));
    const qSubj = new Map<number, number | null>(qsFlat.map((q) => [q.id, q.subject_id]));
    const qSource = new Map<number, string>(qsFlat.map((q) => [q.id, (q.source ?? "main") as string]));
    const formatSource = (src: string) => {
      if (!src || src === "main") return "UWorld";
      if (src === "AMB_main") return "AMBOSS";
      if (src.startsWith("AMB_HY")) return "AMBOSS HY";
      if (src.startsWith("NBME")) return "NBME";
      if (/^SA\d+$/i.test(src)) return "UWSA";
      if (src.startsWith("CMS_")) return "CMS";
      return src;
    };
    return (tests ?? []).map((t) => {
      const ids = t.question_ids as number[];
      const subjIds = new Set<number>();
      const sourceLabels = new Set<string>();
      for (const id of ids) {
        const s = qSubj.get(id);
        if (s != null) subjIds.add(s);
        const src = qSource.get(id);
        if (src) sourceLabels.add(formatSource(src));
      }
      const subjectNames = Array.from(subjIds).map((id) => subjMap.get(id) ?? "").filter(Boolean);
      const sources = Array.from(sourceLabels);
      return { ...t, total: ids.length, subjectNames, sources };
    });
  });

export const deleteTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await supabase.from("attempts").delete().eq("user_id", userId).eq("test_id", data.testId);
    await supabase.from("tests").delete().eq("user_id", userId).eq("id", data.testId);
    return { ok: true };
  });

export const suspendTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number() }).parse(d))
  .handler(async ({ data, context }) => {
    await context.supabase.from("tests").update({ done: false }).eq("id", data.testId).eq("user_id", context.userId);
    return { ok: true };
  });

export const renameTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ testId: z.number(), name: z.string().trim().min(1).max(120) }).parse(d))
  .handler(async ({ data, context }) => {
    await context.supabase.from("tests").update({ name: data.name }).eq("id", data.testId).eq("user_id", context.userId);
    return { ok: true };
  });

export const listBookmarks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const qbankId = data.qbankId;
    const { data: bm } = await context.supabase.from("bookmarks").select("question_id,created_at").eq("user_id", context.userId).eq("qbank_id", qbankId).order("created_at", { ascending: false });
    const ids = (bm ?? []).map((b) => b.question_id);
    if (!ids.length) return [];
    const { data: qs } = await context.supabase.from("questions").select("id,title,subject_id,system_id").eq("qbank_id", qbankId).in("id", ids);
    return (bm ?? []).map((b) => ({ ...b, question: (qs ?? []).find((q) => q.id === b.question_id) }));
  });

export const searchQuestions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    query: z.string().default(""),
    qbankId: qb(),
    sourceFilter: z.enum(["qbanks", "uworld", "amboss", "amboss_hy"]).default("qbanks"),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const q = data.query.trim();
    if (!q) return { results: [], total: 0, truncated: false };
    const { supabase } = context;
    const qbankId = data.qbankId;
    const LIMIT = 200;

    const applySearchSource = (qbQuery: any) => {
      switch (data.sourceFilter) {
        case "uworld":
          return qbQuery.eq("source", "main");
        case "amboss":
          return qbQuery.eq("source", "AMB_main");
        case "amboss_hy":
          return qbQuery.like("source", "AMB_HY%");
        case "qbanks":
        default:
          return qbQuery.or("source.eq.main,source.eq.AMB_main,source.like.AMB_HY%");
      }
    };

    const idTokens = q.split(/[\s,]+/).map((s) => Number(s)).filter((n) => Number.isFinite(n) && n > 0);
    const isPureIds = idTokens.length > 0 && q.split(/[\s,]+/).every((s) => /^\d+$/.test(s.trim()) || s.trim() === "");

    let rows: any[] = [];
    if (isPureIds) {
      // ID lookups match BOTH direct numeric `questions.id` AND `title = "Question - <id>"`
      // restricted to UWorld & AMBOSS (excludes NBME / UWSA / CMS self-assessments).
      const sliceIds = idTokens.slice(0, LIMIT);
      const qDashTitles = sliceIds.map((n) => `Question - ${n}`);
      const cols = "id,title,question,explanation,correct_answer,subject_id,system_id,qbank_id,source,ppl_taken,corr_taken";
      const [{ data: byId }, { data: byTitle }] = await Promise.all([
        applySearchSource(supabase.from("questions").select(cols).eq("qbank_id", qbankId).in("id", sliceIds)),
        data.sourceFilter === "uworld"
          ? Promise.resolve({ data: [] as any[] })
          : applySearchSource(supabase.from("questions").select(cols).eq("qbank_id", qbankId).in("title", qDashTitles)),
      ]);
      const merged = new Map<string, any>();
      for (const row of [...(byId ?? []), ...(byTitle ?? [])]) {
        merged.set(`${row.qbank_id}:${row.id}`, row);
      }
      rows = Array.from(merged.values());
      if (rows.length === 0) {
        const [{ data: byId2 }, { data: byTitle2 }] = await Promise.all([
          applySearchSource(supabase.from("questions").select(cols).in("id", sliceIds)),
          data.sourceFilter === "uworld"
            ? Promise.resolve({ data: [] as any[] })
            : applySearchSource(supabase.from("questions").select(cols).in("title", qDashTitles)),
        ]);
        for (const row of [...(byId2 ?? []), ...(byTitle2 ?? [])]) {
          merged.set(`${row.qbank_id}:${row.id}`, row);
        }
        rows = Array.from(merged.values());
      }
    } else {
      const like = `%${q.replace(/[%_]/g, (m) => "\\" + m)}%`;
      // Quote the pattern so commas/parens in the query cannot break out of
      // the PostgREST `or=` filter expression and inject extra conditions.
      const quoted = `"${like.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      const base = supabase
        .from("questions")
        .select("id,title,question,explanation,correct_answer,subject_id,system_id,qbank_id,source,ppl_taken,corr_taken")
        .eq("qbank_id", qbankId)
        .or(`title.ilike.${quoted},question.ilike.${quoted}`)
        .limit(LIMIT * 2);
      const { data: r } = await base;
      rows = (r ?? []).filter((row: any) => {
        const src = String(row.source ?? "main");
        if (data.sourceFilter === "uworld") return src === "main";
        if (data.sourceFilter === "amboss") return src === "AMB_main";
        if (data.sourceFilter === "amboss_hy") return src.startsWith("AMB_HY");
        return src === "main" || src === "AMB_main" || src.startsWith("AMB_HY");
      });
    }
    const truncated = rows.length > LIMIT;
    rows = rows.slice(0, LIMIT);
    const ids = rows.map((r) => r.id);
    const qbankIds = Array.from(new Set(rows.map((r) => r.qbank_id as number))).filter((n) => n != null);
    const bankIdsForLookups = qbankIds.length ? qbankIds : [qbankId];
    const [{ data: answers }, { data: subjects }, { data: systems }, { data: bookmarks }] = await Promise.all([
      ids.length
        ? (async () => {
            const out: any[] = [];
            for (let i = 0; i < ids.length; i += 150) {
              const { data: chunk } = await supabase
                .from("answers")
                .select("qbank_id,question_id,answer_index,answer_text,correct_percentage")
                .in("qbank_id", bankIdsForLookups)
                .in("question_id", ids.slice(i, i + 150))
                .order("answer_index");
              if (chunk) out.push(...chunk);
            }
            return { data: out };
          })()
        : Promise.resolve({ data: [] as any[] }),
      supabase.from("subjects").select("id,name").in("qbank_id", bankIdsForLookups),
      supabase.from("systems").select("id,name").in("qbank_id", bankIdsForLookups),
      ids.length
        ? supabase.from("bookmarks").select("qbank_id,question_id").eq("user_id", context.userId).in("qbank_id", bankIdsForLookups).in("question_id", ids)
        : Promise.resolve({ data: [] as any[] }),
    ]);
    const subjMap: Record<number, string> = Object.fromEntries((subjects ?? []).map((s: any) => [s.id, s.name]));
    const sysMap: Record<number, string> = Object.fromEntries((systems ?? []).map((s: any) => [s.id, s.name]));
    const bmSet = new Set((bookmarks ?? []).map((b: any) => `${b.qbank_id}:${b.question_id}`));
    const ansByQ: Record<string, { answer_index: number; answer_text: string; correct_percentage: number | null }[]> = {};
    for (const a of answers ?? []) {
      const key = `${a.qbank_id}:${a.question_id}`;
      (ansByQ[key] ??= []).push({
        answer_index: a.answer_index,
        answer_text: a.answer_text,
        correct_percentage: a.correct_percentage ?? null,
      });
    }
    const formatSource = (src: string | null | undefined) => {
      const s = (src ?? "main").trim();
      if (!s || s === "main") return "UWorld";
      if (s === "AMB_main") return "AMBOSS";
      if (s.startsWith("AMB_HY")) return "AMBOSS HY";
      if (/^NBME(\d+)$/i.test(s)) return s.replace(/^NBME(\d+)$/i, "NBME $1");
      if (/^SA(\d+)$/i.test(s)) return s.replace(/^SA(\d+)$/i, "UWSA $1");
      if (s.startsWith("CMS_")) return s.replace(/^CMS_/i, "CMS ");
      return s;
    };
    const results = rows.map((r) => ({
      id: r.id as number,
      qbankId: (r.qbank_id ?? qbankId) as number,
      source: formatSource(r.source),
      title: r.title as string,
      question: r.question as string,
      explanation: (r.explanation ?? "") as string,
      correctAnswer: r.correct_answer as number,
      pplTaken: (r.ppl_taken ?? null) as number | null,
      corrTaken: (r.corr_taken ?? null) as number | null,
      isBookmarked: bmSet.has(`${r.qbank_id ?? qbankId}:${r.id}`),
      subject: r.subject_id != null ? subjMap[r.subject_id] ?? "" : "",
      system: r.system_id != null ? sysMap[r.system_id] ?? "" : "",
      answers: ansByQ[`${r.qbank_id ?? qbankId}:${r.id}`] ?? [],
    }));
    return { results, total: results.length, truncated };
  });

// ==================== Self Assessments ====================
const BLOCK_SIZE = 20;

export const listAssessmentBlocks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), source: z.string().min(1) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const rows = await fetchAllQuestionRows(supabase, "id", { qbankId: data.qbankId, sources: [data.source] });
    const ids = rows.map((r) => r.id as number).sort((a, b) => a - b);
    const blocks: { blockIndex: number; questionIds: number[] }[] = [];
    for (let i = 0; i < ids.length; i += BLOCK_SIZE) {
      blocks.push({ blockIndex: blocks.length + 1, questionIds: ids.slice(i, i + BLOCK_SIZE) });
    }
    const namePrefix = `${data.source} Block #`;
    const { data: tests } = await supabase
      .from("tests")
      .select("id,name,done,right_count,wrong_count,current_index,created_at,question_ids")
      .eq("user_id", userId)
      .eq("qbank_id", data.qbankId)
      .like("name", `${namePrefix}%`)
      .order("created_at", { ascending: false });
    const byBlock = new Map<number, any>();
    for (const t of tests ?? []) {
      const m = (t.name ?? "").match(/#(\d+)$/);
      if (!m) continue;
      const b = parseInt(m[1], 10);
      if (!byBlock.has(b)) byBlock.set(b, t);
    }
    const doneTestIds = Array.from(byBlock.values())
      .filter((t) => !!t.done)
      .map((t) => t.id as number);
    const overtimeByTest = new Map<number, { solved: number; right: number }>();
    if (doneTestIds.length > 0) {
      const { data: otRows } = await supabase
        .from("attempts")
        .select("test_id,is_correct,selected_answer,time_seconds")
        .eq("user_id", userId)
        .in("test_id", doneTestIds)
        .lt("time_seconds", 0);
      for (const r of otRows ?? []) {
        if (r.selected_answer == null || r.test_id == null) continue;
        const cur = overtimeByTest.get(r.test_id) ?? { solved: 0, right: 0 };
        cur.solved += 1;
        if (r.is_correct) cur.right += 1;
        overtimeByTest.set(r.test_id, cur);
      }
    }
    return blocks.map((b) => {
      const t = byBlock.get(b.blockIndex);
      if (!t) return { ...b, test: null };
      const total = b.questionIds.length;
      const right = (t.right_count ?? 0) as number;
      const wrong = (t.wrong_count ?? 0) as number;
      const timedOmitted = t.done ? Math.max(0, total - right - wrong) : 0;
      const ot = overtimeByTest.get(t.id as number) ?? { solved: 0, right: 0 };
      const remainingOmitted = t.done ? Math.max(0, timedOmitted - ot.solved) : 0;
      return {
        ...b,
        test: {
          id: t.id as number,
          done: !!t.done,
          right,
          wrong,
          timedOmitted,
          overtimeSolved: ot.solved,
          overtimeRight: ot.right,
          remainingOmitted,
          createdAt: t.created_at as string,
        },
      };
    });
  });

export const startAssessmentBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), source: z.string().min(1), blockIndex: z.number().int().positive() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertQbankAccess(supabase, userId, data.qbankId);
    const name = `${data.source} Block #${data.blockIndex}`;
    const { data: existing } = await supabase
      .from("tests")
      .select("id,done")
      .eq("user_id", userId)
      .eq("qbank_id", data.qbankId)
      .eq("name", name)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing && !existing.done) return { id: existing.id as number };
    if (existing && existing.done) return { id: existing.id as number, review: true };

    const rows = await fetchAllQuestionRows(supabase, "id", { qbankId: data.qbankId, sources: [data.source] });
    const ids = rows.map((r) => r.id as number).sort((a, b) => a - b);
    const start = (data.blockIndex - 1) * BLOCK_SIZE;
    const slice = ids.slice(start, start + BLOCK_SIZE);
    if (!slice.length) throw new Error("Block is empty");
    const { data: inserted, error } = await supabase
      .from("tests")
      .insert({ user_id: userId, qbank_id: data.qbankId, question_ids: slice, mode: "test", timed: true, name })
      .select("id")
      .single();
    if (error) throw error;
    return { id: inserted.id as number };
  });

export const resetAssessment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb(), source: z.string().min(1) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const namePrefix = `${data.source} Block #`;
    const { data: tests } = await supabase
      .from("tests").select("id,question_ids")
      .eq("user_id", userId).eq("qbank_id", data.qbankId).like("name", `${namePrefix}%`);
    const { data: srcQs } = await supabase
      .from("questions").select("id")
      .eq("qbank_id", data.qbankId).eq("source", data.source);
    const testIds = (tests ?? []).map((t: any) => t.id);
    const qIds = Array.from(
      new Set([
        ...(tests ?? []).flatMap((t: any) => t.question_ids ?? []),
        ...(srcQs ?? []).map((q: any) => q.id),
      ]),
    ) as number[];
    if (qIds.length) {
      await Promise.all([
        supabase.from("attempts").delete().eq("user_id", userId).eq("qbank_id", data.qbankId).in("question_id", qIds),
        (supabase as any)
          .from("question_highlights")
          .delete()
          .eq("user_id", userId)
          .eq("qbank_id", data.qbankId)
          .in("question_id", qIds)
          .then(() => null)
          .catch(() => null),
      ]);
    }
    if (testIds.length) {
      await supabase.from("tests").delete().in("id", testIds);
    }
    return { ok: true, deleted: testIds.length, questionIds: qIds };
  });

export const RESET_LIMIT_PER_QBANK = 5;
export const ADMIN_RESET_LIMIT_PER_QBANK = 999;

async function getResetLimitForUser(supabase: any, userId: string): Promise<{ limit: number; isAdmin: boolean }> {
  const { data: role } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  const isAdmin = Boolean(role);
  return { limit: isAdmin ? ADMIN_RESET_LIMIT_PER_QBANK : RESET_LIMIT_PER_QBANK, isAdmin };
}

export const getResetInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const [{ count }, { limit, isAdmin }] = await Promise.all([
      supabase
        .from("qbank_resets")
        .select("*", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("qbank_id", data.qbankId),
      getResetLimitForUser(supabase, userId),
    ]);
    const used = count ?? 0;
    return { used, limit, remaining: Math.max(0, limit - used), isAdmin };
  });

export const resetQbank = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ qbankId: qb() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { qbankId } = data;
    const [{ count }, { limit, isAdmin }] = await Promise.all([
      supabase
        .from("qbank_resets")
        .select("*", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("qbank_id", qbankId),
      getResetLimitForUser(supabase, userId),
    ]);
    const used = count ?? 0;
    if (!isAdmin && used >= limit) {
      throw new Error(`Reset limit reached. You have used all ${limit} resets for this course.`);
    }
    const [attempts, tests, bookmarks] = await Promise.all([
      supabase.from("attempts").delete().eq("user_id", userId).eq("qbank_id", qbankId),
      supabase.from("tests").delete().eq("user_id", userId).eq("qbank_id", qbankId),
      supabase.from("bookmarks").delete().eq("user_id", userId).eq("qbank_id", qbankId),
      (supabase as any)
        .from("question_highlights")
        .delete()
        .eq("user_id", userId)
        .eq("qbank_id", qbankId)
        .then(() => null)
        .catch(() => null),
    ]);
    const err = attempts.error || tests.error || bookmarks.error;
    if (err) throw err;
    const { error: logErr } = await supabase.from("qbank_resets").insert({ user_id: userId, qbank_id: qbankId });
    if (logErr) throw logErr;
    const remaining = Math.max(0, limit - (used + 1));
    return { ok: true, used: used + 1, limit, remaining, isAdmin };
  });

export const getQbankSourceCounts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Record<string, number>> => {
    const { data, error } = await (context.supabase as any).rpc("get_qbank_source_counts");
    if (error) return {};
    const out: Record<string, number> = {};
    for (const r of (data ?? []) as { qbank_id: number; source: string; total: number }[]) {
      out[`${r.qbank_id}:${r.source}`] = Number(r.total ?? 0);
    }
    return out;
  });

