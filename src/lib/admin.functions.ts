import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { normalizeQbankAccess } from "@/lib/entitlements.functions";
import { internalError } from "./errors";

async function assertAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (error) throw internalError(error);
  if (!data) throw new Error("Forbidden");
}

export const isCurrentUserAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    return { admin: Boolean(data) };
  });

export type AdminAnalytics = {
  kpis: {
    totalUsers: number;
    signups7d: number;
    signups30d: number;
    activeTrials: number;
    paid: number;
    expired: number;
    conversionRate: number; // paid / (paid + expired)
    attempts7d: number;
    tests7d: number;
  };
  signupsByDay: { day: string; count: number }[];
  attemptsByDay: { day: string; step1: number; step2: number; step3: number }[];
  qbankAccess: { qbank: string; trial: number; paid: number }[];
  countries: { country: string; count: number }[];
};

export const getAdminAnalytics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminAnalytics> => {
    const { supabase, userId } = context;
    await assertAdmin(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const now = Date.now();
    const d7 = new Date(now - 7 * 86_400_000).toISOString();
    const d30 = new Date(now - 30 * 86_400_000).toISOString();

    // --- profiles / signups ---
    const { data: profiles } = await supabaseAdmin
      .from("profiles")
      .select("id, created_at, country")
      .order("created_at", { ascending: false })
      .limit(50000);
    const profs = profiles ?? [];

    const signupsByDayMap = new Map<string, number>();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
      signupsByDayMap.set(d, 0);
    }
    let signups7d = 0;
    let signups30d = 0;
    for (const p of profs) {
      const iso = new Date(p.created_at as string).toISOString();
      if (iso >= d7) signups7d++;
      if (iso >= d30) {
        signups30d++;
        const day = iso.slice(0, 10);
        if (signupsByDayMap.has(day)) signupsByDayMap.set(day, (signupsByDayMap.get(day) ?? 0) + 1);
      }
    }
    const signupsByDay = Array.from(signupsByDayMap.entries()).map(([day, count]) => ({ day, count }));

    // --- entitlements ---
    const { data: ents } = await supabaseAdmin
      .from("user_entitlements")
      .select("user_id, plan, trial_ends_at, paid_until, qbank_access")
      .limit(50000);
    const rows = ents ?? [];
    let activeTrials = 0;
    let paid = 0;
    let expired = 0;
    const qbankMap: Record<string, { trial: number; paid: number }> = {
      "USMLE Step 1": { trial: 0, paid: 0 },
      "USMLE Step 2 CK": { trial: 0, paid: 0 },
      "USMLE Step 3": { trial: 0, paid: 0 },
    };
    const slugToLabel: Record<string, string> = {
      step1: "USMLE Step 1",
      step2: "USMLE Step 2 CK",
      step2ck: "USMLE Step 2 CK",
      step3: "USMLE Step 3",
    };
    for (const r of rows) {
      const isPaid = r.plan === "paid" && (!r.paid_until || new Date(r.paid_until as string).getTime() > now);
      const isTrial =
        r.plan === "trial" && r.trial_ends_at && new Date(r.trial_ends_at as string).getTime() > now;
      if (isPaid) paid++;
      else if (isTrial) activeTrials++;
      else expired++;

      const access = (r.qbank_access as string[] | null) ?? [];
      for (const slug of access) {
        const label = slugToLabel[slug] ?? slug;
        if (!qbankMap[label]) qbankMap[label] = { trial: 0, paid: 0 };
        if (isPaid) qbankMap[label].paid++;
        else if (isTrial) qbankMap[label].trial++;
      }
    }
    const qbankAccess = Object.entries(qbankMap).map(([qbank, v]) => ({ qbank, ...v }));

    // --- attempts / tests (paginated past PostgREST's 1,000-row cap) ---
    const at: { qbank_id: number; created_at: string }[] = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: batch } = await supabaseAdmin
        .from("attempts")
        .select("qbank_id, created_at")
        .gte("created_at", d30)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      const rows = (batch ?? []) as { qbank_id: number; created_at: string }[];
      at.push(...rows);
      if (rows.length < PAGE || at.length >= 50000) break;
    }
    const qbankNameById: Record<number, "step1" | "step2" | "step3"> = { 1: "step2", 2: "step1", 3: "step3" };
    const attemptsMap = new Map<string, { step1: number; step2: number; step3: number }>();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
      attemptsMap.set(d, { step1: 0, step2: 0, step3: 0 });
    }
    let attempts7d = 0;
    for (const a of at) {
      const iso = new Date(a.created_at as string).toISOString();
      if (iso >= d7) attempts7d++;
      const day = iso.slice(0, 10);
      const bucket = attemptsMap.get(day);
      if (!bucket) continue;
      const key = qbankNameById[a.qbank_id as number];
      if (key) bucket[key]++;
    }
    const attemptsByDay = Array.from(attemptsMap.entries()).map(([day, v]) => ({ day, ...v }));

    const { count: tests7d } = await supabaseAdmin
      .from("tests")
      .select("id", { count: "exact", head: true })
      .gte("created_at", d7);

    // --- countries ---
    const countryMap = new Map<string, number>();
    for (const p of profs) {
      const c = (p.country as string | null)?.trim() || "Unknown";
      countryMap.set(c, (countryMap.get(c) ?? 0) + 1);
    }
    const countries = Array.from(countryMap.entries())
      .map(([country, count]) => ({ country, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const conversionRate = paid + expired > 0 ? paid / (paid + expired) : 0;

    return {
      kpis: {
        totalUsers: profs.length,
        signups7d,
        signups30d,
        activeTrials,
        paid,
        expired,
        conversionRate,
        attempts7d,
        tests7d: tests7d ?? 0,
      },
      signupsByDay,
      attemptsByDay,
      qbankAccess,
      countries,
    };
  });

// ============================================================================
// User management
// ============================================================================

export type AdminUserRow = {
  id: string;
  email: string | null;
  display_name: string | null;
  full_name: string | null;
  country: string | null;
  target_exam: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  plan: string | null;
  trial_ends_at: string | null;
  paid_until: string | null;
  qbank_access: string[];
  is_admin: boolean;
  attempts_count: number;
  tests_count: number;
};

async function purgeUserDataAndAuth(supabaseAdmin: any, targetUserId: string) {
  // Most user tables (attempts, tests, bookmarks, flashcards, profiles, user_roles, etc.)
  // have ON DELETE CASCADE from auth.users. Only delete non-FK helper tables first to stay
  // well within Cloudflare Workers' subrequest limit.
  await Promise.all([
    supabaseAdmin.from("question_highlights").delete().eq("user_id", targetUserId),
    supabaseAdmin.from("library_user_data").delete().eq("user_id", targetUserId),
    supabaseAdmin.from("flashcard_reviews").delete().eq("user_id", targetUserId),
    supabaseAdmin.from("flashcard_decks").delete().eq("user_id", targetUserId),
  ]);
  const { error } = await supabaseAdmin.auth.admin.deleteUser(targetUserId);
  if (error) throw new Error(error.message || "Failed to delete user");
}

export const listUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { search?: string; limit?: number; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: AdminUserRow[]; total: number }> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 50, 1), 200);
    const offset = Math.max(data.offset ?? 0, 0);
    const search = (data.search ?? "").trim().toLowerCase();

    // Pull auth users via admin API (paged). For search we filter after.
    const { data: authList, error: authErr } = await supabaseAdmin.auth.admin.listUsers({
      page: Math.floor(offset / limit) + 1,
      perPage: search ? 1000 : limit,
    });
    if (authErr) throw new Error(authErr.message);
    let users = authList?.users ?? [];
    if (search) {
      users = users.filter((u) => (u.email ?? "").toLowerCase().includes(search));
      users = users.slice(offset % 1000, (offset % 1000) + limit);
    }
    const ids = users.map((u) => u.id);
    if (ids.length === 0) return { rows: [], total: authList?.total ?? 0 };

    const [{ data: profs }, { data: ents }, { data: roles }, { data: attemptsRows }, { data: testsRows }] = await Promise.all([
      supabaseAdmin.from("profiles").select("id, display_name, full_name, country, target_exam, created_at").in("id", ids),
      supabaseAdmin.from("user_entitlements").select("user_id, plan, trial_ends_at, paid_until, qbank_access").in("user_id", ids),
      supabaseAdmin.from("user_roles").select("user_id, role").in("user_id", ids).eq("role", "admin"),
      supabaseAdmin.from("attempts").select("user_id").in("user_id", ids).limit(100000),
      supabaseAdmin.from("tests").select("user_id").in("user_id", ids).limit(50000),
    ]);

    const profMap = new Map((profs ?? []).map((p) => [p.id, p]));
    const entMap = new Map((ents ?? []).map((e) => [e.user_id, e]));
    const adminSet = new Set((roles ?? []).map((r) => r.user_id));
    const attemptsMap = new Map<string, number>();
    for (const r of attemptsRows ?? []) {
      const uid = r.user_id as string;
      attemptsMap.set(uid, (attemptsMap.get(uid) ?? 0) + 1);
    }
    const testsMap = new Map<string, number>();
    for (const r of testsRows ?? []) {
      const uid = r.user_id as string;
      testsMap.set(uid, (testsMap.get(uid) ?? 0) + 1);
    }

    const rows: AdminUserRow[] = users.map((u) => {
      const p = profMap.get(u.id);
      const e = entMap.get(u.id);
      return {
        id: u.id,
        email: u.email ?? null,
        display_name: p?.display_name ?? null,
        full_name: p?.full_name ?? null,
        country: p?.country ?? null,
        target_exam: p?.target_exam ?? null,
        created_at: (p?.created_at as string) ?? u.created_at,
        last_sign_in_at: u.last_sign_in_at ?? null,
        plan: e?.plan ?? null,
        trial_ends_at: (e?.trial_ends_at as string) ?? null,
        paid_until: (e?.paid_until as string) ?? null,
        qbank_access: normalizeQbankAccess(e?.qbank_access as string[] | null),
        is_admin: adminSet.has(u.id),
        attempts_count: attemptsMap.get(u.id) ?? 0,
        tests_count: testsMap.get(u.id) ?? 0,
      };
    });

    // Sort admins first, then newest users
    rows.sort((a, b) => {
      if (a.is_admin !== b.is_admin) return a.is_admin ? -1 : 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    return { rows, total: authList?.total ?? rows.length };
  });

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    if (data.userId === context.userId) throw new Error("Cannot delete yourself");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roleRow } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", data.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (roleRow) throw new Error("Cannot delete an admin account — remove admin role first.");
    await purgeUserDataAndAuth(supabaseAdmin, data.userId);
    return { ok: true };
  });

export const deleteAllNonAdminUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: adminRoles, error: roleErr } = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .eq("role", "admin");
    if (roleErr) throw internalError(roleErr);
    const adminIds = new Set<string>((adminRoles ?? []).map((r) => r.user_id as string));
    adminIds.add(context.userId);

    const { data: authList, error: authErr } = await supabaseAdmin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (authErr) throw new Error(authErr.message);

    const targets = (authList?.users ?? []).filter((u) => !adminIds.has(u.id));
    if (targets.length === 0) {
      return { ok: true, deletedCount: 0, keptAdmins: adminIds.size };
    }
    const targetIds = targets.map((u) => u.id);

    // Batch-clean non-FK helper tables in 4 single calls (all other tables ON DELETE CASCADE from auth.users)
    await Promise.all([
      (supabaseAdmin as any).from("question_highlights").delete().in("user_id", targetIds),
      (supabaseAdmin as any).from("library_user_data").delete().in("user_id", targetIds),
      supabaseAdmin.from("flashcard_reviews").delete().in("user_id", targetIds),
      supabaseAdmin.from("flashcard_decks").delete().in("user_id", targetIds),
    ]);

    let deletedCount = 0;
    const failed: string[] = [];
    for (const u of targets) {
      const { error } = await supabaseAdmin.auth.admin.deleteUser(u.id);
      if (error) failed.push(`${u.email ?? u.id}: ${error.message}`);
      else deletedCount++;
    }
    if (failed.length && deletedCount === 0) {
      throw new Error(failed[0]);
    }
    return { ok: true, deletedCount, keptAdmins: adminIds.size };
  });

export const createUserByAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    email: string;
    password: string;
    full_name?: string;
    plan: "trial" | "paid" | "expired";
    qbank_access: string[];
    is_admin?: boolean;
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const email = data.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required");
    if (!data.password || data.password.length < 8) throw new Error("Password must be at least 8 characters");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const fullName = data.full_name?.trim() || email.split("@")[0];
    const displayName = fullName.split(" ")[0] || fullName;

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: data.password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        display_name: displayName,
      },
    });
    if (createErr || !created.user) throw new Error(createErr?.message ?? "Failed to create user");
    const uid = created.user.id;

    await supabaseAdmin.from("profiles").upsert({
      id: uid,
      full_name: fullName,
      display_name: displayName,
    }, { onConflict: "id" });

    const now = new Date();
    const paidUntil = data.plan === "paid" ? new Date(now.getTime() + 365 * 86_400_000).toISOString() : null;
    const trialEnds = data.plan === "trial" ? new Date(now.getTime() + 14 * 86_400_000).toISOString() : null;

    await supabaseAdmin.from("user_entitlements").upsert({
      user_id: uid,
      plan: data.plan,
      paid_until: paidUntil,
      trial_ends_at: trialEnds ?? undefined,
      qbank_access: normalizeQbankAccess(data.qbank_access),
    }, { onConflict: "user_id" });

    await supabaseAdmin.from("user_roles").upsert(
      { user_id: uid, role: data.is_admin ? "admin" : "user" },
      { onConflict: "user_id,role" },
    );

    return { ok: true, id: uid, email };
  });

export const updateEntitlement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    userId: string;
    plan: "trial" | "paid" | "expired";
    trial_ends_at?: string | null;
    paid_until?: string | null;
    qbank_access?: string[];
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: Record<string, unknown> = { plan: data.plan };
    if (data.trial_ends_at !== undefined) patch.trial_ends_at = data.trial_ends_at;
    if (data.paid_until !== undefined) patch.paid_until = data.paid_until;
    if (data.qbank_access !== undefined) patch.qbank_access = normalizeQbankAccess(data.qbank_access);
    const { error } = await supabaseAdmin
      .from("user_entitlements")
      .upsert({ user_id: data.userId, ...patch }, { onConflict: "user_id" });
    if (error) throw internalError(error);
    return { ok: true };
  });

export const setAdminRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string; admin: boolean }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    if (data.userId === context.userId && !data.admin) throw new Error("Cannot demote yourself");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.admin) {
      const { error } = await supabaseAdmin.from("user_roles").upsert({ user_id: data.userId, role: "admin" }, { onConflict: "user_id,role" });
      if (error) throw internalError(error);
    } else {
      const { data: accessRow } = await supabaseAdmin
        .from("admin_access")
        .select("is_super")
        .eq("user_id", data.userId)
        .maybeSingle();
      if (accessRow?.is_super) {
        throw new Error("Super admin accounts are protected and cannot be demoted.");
      }
      const { error } = await supabaseAdmin.from("user_roles").delete().eq("user_id", data.userId).eq("role", "admin");
      if (error) throw internalError(error);
    }
    return { ok: true };
  });

// ============================================================================
// Feedback management
// ============================================================================

export type AdminFeedbackRow = {
  id: string;
  user_id: string;
  email: string | null;
  qbank_id: number | null;
  question_id: number | null;
  message: string;
  is_technical: boolean;
  created_at: string;
};

export const listFeedback = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { limit?: number; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: AdminFeedbackRow[] }> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 100, 1), 500);
    const offset = Math.max(data.offset ?? 0, 0);
    const { data: fb, error } = await supabaseAdmin
      .from("feedback")
      .select("id, user_id, qbank_id, question_id, message, is_technical, created_at")
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) throw internalError(error);
    const ids = Array.from(new Set((fb ?? []).map((f) => f.user_id)));
    const emailMap = new Map<string, string | null>();
    for (const uid of ids) {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(uid);
      emailMap.set(uid, u?.user?.email ?? null);
    }
    return {
      rows: (fb ?? []).map((f) => ({
        id: f.id as string,
        user_id: f.user_id as string,
        email: emailMap.get(f.user_id as string) ?? null,
        qbank_id: f.qbank_id as number | null,
        question_id: f.question_id as number | null,
        message: f.message as string,
        is_technical: f.is_technical as boolean,
        created_at: f.created_at as string,
      })),
    };
  });

export const deleteFeedback = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("feedback").delete().eq("id", data.id);
    if (error) throw internalError(error);
    return { ok: true };
  });

// ============================================================================
// Question management (edit / delete)
// ============================================================================

export type AdminQuestion = {
  id: number;
  qbank_id: number;
  title: string | null;
  question: string;
  explanation: string | null;
  correct_answer: number | null;
};

export const getQuestionForAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; id: number }) => d)
  .handler(async ({ context, data }): Promise<AdminQuestion | null> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: q, error } = await supabaseAdmin
      .from("questions")
      .select("id, qbank_id, title, question, explanation, correct_answer")
      .eq("qbank_id", data.qbank_id)
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw internalError(error);
    return (q as AdminQuestion) ?? null;
  });

export const updateQuestion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    qbank_id: number;
    id: number;
    title?: string | null;
    question?: string;
    explanation?: string | null;
    correct_answer?: number | null;
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: {
      title?: string | null;
      question?: string;
      explanation?: string | null;
      correct_answer?: number | null;
    } = {};
    if (data.title !== undefined) patch.title = data.title;
    if (data.question !== undefined) patch.question = data.question;
    if (data.explanation !== undefined) patch.explanation = data.explanation;
    if (data.correct_answer !== undefined) patch.correct_answer = data.correct_answer;
    const { error } = await supabaseAdmin
      .from("questions")
      .update(patch)
      .eq("qbank_id", data.qbank_id)
      .eq("id", data.id);
    if (error) throw internalError(error);
    return { ok: true };
  });

// ============================================================================
// Content Inventory, Data Health Audit & Personal Study Backup
// ============================================================================

export type ContentInventory = {
  qbanks: { id: number; slug: string; name: string; totalQuestions: number }[];
  step2Sources: { label: string; key: string; count: number }[];
  uworldLibraryDocs: number;
  ambossLibraryDocs: number;
  mediaFiles: number;
  totalAttempts: number;
  totalTests: number;
  totalBookmarks: number;
  totalFlashcards: number;
};

export const getContentInventory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ContentInventory> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [
      { data: qbRows },
      { count: uwLibCount },
      { count: ambLibCount },
      { count: mediaCount },
      { count: attemptsCount },
      { count: testsCount },
      { count: bookmarksCount },
      { count: flashcardsCount },
      { count: s2Uw },
      { count: s2AmbMain },
      { count: s2AmbHy },
      { count: s2Nbme },
      { count: s2Uwsa },
      { count: s2Cms },
    ] = await Promise.all([
      supabaseAdmin.from("qbanks").select("id, slug, name").order("id"),
      supabaseAdmin.from("library_docs").select("id", { count: "exact", head: true }),
      (supabaseAdmin as any).from("amboss_library_docs").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("qbank_media").select("name", { count: "exact", head: true }),
      supabaseAdmin.from("attempts").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("tests").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("bookmarks").select("question_id", { count: "exact", head: true }),
      supabaseAdmin.from("flashcards").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).eq("source", "main"),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).eq("source", "AMB_main"),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).like("source", "AMB_HY_%"),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).like("source", "NBME%"),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).like("source", "SA%"),
      supabaseAdmin.from("questions").select("id", { count: "exact", head: true }).eq("qbank_id", 1).like("source", "CMS_%"),
    ]);

    const qbanks = await Promise.all(
      (qbRows ?? []).map(async (q) => {
        const { count } = await supabaseAdmin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("qbank_id", q.id);
        return {
          id: q.id as number,
          slug: q.slug as string,
          name: q.name as string,
          totalQuestions: count ?? 0,
        };
      }),
    );

    return {
      qbanks,
      step2Sources: [
        { label: "UWorld Main", key: "main", count: s2Uw ?? 0 },
        { label: "AMBOSS Main", key: "AMB_main", count: s2AmbMain ?? 0 },
        { label: "AMBOSS High-Yield", key: "AMB_HY", count: s2AmbHy ?? 0 },
        { label: "NBME Self-Assessments", key: "NBME", count: s2Nbme ?? 0 },
        { label: "UWSA Self-Assessments", key: "SA", count: s2Uwsa ?? 0 },
        { label: "CMS Forms", key: "CMS", count: s2Cms ?? 0 },
      ],
      uworldLibraryDocs: uwLibCount ?? 0,
      ambossLibraryDocs: ambLibCount ?? 0,
      mediaFiles: mediaCount ?? 0,
      totalAttempts: attemptsCount ?? 0,
      totalTests: testsCount ?? 0,
      totalBookmarks: bookmarksCount ?? 0,
      totalFlashcards: flashcardsCount ?? 0,
    };
  });

export type HealthAuditIssue = {
  id: number;
  source: string;
  detail: string;
};

export type ContentHealthAudit = {
  qbank_id: number;
  scanned: number;
  missingExplanation: HealthAuditIssue[];
  missingCorrectAnswer: HealthAuditIssue[];
  missingStem: HealthAuditIssue[];
  missingMedia: HealthAuditIssue[];
  counts: {
    missingExplanation: number;
    missingCorrectAnswer: number;
    missingStem: number;
    missingMedia: number;
  };
};

export const runContentHealthAudit = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number }) => d)
  .handler(async ({ context, data }): Promise<ContentHealthAudit> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Load known media names across all qbanks (paginated) because /api/media/* resolves shared root AMBOSS media across Steps 1/2/3
    const mediaSet = new Set<string>();
    for (let from = 0; from < 50000; from += 1000) {
      const { data: mRows } = await supabaseAdmin
        .from("qbank_media")
        .select("name")
        .range(from, from + 999);
      if (!mRows || mRows.length === 0) break;
      for (const r of mRows) {
        const clean = String(r.name ?? "").replace(/^.*\//, "").toLowerCase();
        if (clean) mediaSet.add(clean);
      }
      if (mRows.length < 1000) break;
    }

    const missingExplanation: HealthAuditIssue[] = [];
    const missingCorrectAnswer: HealthAuditIssue[] = [];
    const missingStem: HealthAuditIssue[] = [];
    const missingMedia: HealthAuditIssue[] = [];
    const counts = { missingExplanation: 0, missingCorrectAnswer: 0, missingStem: 0, missingMedia: 0 };
    let scanned = 0;

    for (let from = 0; from < 25000; from += 1000) {
      const { data: qRows, error } = await supabaseAdmin
        .from("questions")
        .select("id, source, question, explanation, correct_answer, media_name, other_medias")
        .eq("qbank_id", data.qbank_id)
        .order("id")
        .range(from, from + 999);
      if (error) throw internalError(error);
      if (!qRows || qRows.length === 0) break;

      for (const q of qRows) {
        scanned++;
        const qid = q.id as number;
        const src = (q.source as string) ?? "main";
        if (!q.question || !(q.question as string).trim()) {
          counts.missingStem++;
          if (missingStem.length < 50) missingStem.push({ id: qid, source: src, detail: "Empty question stem" });
        }
        if (!q.explanation || !(q.explanation as string).trim()) {
          counts.missingExplanation++;
          if (missingExplanation.length < 50) missingExplanation.push({ id: qid, source: src, detail: "Missing explanation" });
        }
        if (q.correct_answer === null || q.correct_answer === undefined) {
          counts.missingCorrectAnswer++;
          if (missingCorrectAnswer.length < 50) missingCorrectAnswer.push({ id: qid, source: src, detail: "No correct answer set" });
        }
        const refs: string[] = [];
        for (const field of [q.media_name, q.other_medias]) {
          if (field) {
            for (const part of String(field).split(/[;,|\n\r\t]+/)) {
              const p = part.trim();
              if (p) refs.push(p);
            }
          }
        }
        for (const ref of refs) {
          const leaf = ref.replace(/^.*\//, "").toLowerCase();
          if (!ref.startsWith("http") && !mediaSet.has(leaf)) {
            counts.missingMedia++;
            if (missingMedia.length < 50) missingMedia.push({ id: qid, source: src, detail: `Missing file: ${ref}` });
          }
        }
      }
      if (qRows.length < 1000) break;
    }

    return {
      qbank_id: data.qbank_id,
      scanned,
      missingExplanation,
      missingCorrectAnswer,
      missingStem,
      missingMedia,
      counts,
    };
  });

export const exportMyStudyBackup = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const uid = context.userId;

    const [
      { data: profile },
      { data: tests },
      { data: attempts },
      { data: bookmarks },
      { data: notes },
      { data: highlights },
      { data: decks },
      { data: flashcards },
      { data: libraryData },
    ] = await Promise.all([
      supabaseAdmin.from("profiles").select("*").eq("id", uid).maybeSingle(),
      supabaseAdmin.from("tests").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(5000),
      supabaseAdmin.from("attempts").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(50000),
      supabaseAdmin.from("bookmarks").select("*").eq("user_id", uid).limit(10000),
      supabaseAdmin.from("question_notes").select("*").eq("user_id", uid).limit(10000),
      (supabaseAdmin as any).from("question_highlights").select("*").eq("user_id", uid).limit(10000),
      supabaseAdmin.from("flashcard_decks").select("*").eq("user_id", uid).limit(1000),
      supabaseAdmin.from("flashcards").select("*").eq("user_id", uid).limit(10000),
      (supabaseAdmin as any).from("library_user_data").select("*").eq("user_id", uid).limit(10000),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      userId: uid,
      counts: {
        tests: tests?.length ?? 0,
        attempts: attempts?.length ?? 0,
        bookmarks: bookmarks?.length ?? 0,
        notes: notes?.length ?? 0,
        highlights: highlights?.length ?? 0,
        decks: decks?.length ?? 0,
        flashcards: flashcards?.length ?? 0,
        libraryData: libraryData?.length ?? 0,
      },
      data: {
        profile,
        tests: tests ?? [],
        attempts: attempts ?? [],
        bookmarks: bookmarks ?? [],
        notes: notes ?? [],
        highlights: highlights ?? [],
        decks: decks ?? [],
        flashcards: flashcards ?? [],
        libraryData: libraryData ?? [],
      },
    };
  });

// ============================================================================
// Import Solved QBank History (batched for Cloudflare Workers limits)
// ============================================================================

export const importSolvedHistoryBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      targetUserId: string;
      qbankId: number;
      clearExisting?: boolean;
      tests?: {
        key: string;
        name: string;
        mode: string;
        timed: boolean;
        question_ids: number[];
        right_count: number;
        wrong_count: number;
        created_at: string;
      }[];
      attempts?: {
        question_id: number;
        selected_answer: number | null;
        is_correct: boolean | null;
        time_seconds: number | null;
        test_id: number | null;
        created_at: string;
      }[];
      bookmarks?: number[];
      notes?: { question_id: number; content: string }[];
    }) => d,
  )
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const uid = data.targetUserId;
    const qbid = data.qbankId;

    if (data.clearExisting) {
      await Promise.all([
        supabaseAdmin.from("attempts").delete().eq("user_id", uid).eq("qbank_id", qbid),
        supabaseAdmin.from("tests").delete().eq("user_id", uid).eq("qbank_id", qbid),
        supabaseAdmin.from("bookmarks").delete().eq("user_id", uid).eq("qbank_id", qbid),
        supabaseAdmin.from("question_notes").delete().eq("user_id", uid).eq("qbank_id", qbid),
      ]);
    }

    // Validate question IDs referenced in this batch so missing IDs are cleanly skipped
    const candidateIds = new Set<number>();
    for (const t of data.tests ?? []) for (const qid of t.question_ids) candidateIds.add(qid);
    for (const a of data.attempts ?? []) candidateIds.add(a.question_id);
    for (const qid of data.bookmarks ?? []) candidateIds.add(qid);
    for (const n of data.notes ?? []) candidateIds.add(n.question_id);

    const validIds = new Set<number>();
    const allCandidateArr = Array.from(candidateIds);
    for (let i = 0; i < allCandidateArr.length; i += 500) {
      const chunk = allCandidateArr.slice(i, i + 500);
      const { data: qRows, error } = await supabaseAdmin
        .from("questions")
        .select("id")
        .eq("qbank_id", qbid)
        .in("id", chunk);
      if (error) throw internalError(error);
      for (const r of qRows ?? []) validIds.add(r.id as number);
    }

    const testIdMap: Record<string, number> = {};
    let insertedTests = 0;
    if (data.tests && data.tests.length > 0) {
      const rows = data.tests
        .map((t) => {
          const validQids = t.question_ids.filter((id) => validIds.has(id));
          return {
            _key: t.key,
            row: {
              user_id: uid,
              qbank_id: qbid,
              name: t.name,
              mode: t.mode === "tutor" || t.mode === "practice" ? "practice" : "test",
              timed: Boolean(t.timed),
              question_ids: validQids,
              current_index: Math.max(0, validQids.length - 1),
              right_count: t.right_count,
              wrong_count: t.wrong_count,
              done: true,
              created_at: t.created_at,
            },
          };
        })
        .filter((x) => x.row.question_ids.length > 0);

      if (rows.length > 0) {
        const { data: inserted, error } = await supabaseAdmin
          .from("tests")
          .insert(rows.map((r) => r.row))
          .select("id");
        if (error) throw internalError(error);
        (inserted ?? []).forEach((ins, idx) => {
          const key = rows[idx]?._key;
          if (key) testIdMap[key] = ins.id as number;
        });
        insertedTests = inserted?.length ?? 0;
      }
    }

    let insertedAttempts = 0;
    let skippedAttempts = 0;
    if (data.attempts && data.attempts.length > 0) {
      const validAttempts = data.attempts
        .filter((a) => validIds.has(a.question_id))
        .map((a) => ({
          user_id: uid,
          qbank_id: qbid,
          question_id: a.question_id,
          selected_answer: a.selected_answer,
          is_correct: a.is_correct,
          time_seconds: a.time_seconds,
          test_id: a.test_id,
          created_at: a.created_at,
        }));
      skippedAttempts = data.attempts.length - validAttempts.length;
      if (validAttempts.length > 0) {
        const { error } = await supabaseAdmin.from("attempts").insert(validAttempts);
        if (error) throw internalError(error);
        insertedAttempts = validAttempts.length;
      }
    }

    let insertedBookmarks = 0;
    if (data.bookmarks && data.bookmarks.length > 0) {
      const validBookmarks = Array.from(new Set(data.bookmarks))
        .filter((qid) => validIds.has(qid))
        .map((qid) => ({ user_id: uid, qbank_id: qbid, question_id: qid }));
      if (validBookmarks.length > 0) {
        const { error } = await supabaseAdmin
          .from("bookmarks")
          .upsert(validBookmarks, { onConflict: "user_id,question_id", ignoreDuplicates: true });
        if (error) throw internalError(error);
        insertedBookmarks = validBookmarks.length;
      }
    }

    let insertedNotes = 0;
    if (data.notes && data.notes.length > 0) {
      const noteByQ = new Map<number, string>();
      for (const n of data.notes) {
        const txt = n.content.trim();
        if (!txt || !validIds.has(n.question_id)) continue;
        const prev = noteByQ.get(n.question_id);
        noteByQ.set(n.question_id, prev ? `${prev}\n\n${txt}` : txt);
      }
      const validNotes = Array.from(noteByQ.entries()).map(([question_id, content]) => ({
        user_id: uid,
        qbank_id: qbid,
        question_id,
        content,
      }));
      if (validNotes.length > 0) {
        const { error } = await supabaseAdmin
          .from("question_notes")
          .upsert(validNotes, { onConflict: "user_id,question_id" });
        if (error) throw internalError(error);
        insertedNotes = validNotes.length;
      }
    }

    return {
      ok: true,
      testIdMap,
      insertedTests,
      insertedAttempts,
      skippedAttempts,
      insertedBookmarks,
      insertedNotes,
    };
  });

/**
 * Safely sync ONLY `name` and `created_at` on already-imported tests for a user
 * by matching each test's `question_ids` sequence — leaves attempts, bookmarks,
 * notes, and all other tests (like AMBOSS / NBME) completely untouched.
 */
export const syncImportedTestTimestamps = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      targetUserId: string;
      qbankId: number;
      items: { name: string; created_at: string; question_ids: number[] }[];
    }) => d,
  )
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Collect valid question IDs in this qbank so filtered question_ids match original import
    const candidateIds = new Set<number>();
    for (const item of data.items) for (const qid of item.question_ids ?? []) candidateIds.add(qid);
    const validIds = new Set<number>();
    const candArr = Array.from(candidateIds);
    for (let i = 0; i < candArr.length; i += 500) {
      const { data: qRows } = await supabaseAdmin
        .from("questions")
        .select("id")
        .eq("qbank_id", data.qbankId)
        .in("id", candArr.slice(i, i + 500));
      for (const r of qRows ?? []) validIds.add(r.id as number);
    }

    const { data: existing, error } = await supabaseAdmin
      .from("tests")
      .select("id, question_ids")
      .eq("user_id", data.targetUserId)
      .eq("qbank_id", data.qbankId)
      .limit(5000);
    if (error) throw internalError(error);

    const byExact = new Map<string, number[]>();
    const bySorted = new Map<string, number[]>();
    const existingSets: { id: number; set: Set<number> }[] = [];
    for (const row of existing ?? []) {
      const qids = (row.question_ids as number[]) ?? [];
      if (!qids.length) continue;
      const exactKey = qids.join(",");
      const sortedKey = [...qids].sort((a, b) => a - b).join(",");
      const list1 = byExact.get(exactKey) ?? [];
      list1.push(row.id as number);
      byExact.set(exactKey, list1);
      const list2 = bySorted.get(sortedKey) ?? [];
      list2.push(row.id as number);
      bySorted.set(sortedKey, list2);
      existingSets.push({ id: row.id as number, set: new Set(qids) });
    }

    const updatedIds = new Set<number>();
    const updates: { id: number; name: string; created_at: string }[] = [];
    for (const item of data.items) {
      const rawQids = item.question_ids ?? [];
      const filteredQids = rawQids.filter((id) => validIds.has(id));
      const useQids = filteredQids.length ? filteredQids : rawQids;
      if (!useQids.length) continue;
      const exactKey = useQids.join(",");
      const sortedKey = [...useQids].sort((a, b) => a - b).join(",");
      const candidates = byExact.get(exactKey) ?? bySorted.get(sortedKey) ?? [];
      let matchId = candidates.find((id) => !updatedIds.has(id));

      // Fuzzy overlap fallback (>= 75% shared question IDs) for tests where 1-2 QIDs changed after QBank swap
      if (matchId == null) {
        let bestId: number | undefined;
        let bestRatio = 0;
        for (const ex of existingSets) {
          if (updatedIds.has(ex.id)) continue;
          let common = 0;
          for (const qid of rawQids) if (ex.set.has(qid)) common++;
          const denom = Math.max(rawQids.length, ex.set.size, 1);
          const ratio = common / denom;
          if (ratio >= 0.75 && ratio > bestRatio) {
            bestRatio = ratio;
            bestId = ex.id;
          }
        }
        matchId = bestId;
      }

      if (matchId == null) continue;
      updatedIds.add(matchId);
      updates.push({ id: matchId, name: item.name, created_at: item.created_at });
    }
    if (updates.length > 0) {
      const results = await Promise.all(
        updates.map((u) =>
          supabaseAdmin
            .from("tests")
            .update({ name: u.name, created_at: u.created_at })
            .eq("id", u.id),
        ),
      );
      for (const r of results) {
        if (r.error) throw internalError(r.error);
      }
    }
    return { updated: updates.length, total: data.items.length };
  });

const FIGHTER_HL_COLORS: Record<string, string> = {
  "1": "#fda4af",
  "2": "#fde047",
  "3": "#86efac",
  "4": "#93c5fd",
  "5": "#c084fc",
  "6": "#fdba74",
  custom_1: "#f9a8d4",
  custom_2: "#67e8f9",
  custom_3: "#bef264",
};

type OffsetHighlight = { start: number; end: number; color: string };

function decodeHtmlEntityLength(entity: string): string {
  if (entity === "&nbsp;") return "\u00a0";
  if (entity === "&amp;") return "&";
  if (entity === "&lt;") return "<";
  if (entity === "&gt;") return ">";
  if (entity === "&quot;") return '"';
  if (entity === "&#39;" || entity === "&apos;") return "'";
  const dec = /^&#(\d+);$/.exec(entity);
  if (dec) return String.fromCodePoint(Number(dec[1]));
  const hex = /^&#x([0-9a-f]+);$/i.exec(entity);
  if (hex) return String.fromCodePoint(parseInt(hex[1], 16));
  return " ";
}

function applyOffsetHighlightsToHtml(rawHtml: string, rawSpans: OffsetHighlight[]): string | null {
  if (!rawHtml || !rawSpans.length) return null;

  // Tokenize HTML into tags and decoded-char-aligned text chunks (skipping <style>/<script> contents)
  type Token = { isTag: true; raw: string } | { isTag: false; chars: { raw: string; ch: string }[] };
  const tokens: Token[] = [];
  const tagRe = /(<[^>]+>)/g;
  const parts = rawHtml.split(tagRe);
  let skipDepth = 0;
  let plain = "";

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<") && part.endsWith(">")) {
      const lower = part.toLowerCase();
      if (/^<(style|script)\b/.test(lower) && !lower.endsWith("/>")) skipDepth++;
      else if (/^<\/(style|script)\b/.test(lower) && skipDepth > 0) skipDepth--;
      tokens.push({ isTag: true, raw: part });
    } else if (skipDepth > 0) {
      tokens.push({ isTag: true, raw: part });
    } else {
      const chars: { raw: string; ch: string }[] = [];
      const entityRe = /&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi;
      let idx = 0;
      let m: RegExpExecArray | null;
      while ((m = entityRe.exec(part)) !== null) {
        for (let i = idx; i < m.index; i++) {
          chars.push({ raw: part[i], ch: part[i] });
          plain += part[i];
        }
        const decoded = decodeHtmlEntityLength(m[0]);
        chars.push({ raw: m[0], ch: decoded[0] ?? " " });
        plain += decoded[0] ?? " ";
        idx = m.index + m[0].length;
      }
      for (let i = idx; i < part.length; i++) {
        chars.push({ raw: part[i], ch: part[i] });
        plain += part[i];
      }
      tokens.push({ isTag: false, chars });
    }
  }

  const plainLen = plain.length;
  if (plainLen === 0) return null;

  // Auto-detect small shift (-4..+4) by word-boundary alignment score (tie-break toward smallest |shift|)
  const isWordChar = (c: string | undefined) => !!c && /[A-Za-z0-9]/.test(c);
  const scoreShift = (shift: number) => {
    let score = 0;
    for (const sp of rawSpans.slice(0, 20)) {
      const s = sp.start + shift;
      const e = sp.end + shift;
      if (s < 0 || e > plainLen || s >= e) continue;
      if (s === 0 || !isWordChar(plain[s - 1]) || !isWordChar(plain[s])) score++;
      if (e === plainLen || !isWordChar(plain[e - 1]) || !isWordChar(plain[e])) score++;
    }
    return score;
  };
  let bestShift = 0;
  let bestScore = scoreShift(0);
  for (const candidate of [-1, 1, -2, 2, -3, 3, -4, 4]) {
    const sc = scoreShift(candidate);
    if (sc > bestScore) {
      bestScore = sc;
      bestShift = candidate;
    }
  }

  // Snap a mid-word index to the nearest word boundary within +/-6 chars
  const snapBoundary = (idx: number, preferLeft: boolean): number => {
    if (idx <= 0 || idx >= plainLen) return idx;
    if (!isWordChar(plain[idx - 1]) || !isWordChar(plain[idx])) return idx;
    let left = idx;
    while (left > 0 && idx - left <= 6 && isWordChar(plain[left - 1])) left--;
    let right = idx;
    while (right < plainLen && right - idx <= 6 && isWordChar(plain[right])) right++;
    const leftOk = left === 0 || !isWordChar(plain[left - 1]);
    const rightOk = right === plainLen || !isWordChar(plain[right]);
    if (leftOk && rightOk) {
      const dl = idx - left;
      const dr = right - idx;
      if (dl === dr) return preferLeft ? left : right;
      return dl < dr ? left : right;
    }
    if (leftOk) return left;
    if (rightOk) return right;
    return idx;
  };

  // Paint character-level color array (later spans override earlier ones on overlap)
  const colorAt: (string | null)[] = new Array(plainLen).fill(null);
  let anyPainted = false;
  for (const sp of rawSpans) {
    let s = Math.max(0, Math.min(plainLen, sp.start + bestShift));
    let e = Math.max(s, Math.min(plainLen, sp.end + bestShift));
    s = snapBoundary(s, true);
    e = snapBoundary(e, false);
    while (s < e && /\s/.test(plain[s])) s++;
    while (e > s && /\s/.test(plain[e - 1])) e--;
    if (e <= s) continue;
    const hex = FIGHTER_HL_COLORS[sp.color] ?? "#fde047";
    for (let i = s; i < e; i++) colorAt[i] = hex;
    anyPainted = true;
  }
  if (!anyPainted) return null;

  // Reconstruct HTML, wrapping contiguous same-color runs inside each text node
  let pos = 0;
  let out = "";
  for (const tok of tokens) {
    if (tok.isTag) {
      out += tok.raw;
      continue;
    }
    let openColor: string | null = null;
    for (const c of tok.chars) {
      const col = colorAt[pos++] ?? null;
      if (col !== openColor) {
        if (openColor) out += "</mark>";
        if (col) out += `<mark class="qbank-hl" data-color="${col}" style="--hl-color: ${col};">`;
        openColor = col;
      }
      out += c.raw;
    }
    if (openColor) out += "</mark>";
  }
  return out;
}

export const importHighlightsBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      targetUserId: string;
      qbankId: number;
      items: {
        question_id: number;
        stem?: OffsetHighlight[];
        explanation?: OffsetHighlight[];
      }[];
    }) => d,
  )
  .handler(async ({ context, data }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const uid = data.targetUserId;
    const qbid = data.qbankId;
    const qids = data.items.map((x) => x.question_id);
    if (!qids.length) return { ok: true, saved: 0 };

    const { data: qRows, error } = await supabaseAdmin
      .from("questions")
      .select("id, question, explanation")
      .eq("qbank_id", qbid)
      .in("id", qids);
    if (error) throw internalError(error);

    const qMap = new Map<number, { question: string; explanation: string | null }>(
      (qRows ?? []).map((r) => [r.id as number, { question: r.question as string, explanation: r.explanation as string | null }]),
    );

    const upserts: {
      user_id: string;
      qbank_id: number;
      question_id: number;
      highlights: { q?: string; e?: string };
      updated_at: string;
    }[] = [];
    const nowIso = new Date().toISOString();

    for (const item of data.items) {
      const q = qMap.get(item.question_id);
      if (!q) continue;
      const hlObj: { q?: string; e?: string } = {};
      if (item.stem?.length) {
        const resQ = applyOffsetHighlightsToHtml(q.question, item.stem);
        if (resQ) hlObj.q = resQ;
      }
      if (item.explanation?.length && q.explanation) {
        const resE = applyOffsetHighlightsToHtml(q.explanation, item.explanation);
        if (resE) hlObj.e = resE;
      }
      if (hlObj.q || hlObj.e) {
        upserts.push({
          user_id: uid,
          qbank_id: qbid,
          question_id: item.question_id,
          highlights: hlObj,
          updated_at: nowIso,
        });
      }
    }

    if (upserts.length > 0) {
      const { error: upErr } = await (supabaseAdmin as any)
        .from("question_highlights")
        .upsert(upserts, { onConflict: "user_id,qbank_id,question_id" });
      if (upErr) throw internalError(upErr);
    }

    return { ok: true, saved: upserts.length };
  });
