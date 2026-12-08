import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";
import { internalError } from "./errors";
import { recordChange } from "./content-changes.server";

// ============================================================================
// Permission model
//
// A person reaches the admin area when they hold the `admin` role. What they
// can *do* inside it comes from `admin_access`:
//   - is_super      -> everything
//   - permissions[] -> individually granted areas (sub-admin)
// ============================================================================

export const ADMIN_PERMISSIONS = [
  "analytics",
  "users",
  "feedback",
  "questions",
  "library",
  "subjects",
  "topics",
  "courses",
  "media",
  "publish",
  "admins",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const ADMIN_PERMISSION_LABELS: Record<AdminPermission, string> = {
  analytics: "Overview & analytics",
  users: "Users & subscriptions",
  feedback: "Feedback inbox",
  questions: "Question bank editing",
  library: "Medical library editing",
  subjects: "Subjects & systems",
  topics: "Topics",
  courses: "Courses",
  media: "Media library",
  publish: "Publish to live site",
  admins: "Manage admins & permissions",
};

const MEDIA_BUCKET = "qbank-media-plain";

function mediaStoragePrefix(qbankId: number): string {
  if (qbankId === 2) return "step1/";
  if (qbankId === 3) return "step3/";
  return "";
}
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/**
 * Checks the permission and, when a course is involved, that the person is
 * allowed to work in that course. An empty `qbank_scope` means "all courses".
 */
async function assertPerm(
  supabase: any,
  userId: string,
  permission: AdminPermission,
  qbankId?: number,
) {
  const { data, error } = await supabase.rpc("has_admin_permission", {
    _user_id: userId,
    _permission: permission,
  });
  if (error) throw internalError(error);
  if (!data) throw new Error("Forbidden");

  if (typeof qbankId === "number") {
    const { data: row } = await supabase
      .from("admin_access")
      .select("is_super, qbank_scope")
      .eq("user_id", userId)
      .maybeSingle();
    const scope = ((row?.qbank_scope ?? []) as number[]).map(Number);
    if (!row?.is_super && scope.length && !scope.includes(Number(qbankId))) {
      throw new Error("You do not have access to this course");
    }
  }
}

/**
 * On the live site an edit is written straight away. On the test site it is
 * parked as a draft and only written when someone presses "Publish to live".
 */
async function draftOrApply(
  admin: any,
  userId: string,
  spec: {
    entity: import("./content-apply.server").DraftEntity;
    qbank_id?: number | null;
    ref_id?: number | null;
    ref_key?: string | null;
    label: string;
    payload: any;
  },
): Promise<{ draft: boolean; result: any }> {
  const { isDraftSite, saveDraft } = await import("./content-drafts.server");
  if (isDraftSite()) {
    await saveDraft(admin, { ...spec, created_by: userId });
    return { draft: true, result: null };
  }
  const { applyChange } = await import("./content-apply.server");
  const result = await applyChange(admin, spec.entity, spec.payload);
  return { draft: false, result };
}


export type MyAdminAccess = {
  admin: boolean;
  isSuper: boolean;
  permissions: AdminPermission[];
  qbankScope: number[];
};

export const getMyAdminAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MyAdminAccess> => {
    const { supabase, userId } = context;
    const { data: isAdmin } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (!isAdmin) return { admin: false, isSuper: false, permissions: [], qbankScope: [] };
    const { data: row } = await supabase
      .from("admin_access")
      .select("is_super, permissions, qbank_scope")
      .eq("user_id", userId)
      .maybeSingle();
    const isSuper = Boolean(row?.is_super);
    return {
      admin: true,
      isSuper,
      qbankScope: isSuper ? [] : ((row?.qbank_scope ?? []) as number[]).map(Number),
      permissions: isSuper
        ? [...ADMIN_PERMISSIONS]
        : ((row?.permissions ?? []) as string[]).filter((p): p is AdminPermission =>
            (ADMIN_PERMISSIONS as readonly string[]).includes(p),

          ),
    };
  });

// ============================================================================
// Admin / sub-admin management
// ============================================================================

export type AdminAccessRow = {
  user_id: string;
  email: string | null;
  is_super: boolean;
  permissions: AdminPermission[];
  qbank_scope: number[];
};


export const listAdmins = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ rows: AdminAccessRow[] }> => {
    await assertPerm(context.supabase, context.userId, "admins");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: roles, error: rolesErr } = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .eq("role", "admin");
    if (rolesErr) throw internalError(rolesErr);

    const ids = Array.from(new Set((roles ?? []).map((r) => r.user_id as string)));
    if (!ids.length) return { rows: [] };

    const { data: access, error: accessErr } = await supabaseAdmin
      .from("admin_access")
      .select("user_id, is_super, permissions, qbank_scope")
      .in("user_id", ids);
    if (accessErr) throw internalError(accessErr);

    const accessMap = new Map(
      (access ?? []).map((a) => [
        a.user_id as string,
        {
          is_super: Boolean(a.is_super),
          permissions: (a.permissions ?? []) as string[],
          qbank_scope: ((a.qbank_scope ?? []) as number[]).map(Number),
        },
      ]),
    );

    const rows: AdminAccessRow[] = [];
    for (const id of ids) {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(id);
      const a = accessMap.get(id);
      rows.push({
        user_id: id,
        email: u?.user?.email ?? null,
        is_super: a?.is_super ?? false,
        qbank_scope: a?.qbank_scope ?? [],
        permissions: ((a?.permissions ?? []) as string[]).filter((p): p is AdminPermission =>
          (ADMIN_PERMISSIONS as readonly string[]).includes(p),
        ),
      });
    }

    rows.sort((a, b) => (a.email ?? "").localeCompare(b.email ?? ""));
    return { rows };
  });

export const grantAdminAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      email?: string;
      userId?: string;
      isSuper: boolean;
      permissions: string[];
      qbankScope?: number[];
    }) => d,

  )
  .handler(async ({ context, data }) => {
    await assertPerm(context.supabase, context.userId, "admins");

    // Only a super admin may create or change another super admin.
    const { data: iAmSuper } = await context.supabase.rpc("is_super_admin", {
      _user_id: context.userId,
    });
    if (data.isSuper && !iAmSuper) throw new Error("Only a super admin can grant full access");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let userId = data.userId ?? null;
    if (!userId) {
      const email = (data.email ?? "").trim().toLowerCase();
      if (!email) throw new Error("Email is required");
      // Auth admin listUsers has no email filter on every version; page through.
      let found: string | null = null;
      for (let page = 1; page <= 20 && !found; page++) {
        const { data: list, error } = await supabaseAdmin.auth.admin.listUsers({
          page,
          perPage: 200,
        });
        if (error) throw internalError(error);
        const hit = list?.users?.find((u) => (u.email ?? "").toLowerCase() === email);
        if (hit) found = hit.id;
        if (!list?.users?.length || list.users.length < 200) break;
      }
      if (!found) throw new Error("No account found with that email");
      userId = found;
    }

    // Prevent a sub-admin from demoting/modifying an existing super admin, and prevent self-demotion.
    const { data: existingTarget } = await supabaseAdmin
      .from("admin_access")
      .select("is_super")
      .eq("user_id", userId)
      .maybeSingle();
    if (existingTarget?.is_super && !iAmSuper) {
      throw new Error("Only a super admin can modify a super admin");
    }
    if (userId === context.userId && existingTarget?.is_super && !data.isSuper) {
      throw new Error("You cannot demote your own super-admin access");
    }

    const permissions = data.permissions.filter((p) =>
      (ADMIN_PERMISSIONS as readonly string[]).includes(p),
    );
    const qbankScope = Array.from(
      new Set((data.qbankScope ?? []).map(Number).filter((n) => Number.isFinite(n))),
    );

    const { error: roleErr } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: userId, role: "admin" }, { onConflict: "user_id,role" });
    if (roleErr) throw internalError(roleErr);

    const { error } = await supabaseAdmin
      .from("admin_access")
      .upsert(
        {
          user_id: userId,
          is_super: data.isSuper,
          permissions,
          qbank_scope: data.isSuper ? [] : qbankScope,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );

    if (error) throw internalError(error);
    return { ok: true, userId };
  });

export const revokeAdminAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertPerm(context.supabase, context.userId, "admins");
    if (data.userId === context.userId) throw new Error("You cannot remove your own access");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: target } = await supabaseAdmin
      .from("admin_access")
      .select("is_super")
      .eq("user_id", data.userId)
      .maybeSingle();
    if (target?.is_super) {
      throw new Error("Super admin accounts are protected and cannot be removed.");
    }

    await supabaseAdmin.from("admin_access").delete().eq("user_id", data.userId);
    const { error } = await supabaseAdmin
      .from("user_roles")
      .delete()
      .eq("user_id", data.userId)
      .eq("role", "admin");
    if (error) throw internalError(error);
    return { ok: true };
  });

// ============================================================================
// Question bank editing
// ============================================================================

export type QbankOption = { id: number; slug: string; name: string };

export const listQbanks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ rows: QbankOption[] }> => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (!isAdmin) throw new Error("Forbidden");
    const { data: me } = await context.supabase
      .from("admin_access")
      .select("is_super, qbank_scope")
      .eq("user_id", context.userId)
      .maybeSingle();
    const scope = ((me?.qbank_scope ?? []) as number[]).map(Number);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("qbanks")
      .select("id, slug, name")
      .order("id");
    if (error) throw internalError(error);
    const rows = (data ?? []) as QbankOption[];
    if (!me?.is_super && scope.length) {
      return { rows: rows.filter((r) => scope.includes(Number(r.id))) };
    }
    return { rows };
  });


export type QuestionSearchRow = {
  id: number;
  qbank_id: number;
  title: string | null;
  question: string;
  source: string;
};

export const searchQuestions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; search?: string; source?: string; limit?: number; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: QuestionSearchRow[] }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 40, 1), 100);
    const offset = Math.max(data.offset ?? 0, 0);
    const term = (data.search ?? "").trim();
    const src = (data.source ?? "").trim();

    let query = supabaseAdmin
      .from("questions")
      .select("id, qbank_id, title, question, source")
      .eq("qbank_id", data.qbank_id);

    if (src === "AMB_HY") {
      query = query.like("source", "AMB_HY_%");
    } else if (src === "NBME") {
      query = query.like("source", "NBME%");
    } else if (src === "SA") {
      query = query.like("source", "SA%");
    } else if (src === "CMS") {
      query = query.like("source", "CMS_%");
    } else if (src) {
      query = query.eq("source", src);
    }

    if (/^\d+$/.test(term)) {
      query = query.eq("id", Number(term));
    } else if (term) {
      const escaped = term.replace(/[%_,()]/g, " ");
      query = query.or(`title.ilike.%${escaped}%,question.ilike.%${escaped}%`);
    }

    const { data: rows, error } = await query.order("id").range(offset, offset + limit - 1);
    if (error) throw internalError(error);
    return { rows: (rows ?? []) as QuestionSearchRow[] };
  });

export type AdminAnswer = { id: number; answer_index: number; answer_text: string };

export type AdminQuestionFull = {
  id: number;
  qbank_id: number;
  title: string | null;
  question: string;
  explanation: string | null;
  correct_answer: number | null;
  media_name: string | null;
  other_medias: string | null;
  source: string;
  subject_id: number | null;
  system_id: number | null;
  answers: AdminAnswer[];
};

export const getQuestionFull = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; id: number }) => d)
  .handler(async ({ context, data }): Promise<AdminQuestionFull | null> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: q, error } = await supabaseAdmin
      .from("questions")
      .select("id, qbank_id, title, question, explanation, correct_answer, media_name, other_medias, source, subject_id, system_id")
      .eq("qbank_id", data.qbank_id)
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw internalError(error);
    if (!q) return null;

    const { data: answers, error: aErr } = await supabaseAdmin
      .from("answers")
      .select("id, answer_index, answer_text")
      .eq("qbank_id", data.qbank_id)
      .eq("question_id", data.id)
      .order("answer_index");
    if (aErr) throw internalError(aErr);

    return { ...(q as any), answers: (answers ?? []) as AdminAnswer[] };
  });

export const deleteQuestion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; id: number }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("answers").delete().eq("qbank_id", data.qbank_id).eq("question_id", data.id);
    const { error } = await supabaseAdmin
      .from("questions")
      .delete()
      .eq("qbank_id", data.qbank_id)
      .eq("id", data.id);
    if (error) throw internalError(error);
    return { ok: true };
  });

export const updateQuestionFull = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      qbank_id: number;
      id: number;
      title: string | null;
      question: string;
      explanation: string | null;
      correct_answer: number | null;
      media_name: string | null;
      other_medias: string | null;
      answers: { id?: number; answer_index: number; answer_text: string }[];
    }) => d,
  )
  .handler(async ({ context, data }): Promise<{ ok: true; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { isDraftSite, saveDraft } = await import("./content-drafts.server");

    if (isDraftSite()) {
      await saveDraft(supabaseAdmin, {
        entity: "question",
        qbank_id: data.qbank_id,
        ref_id: data.id,
        label: `Question ${data.id}`,
        payload: data,
        created_by: context.userId,
      });
      return { ok: true, draft: true };
    }

    const { applyChange } = await import("./content-apply.server");
    await applyChange(supabaseAdmin, "question", data);

    await recordChange(supabaseAdmin, {
      entity: "question",
      qbank_id: data.qbank_id,
      ref_id: data.id,
      label: `Question ${data.id}`,
      changed_by: context.userId,
    });

    return { ok: true, draft: false };
  });

// ============================================================================
// Media (question images)
// ============================================================================

export const uploadQuestionMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; filename: string; contentBase64: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; name: string }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);

    const safeName = data.filename.replace(/[^\w.\-]/g, "_");
    if (!/\.[a-z0-9]{2,5}$/i.test(safeName)) throw new Error("File needs a normal image extension");

    const binary = Buffer.from(data.contentBase64, "base64");
    if (!binary.length) throw new Error("Empty file");
    if (binary.length > MAX_UPLOAD_BYTES) throw new Error("File is larger than 15 MB");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ext = safeName.split(".").pop()?.toLowerCase() ?? "";
    const contentType =
      ext === "png" ? "image/png"
      : ext === "gif" ? "image/gif"
      : ext === "webp" ? "image/webp"
      : ext === "svg" ? "image/svg+xml"
      : ext === "mp4" ? "video/mp4"
      : "image/jpeg";

    const storagePath = `${mediaStoragePrefix(data.qbank_id)}${safeName}`;
    const { error } = await supabaseAdmin.storage
      .from(MEDIA_BUCKET)
      .upload(storagePath, binary, { contentType, upsert: true });
    if (error) throw internalError(error);

    await supabaseAdmin.from("qbank_media").upsert(
      {
        qbank_id: data.qbank_id,
        name: safeName,
        drive_file_id: "",
        size_bytes: binary.length,
      },
      { onConflict: "qbank_id,name" },
    );

    await recordChange(supabaseAdmin, {
      entity: "media",
      qbank_id: data.qbank_id,
      ref_key: safeName,
      label: safeName,
      changed_by: context.userId,
    });

    return { ok: true, name: safeName };
  });

/**
 * Issue a short-lived signed upload URL directly to Supabase Storage (`qbank-media-plain`)
 * so large videos (>10 MB) bypass Cloudflare Worker body/base64 limits.
 */
export const createMediaSignedUploadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; filename: string }) => d)
  .handler(async ({ context, data }): Promise<{ name: string; signedUrl: string; token: string; path: string }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const safeName = data.filename.replace(/[^\w.\-]/g, "_");
    if (!/\.[a-z0-9]{2,5}$/i.test(safeName)) throw new Error("File needs a normal media extension");

    const storagePath = `${mediaStoragePrefix(data.qbank_id)}${safeName}`;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: signed, error } = await supabaseAdmin.storage
      .from(MEDIA_BUCKET)
      .createSignedUploadUrl(storagePath, { upsert: true });
    if (error || !signed) throw internalError(error ?? new Error("Could not create upload URL"));
    return {
      name: safeName,
      signedUrl: signed.signedUrl,
      token: signed.token,
      path: signed.path,
    };
  });

export const registerUploadedMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; name: string; size_bytes: number }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; name: string }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("qbank_media").upsert(
      {
        qbank_id: data.qbank_id,
        name: data.name,
        drive_file_id: "",
        size_bytes: data.size_bytes,
      },
      { onConflict: "qbank_id,name" },
    );
    await recordChange(supabaseAdmin, {
      entity: "media",
      qbank_id: data.qbank_id,
      ref_key: data.name,
      label: data.name,
      changed_by: context.userId,
    });
    return { ok: true, name: data.name };
  });

/** Issue signed Supabase Storage upload URLs in parallel for up to 50 files at once. */
export const createMediaSignedUploadBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; filenames: string[] }) => d)
  .handler(
    async ({
      context,
      data,
    }): Promise<{ items: { name: string; signedUrl: string }[] }> => {
      await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const batch = data.filenames.slice(0, 50);
      const prefix = mediaStoragePrefix(data.qbank_id);
      const results = await Promise.all(
        batch.map(async (raw) => {
          const safeName = raw.replace(/[^\w.\-]/g, "_");
          if (!/\.[a-z0-9]{2,5}$/i.test(safeName)) return null;
          const { data: signed, error } = await supabaseAdmin.storage
            .from(MEDIA_BUCKET)
            .createSignedUploadUrl(`${prefix}${safeName}`, { upsert: true });
          if (error || !signed) return null;
          return { name: safeName, signedUrl: signed.signedUrl };
        }),
      );
      return { items: results.filter((x): x is { name: string; signedUrl: string } => x !== null) };
    },
  );

/** Register a batch of directly-uploaded media files in qbank_media in one DB query. */
export const registerUploadedMediaBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; files: { name: string; size_bytes: number }[] }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; count: number }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    if (!data.files.length) return { ok: true, count: 0 };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const rows = data.files.map((f) => ({
      qbank_id: data.qbank_id,
      name: f.name,
      drive_file_id: "",
      size_bytes: f.size_bytes,
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await supabaseAdmin
        .from("qbank_media")
        .upsert(rows.slice(i, i + 200), { onConflict: "qbank_id,name" });
      if (error) throw internalError(error);
    }
    return { ok: true, count: rows.length };
  });

// ============================================================================
// Medical library editing
// ============================================================================

export type LibraryDocRow = { id: number; qbank_id: number; title: string; path: string | null };

export type AmbossLibraryAdminRow = { id: string; lc: string; title: string };

export const listAmbossLibraryDocs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { search?: string; limit?: number; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: AmbossLibraryAdminRow[]; total: number }> => {
    await assertPerm(context.supabase, context.userId, "library");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 60, 1), 200);
    const offset = Math.max(data.offset ?? 0, 0);
    const term = (data.search ?? "").trim().replace(/[%_,()]/g, " ");

    let query = (supabaseAdmin as any)
      .from("amboss_library_docs")
      .select("id, lc, title", { count: "exact" });
    if (term) query = query.ilike("title", `%${term}%`);

    const { data: rows, count, error } = await query.order("title").range(offset, offset + limit - 1);
    if (error) throw internalError(error);
    return { rows: (rows ?? []) as AmbossLibraryAdminRow[], total: count ?? 0 };
  });

export const listLibraryDocs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; search?: string; limit?: number; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: LibraryDocRow[] }> => {
    await assertPerm(context.supabase, context.userId, "library", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 50, 1), 200);
    const offset = Math.max(data.offset ?? 0, 0);
    const term = (data.search ?? "").trim().replace(/[%_,()]/g, " ");

    let query = supabaseAdmin
      .from("library_docs")
      .select("id, qbank_id, title, path")
      .eq("qbank_id", data.qbank_id);
    if (term) query = query.ilike("title", `%${term}%`);

    const { data: rows, error } = await query.order("title").range(offset, offset + limit - 1);
    if (error) throw internalError(error);
    return { rows: (rows ?? []) as LibraryDocRow[] };
  });

export type LibraryDocFull = LibraryDocRow & { html: string };

export const getLibraryDoc = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: number }) => d)
  .handler(async ({ context, data }): Promise<LibraryDocFull | null> => {
    await assertPerm(context.supabase, context.userId, "library");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: doc, error } = await supabaseAdmin
      .from("library_docs")
      .select("id, qbank_id, title, path, html")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw internalError(error);
    return (doc as LibraryDocFull) ?? null;
  });

export const updateLibraryDoc = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: number; title: string; html: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "library");
    if (!data.title.trim()) throw new Error("Title is required");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "library_upsert",
      ref_id: data.id,
      label: data.title,
      payload: data,
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "library",
        ref_id: data.id,
        label: data.title,
        changed_by: context.userId,
      });
    }
    return { ok: true, draft };
  });

export const createLibraryDoc = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; title: string; html: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; id: number | null; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "library", data.qbank_id);
    if (!data.title.trim()) throw new Error("Title is required");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft, result } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "library_upsert",
      qbank_id: data.qbank_id,
      label: data.title,
      payload: data,
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "library",
        qbank_id: data.qbank_id,
        ref_id: result?.id ?? null,
        label: data.title,
        changed_by: context.userId,
      });
    }
    return { ok: true, id: result?.id ?? null, draft };
  });

export const deleteLibraryDoc = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: number }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "library");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "library_delete",
      ref_id: data.id,
      label: `Delete article ${data.id}`,
      payload: data,
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "library",
        ref_id: data.id,
        action: "delete",
        label: `Article ${data.id}`,
        changed_by: context.userId,
      });
    }
    return { ok: true, draft };
  });

// ============================================================================
// Bulk export / import / compare
// ============================================================================

export type ExportedQuestion = {
  id: number;
  qbank_id: number;
  title: string | null;
  question: string;
  explanation: string | null;
  correct_answer: number | null;
  media_name: string | null;
  other_medias: string | null;
  source: string;
  subject_id: number | null;
  system_id: number | null;
  ppl_taken: number | null;
  corr_taken: number | null;
  question_type: number | null;
  question_format_type: number | null;
  answers: { answer_index: number; answer_text: string; correct_percentage: number | null }[];
  refs: { ref_title: string | null; ref_link: string | null; ref_type: number | null }[];
};

const EXPORT_PAGE = 200;

/** One page of a full question export (questions + their answer choices). */
export const exportQuestionsPage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; source?: string; offset?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: ExportedQuestion[]; done: boolean; nextOffset: number }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const offset = Math.max(data.offset ?? 0, 0);

    let questionQuery = supabaseAdmin
      .from("questions")
      .select("id, qbank_id, title, question, explanation, correct_answer, media_name, other_medias, source, subject_id, system_id, ppl_taken, corr_taken, question_type, question_format_type")
      .eq("qbank_id", data.qbank_id);
    if (data.source) questionQuery = questionQuery.eq("source", data.source);
    const { data: qs, error } = await questionQuery
      .order("id")
      .range(offset, offset + EXPORT_PAGE - 1);
    if (error) throw internalError(error);

    const ids = (qs ?? []).map((q) => q.id as number);
    let answers: any[] = [];
    let refs: any[] = [];
    if (ids.length) {
      const [{ data: ans, error: aErr }, { data: refRows, error: rErr }] = await Promise.all([
        supabaseAdmin
          .from("answers")
          .select("question_id, answer_index, answer_text, correct_percentage")
          .eq("qbank_id", data.qbank_id)
          .in("question_id", ids)
          .order("answer_index"),
        supabaseAdmin
          .from("refs")
          .select("question_id, ref_title, ref_link, ref_type")
          .eq("qbank_id", data.qbank_id)
          .in("question_id", ids)
          .order("id"),
      ]);
      if (aErr) throw internalError(aErr);
      if (rErr) throw internalError(rErr);
      answers = ans ?? [];
      refs = refRows ?? [];
    }

    const byQuestion = new Map<number, { answer_index: number; answer_text: string; correct_percentage: number | null }[]>();
    for (const a of answers) {
      const list = byQuestion.get(a.question_id) ?? [];
      list.push({
        answer_index: a.answer_index,
        answer_text: a.answer_text,
        correct_percentage: a.correct_percentage ?? null,
      });
      byQuestion.set(a.question_id, list);
    }
    const refsByQuestion = new Map<number, { ref_title: string | null; ref_link: string | null; ref_type: number | null }[]>();
    for (const r of refs) {
      const list = refsByQuestion.get(r.question_id) ?? [];
      list.push({ ref_title: r.ref_title ?? null, ref_link: r.ref_link ?? null, ref_type: r.ref_type ?? null });
      refsByQuestion.set(r.question_id, list);
    }

    const rows = (qs ?? []).map((q) => ({
      ...(q as any),
      answers: byQuestion.get(q.id as number) ?? [],
      refs: refsByQuestion.get(q.id as number) ?? [],
    }));
    return {
      rows: rows as ExportedQuestion[],
      done: rows.length < EXPORT_PAGE,
      nextOffset: offset + rows.length,
    };
  });

/** Every question number currently stored for a course — used to spot gaps. */
export const listQuestionIds = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number }) => d)
  .handler(async ({ context, data }): Promise<{ ids: number[] }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ids: number[] = [];
    let from = 0;
    const step = 1000;
    for (;;) {
      const { data: rows, error } = await supabaseAdmin
        .from("questions")
        .select("id")
        .eq("qbank_id", data.qbank_id)
        .order("id")
        .range(from, from + step - 1);
      if (error) throw internalError(error);
      const batch = (rows ?? []).map((r) => r.id as number);
      ids.push(...batch);
      if (batch.length < step) break;
      from += step;
    }
    return { ids };
  });

export type ImportItem = {
  id: number;
  title?: string | null;
  question: string;
  explanation?: string | null;
  correct_answer?: number | null;
  media_name?: string | null;
  other_medias?: string | null;
  source?: string | null;
  subject_id?: number | null;
  system_id?: number | null;
  subject_name?: string | null;
  system_name?: string | null;
  ppl_taken?: number | null;
  corr_taken?: number | null;
  question_type?: number | null;
  question_format_type?: number | null;
  answers?: { answer_index: number; answer_text: string; correct_percentage?: number | null }[];
  refs?: { ref_title: string | null; ref_link: string | null; ref_type: number | null }[];
};

const MAX_IMPORT_CHUNK = 200;

/**
 * Bulk add/update questions for one course.
 *  - mode "missing": only question numbers that do not exist yet are written
 *  - mode "all":     existing ones are overwritten too
 */
export const importQuestions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; target_source?: string; mode: "missing" | "all"; items: ImportItem[] }) => d)
  .handler(
    async ({
      context,
      data,
    }): Promise<{ added: number; updated: number; skipped: number; draft: boolean; queued: number }> => {
      await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

      if (!Array.isArray(data.items) || !data.items.length)
        return { added: 0, updated: 0, skipped: 0, draft: false, queued: 0 };
      if (data.items.length > MAX_IMPORT_CHUNK) throw new Error("Too many questions in one batch");

      const ids = data.items.map((i) => Number(i.id)).filter((n) => Number.isFinite(n));
      if (ids.length !== data.items.length)
        throw new Error("Every question needs a numeric question number");

      const { draft, result } = await draftOrApply(supabaseAdmin, context.userId, {
        entity: "question_import",
        qbank_id: data.qbank_id,
        label: `${data.items.length} imported questions${data.target_source ? ` (${data.target_source})` : ""}`,
        payload: data,
      });

      if (draft) {
        return { added: 0, updated: 0, skipped: 0, draft: true, queued: data.items.length };
      }

      const { recordChanges } = await import("./content-changes.server");
      await recordChanges(
        supabaseAdmin,
        data.items.map((i) => ({
          entity: "question" as const,
          qbank_id: data.qbank_id,
          ref_id: Number(i.id),
          label: `Question ${i.id}`,
          changed_by: context.userId,
        })),
      );

      return { ...result, draft: false, queued: 0 };
    },
  );

/** Remove obsolete question IDs from a single target_source during a Complete Swap. */
export const pruneSourceQuestions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; target_source: string; ids: number[] }) => d)
  .handler(async ({ context, data }): Promise<{ removed: number; queued: number }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const src = data.target_source.trim();
    const ids = (data.ids ?? []).map(Number).filter((n) => Number.isFinite(n));
    if (!src || !ids.length) return { removed: 0, queued: 0 };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { isDraftSite, saveDraft } = await import("./content-drafts.server");
    const payload = { qbank_id: data.qbank_id, target_source: src, ids };
    if (isDraftSite()) {
      await saveDraft(supabaseAdmin, {
        entity: "source_prune",
        qbank_id: data.qbank_id,
        label: `Remove ${ids.length} old questions (${src})`,
        payload,
        created_by: context.userId,
      });
      return { removed: 0, queued: ids.length };
    }
    const { applyChange } = await import("./content-apply.server");
    const res = await applyChange(supabaseAdmin, "source_prune", payload);
    return { removed: res.removed ?? ids.length, queued: 0 };
  });

/**
 * Read-only dry-run import analyzer scoped strictly to `target_source` (e.g. "SA1").
 * Checks exact ID, offset ID, normalized stem text, duplicates, cross-source conflicts,
 * and missing vs present media references.
 */
export const analyzeQuestionImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      qbank_id: number;
      target_source: string;
      explicit_offset?: number | null;
      uploaded_media_names?: string[];
      items: {
        id: number;
        question: string;
        explanation?: string | null;
        correct_answer?: number | null;
        media_name?: string | null;
        other_medias?: string | null;
        ppl_taken?: number | null;
        corr_taken?: number | null;
        has_choices?: boolean;
        has_peer_stats?: boolean;
        pre_extracted_media?: string[];
        stem_hash?: string | null;
        exp_hash?: string | null;
      }[];
    }) => d,
  )
  .handler(async ({ context, data }) => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { analyzeImportItems, extractMediaRefs } = await import("./importer-matching");

    const targetSource = data.target_source.trim();
    if (!targetSource) throw new Error("Target source is required (e.g. SA1)");

    // 1. Check how many questions exist in target_source (+ missing subject/system counts)
    const [
      { count: targetCount, error: cntErr },
      { count: missingSubjCount },
      { count: missingSysCount },
    ] = await Promise.all([
      supabaseAdmin
        .from("questions")
        .select("id", { count: "exact", head: true })
        .eq("qbank_id", data.qbank_id)
        .eq("source", targetSource),
      supabaseAdmin
        .from("questions")
        .select("id", { count: "exact", head: true })
        .eq("qbank_id", data.qbank_id)
        .eq("source", targetSource)
        .is("subject_id", null),
      supabaseAdmin
        .from("questions")
        .select("id", { count: "exact", head: true })
        .eq("qbank_id", data.qbank_id)
        .eq("source", targetSource)
        .is("system_id", null),
    ]);
    if (cntErr) throw internalError(cntErr);
    const totalTarget = targetCount ?? 0;
    const existingInTargetSource: {
      id: number;
      source: string;
      question: string;
      explanation: string | null;
      correct_answer: number | null;
      media_name: string | null;
      other_medias: string | null;
      ppl_taken: number | null;
      corr_taken: number | null;
      stem_hash: string;
      exp_hash: string;
    }[] = [];

    if (totalTarget > 0) {
      // Fetch lightweight Postgres-computed MD5 fingerprints paginated INSIDE Postgres
      // (p_offset/p_limit sliced before regex hashing) in pairs so each RPC finishes in ~1.5s.
      const offsets: number[] = [];
      for (let from = 0; from < totalTarget; from += 1000) offsets.push(from);
      for (let i = 0; i < offsets.length; i += 2) {
        const batch = offsets.slice(i, i + 2);
        const pages = await Promise.all(
          batch.map(async (from) => {
            const { data: rows, error } = await (supabaseAdmin as any).rpc(
              "get_source_content_fingerprints_page",
              {
                p_qbank_id: data.qbank_id,
                p_source: targetSource,
                p_offset: from,
                p_limit: 1000,
              },
            );
            if (error) throw internalError(error);
            return (rows ?? []) as any[];
          }),
        );
        for (const page of pages) {
          for (const r of page) {
            existingInTargetSource.push({
              id: r.id as number,
              source: r.source as string,
              question: (r.stem_preview as string) ?? "",
              explanation: null,
              correct_answer: (r.correct_answer as number | null) ?? null,
              media_name: null,
              other_medias: null,
              ppl_taken: null,
              corr_taken: null,
              stem_hash: (r.stem_hash as string) ?? "",
              exp_hash: (r.exp_hash as string) ?? "",
            });
          }
        }
      }
    }

    // 2. Check cross-source conflicts in parallel (only for IDs not already in targetSource)
    const targetIdSet = new Set(existingInTargetSource.map((r) => r.id));
    let resolvedExplicitOffset = data.explicit_offset ?? null;

    // For a brand-new empty source (e.g. CMS_FM4, CMS_FM6, NBME17), check if raw IDs collide with other sources;
    // if so, auto-assign a clean non-colliding offset above the current max(id) in this qbank!
    if (totalTarget === 0 && resolvedExplicitOffset === null && data.items.length > 0) {
      const incomingRawIds = data.items.map((i) => i.id).filter((n) => Number.isFinite(n));
      const { data: clash } = await supabaseAdmin
        .from("questions")
        .select("id")
        .eq("qbank_id", data.qbank_id)
        .in("id", incomingRawIds.slice(0, 500))
        .limit(1);
      if ((clash ?? []).length > 0) {
        const { data: maxRow } = await supabaseAdmin
          .from("questions")
          .select("id")
          .eq("qbank_id", data.qbank_id)
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();
        const maxId = Number(maxRow?.id ?? 5000000);
        const minIn = Math.min(...incomingRawIds);
        resolvedExplicitOffset = Math.max(0, maxId + 100 - minIn);
      }
    }

    const candidateIds = new Set<number>();
    const offsetsToCheck = [
      0,
      800000,
      3500000,
      ...(typeof resolvedExplicitOffset === "number" ? [resolvedExplicitOffset] : []),
    ];
    for (const item of data.items) {
      for (const off of offsetsToCheck) {
        const cid = item.id + off;
        if (!targetIdSet.has(cid)) candidateIds.add(cid);
      }
    }
    const otherSourceIdMap = new Map<number, string>();
    const candArr = Array.from(candidateIds);
    const candChunks: number[][] = [];
    for (let i = 0; i < candArr.length; i += 500) candChunks.push(candArr.slice(i, i + 500));
    if (candChunks.length > 0 && candChunks.length <= 16) {
      const conflictPages = await Promise.all(
        candChunks.map(async (chunk) => {
          const { data: rows } = await supabaseAdmin
            .from("questions")
            .select("id, source")
            .eq("qbank_id", data.qbank_id)
            .in("id", chunk);
          return rows ?? [];
        }),
      );
      for (const page of conflictPages) {
        for (const r of page) {
          if ((r.source as string) !== targetSource) {
            otherSourceIdMap.set(r.id as number, (r.source as string) ?? "main");
          }
        }
      }
    }

    // 3. Look up referenced media filenames in parallel (capped to stay well under Cloudflare 50-subrequest limit)
    const neededMedia = new Set<string>();
    for (const item of data.items) {
      const refs = item.pre_extracted_media ?? extractMediaRefs(item);
      for (const ref of refs) {
        neededMedia.add(ref);
        neededMedia.add(`highresdefault_${ref}`);
      }
    }
    const storedMediaNames = new Set<string>();
    const neededArr = Array.from(neededMedia);
    const mediaChunks: string[][] = [];
    for (let i = 0; i < neededArr.length; i += 150) mediaChunks.push(neededArr.slice(i, i + 150));
    if (mediaChunks.length > 0 && mediaChunks.length <= 20) {
      const mediaPages = await Promise.all(
        mediaChunks.map(async (chunk) => {
          const { data: mRows } = await supabaseAdmin
            .from("qbank_media")
            .select("name")
            .eq("qbank_id", data.qbank_id)
            .in("name", chunk);
          return mRows ?? [];
        }),
      );
      for (const page of mediaPages) {
        for (const r of page) storedMediaNames.add(r.name as string);
      }
    } else if (mediaChunks.length > 20) {
      // Fallback for huge banks with 3,000+ media refs: paginate qbank_media in parallel (fewer queries)
      const { count: mCount } = await supabaseAdmin
        .from("qbank_media")
        .select("name", { count: "exact", head: true })
        .eq("qbank_id", data.qbank_id);
      const totalM = Math.min(mCount ?? 0, 20000);
      const mOffsets: number[] = [];
      for (let from = 0; from < totalM; from += 1000) mOffsets.push(from);
      const mPages = await Promise.all(
        mOffsets.map(async (from) => {
          const { data: mRows } = await supabaseAdmin
            .from("qbank_media")
            .select("name")
            .eq("qbank_id", data.qbank_id)
            .range(from, from + 999);
          return mRows ?? [];
        }),
      );
      for (const page of mPages) {
        for (const r of page) storedMediaNames.add(r.name as string);
      }
    }

    const report = analyzeImportItems({
      targetSource,
      incoming: data.items,
      existingInTargetSource,
      otherSourceIdMap,
      storedMediaNames,
      uploadedMediaNames: new Set(data.uploaded_media_names ?? []),
      explicitOffset: resolvedExplicitOffset,
      compareFullText: true,
    });
    return {
      ...report,
      dbMissingSubject: missingSubjCount ?? 0,
      dbMissingSystem: missingSysCount ?? 0,
    };
  });

/** Export a complete backup snapshot of a single source (questions + answers) for pre-import backup / rollback. */
export const exportSourceSnapshot = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; source: string }) => d)
  .handler(async ({ context, data }) => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const source = data.source.trim();
    if (!source) throw new Error("Source is required");

    const questions: any[] = [];
    for (let from = 0; from < 25000; from += 1000) {
      const { data: rows, error } = await supabaseAdmin
        .from("questions")
        .select("id, qbank_id, title, question, explanation, correct_answer, media_name, other_medias, source, subject_id, system_id")
        .eq("qbank_id", data.qbank_id)
        .eq("source", source)
        .order("id")
        .range(from, from + 999);
      if (error) throw internalError(error);
      if (!rows?.length) break;
      questions.push(...rows);
      if (rows.length < 1000) break;
    }

    const qids = questions.map((q) => q.id as number);
    const byQ = new Map<number, { answer_index: number; answer_text: string }[]>();
    for (let i = 0; i < qids.length; i += 300) {
      const { data: ans, error: aErr } = await supabaseAdmin
        .from("answers")
        .select("question_id, answer_index, answer_text")
        .eq("qbank_id", data.qbank_id)
        .in("question_id", qids.slice(i, i + 300))
        .order("answer_index");
      if (aErr) throw internalError(aErr);
      for (const a of ans ?? []) {
        const list = byQ.get(a.question_id as number) ?? [];
        list.push({ answer_index: a.answer_index as number, answer_text: a.answer_text as string });
        byQ.set(a.question_id as number, list);
      }
    }

    return {
      snapshotVersion: 1,
      createdAt: new Date().toISOString(),
      qbank_id: data.qbank_id,
      source,
      count: questions.length,
      questions: questions.map((q) => ({ ...q, answers: byQ.get(q.id as number) ?? [] })),
    };
  });

export type MediaCompareRow = {
  name: string;
  incoming_size: number;
  existing_size: number | null;
  status: "new" | "larger" | "same" | "smaller";
  existing_url: string | null;
};

/** Compare a batch of local media filenames/sizes against existing files in qbank_media. */
export const compareMediaBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; files: { name: string; size_bytes: number }[] }) => d)
  .handler(async ({ context, data }): Promise<{ rows: MediaCompareRow[] }> => {
    await assertPerm(context.supabase, context.userId, "media", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const cleanNames = data.files.map((f) => f.name.replace(/[^\w.\-]/g, "_"));
    const existingMap = new Map<string, number | null>();
    for (let i = 0; i < cleanNames.length; i += 120) {
      const { data: mRows, error } = await supabaseAdmin
        .from("qbank_media")
        .select("name, size_bytes")
        .eq("qbank_id", data.qbank_id)
        .in("name", cleanNames.slice(i, i + 120));
      if (error) throw internalError(error);
      for (const r of mRows ?? []) {
        existingMap.set((r.name as string).toLowerCase(), (r.size_bytes as number | null) ?? null);
      }
    }

    const prefix = mediaStoragePrefix(data.qbank_id);
    const rows: MediaCompareRow[] = data.files.map((f, idx) => {
      const safe = cleanNames[idx];
      const key = safe.toLowerCase();
      if (!existingMap.has(key)) {
        return { name: safe, incoming_size: f.size_bytes, existing_size: null, status: "new", existing_url: null };
      }
      const exSize = existingMap.get(key) ?? 0;
      const status: MediaCompareRow["status"] =
        f.size_bytes > exSize ? "larger" : f.size_bytes < exSize ? "smaller" : "same";
      return {
        name: safe,
        incoming_size: f.size_bytes,
        existing_size: exSize,
        status,
        existing_url: `/api/media/${prefix}${encodeURIComponent(safe)}`,
      };
    });

    return { rows };
  });

export const listPackageTaxonomy = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number }) => d)
  .handler(async ({ context, data }): Promise<{ subjects: TaxonomyRow[]; systems: TaxonomyRow[] }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: subjects, error: subjectError }, { data: systems, error: systemError }] = await Promise.all([
      supabaseAdmin.from("subjects").select("id, name, count").eq("qbank_id", data.qbank_id).order("name"),
      supabaseAdmin.from("systems").select("id, name, count").eq("qbank_id", data.qbank_id).order("name"),
    ]);
    if (subjectError) throw internalError(subjectError);
    if (systemError) throw internalError(systemError);
    return { subjects: (subjects ?? []) as TaxonomyRow[], systems: (systems ?? []) as TaxonomyRow[] };
  });

export const listQuestionSources = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: { source: string; count: number }[] }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const counts = new Map<string, number>();
    for (let from = 0; from < 50000; from += 1000) {
      const { data: rows, error } = await supabaseAdmin
        .from("questions")
        .select("source")
        .eq("qbank_id", data.qbank_id)
        .order("id")
        .range(from, from + 999);
      if (error) throw internalError(error);
      for (const row of rows ?? []) {
        const source = String(row.source ?? "main");
        counts.set(source, (counts.get(source) ?? 0) + 1);
      }
      if (!rows || rows.length < 1000) break;
    }
    return {
      rows: [...counts.entries()]
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => a.source.localeCompare(b.source)),
    };
  });

/** Remove only the reviewed questions from one source, never a whole course. */
export const deleteQuestions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; source: string; ids: number[] }) => d)
  .handler(async ({ context, data }): Promise<{ deleted: number; draft: boolean; queued: number }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const ids = [...new Set(data.ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!ids.length) return { deleted: 0, draft: false, queued: 0 };
    if (ids.length !== data.ids.length) throw new Error("The removal list contains an invalid question number");
    if (ids.length > MAX_IMPORT_CHUNK) throw new Error("Too many questions in one removal batch");
    if (!data.source.trim()) throw new Error("A source is required for removals");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft, result } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "question_delete",
      qbank_id: data.qbank_id,
      label: `Remove ${ids.length} questions from ${data.source}`,
      payload: { qbank_id: data.qbank_id, source: data.source, ids },
    });
    if (draft) return { deleted: 0, draft: true, queued: ids.length };

    const deletedIds = (result?.deletedIds ?? []) as number[];
    const { recordChanges } = await import("./content-changes.server");
    await recordChanges(
      supabaseAdmin,
      deletedIds.map((id) => ({
        entity: "question" as const,
        qbank_id: data.qbank_id,
        ref_id: id,
        action: "delete",
        label: `Question ${id}`,
        changed_by: context.userId,
      })),
    );
    return { deleted: deletedIds.length, draft: false, queued: 0 };
  });

/** Checks object existence, not merely the qbank_media index. */
export const checkPackageMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; names: string[] }) => d)
  .handler(async ({ context, data }): Promise<{ existing: string[]; missing: string[] }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    if (data.names.length > 10000) throw new Error("Too many media names in one package");
    const requested = new Set(data.names.map((name) => name.trim()).filter(Boolean));
    if (!requested.size) return { existing: [], missing: [] };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const found = new Set<string>();
    for (const folder of ["", "step1", "step3"]) {
      for (let offset = 0; offset < 100000; offset += 1000) {
        const { data: objects, error } = await supabaseAdmin.storage
          .from(MEDIA_BUCKET)
          .list(folder, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
        if (error) throw internalError(error);
        for (const object of objects ?? []) {
          if (object.id && requested.has(object.name)) found.add(object.name);
        }
        if (!objects || objects.length < 1000) break;
      }
    }
    const existing = [...requested].filter((name) => found.has(name));
    const missing = [...requested].filter((name) => !found.has(name));
    return { existing, missing };
  });

/** Decrypts one original file without recompression; test-site files stay staged. */
export const uploadPackageMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    qbank_id: number;
    filename: string;
    sourceName?: string;
    contentBase64: string;
  }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; name: string; draft: boolean; bytes: number }> => {
    await assertPerm(context.supabase, context.userId, "questions", data.qbank_id);
    const safeName = data.filename.replace(/^.*[\\/]/, "").replace(/[^\w.\-]/g, "_");
    if (!/\.[a-z0-9]{2,5}$/i.test(safeName)) throw new Error("Media needs a normal file extension");
    const encrypted = Buffer.from(data.contentBase64, "base64");
    if (!encrypted.length) throw new Error(`${safeName} is empty`);
    if (encrypted.length > MAX_UPLOAD_BYTES) throw new Error(`${safeName} is larger than 15 MB`);

    const { decryptImdMedia, looksLikePlainMedia, contentTypeFromBytes } = await import("./imd-media-crypto");
    const plain = decryptImdMedia(encrypted, [data.sourceName ?? safeName, safeName]);
    if (!looksLikePlainMedia(plain)) {
      throw new Error(`${data.sourceName ?? safeName} could not be decrypted or is not a supported media file`);
    }
    const contentType = contentTypeFromBytes(plain, "application/octet-stream");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { isDraftSite, saveDraft } = await import("./content-drafts.server");

    if (isDraftSite()) {
      const stagingPath = `package-drafts/${crypto.randomUUID()}/${safeName}`;
      const { error } = await supabaseAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(stagingPath, plain, { contentType, upsert: false });
      if (error) throw internalError(error);
      try {
        await saveDraft(supabaseAdmin, {
          entity: "media_upsert",
          qbank_id: data.qbank_id,
          ref_key: safeName,
          label: safeName,
          payload: {
            qbank_id: data.qbank_id,
            name: safeName,
            stagingPath,
            contentType,
            sizeBytes: plain.length,
          },
          created_by: context.userId,
        });
      } catch (error) {
        await supabaseAdmin.storage.from(MEDIA_BUCKET).remove([stagingPath]);
        throw error;
      }
      return { ok: true, name: safeName, draft: true, bytes: plain.length };
    }

    const { error } = await supabaseAdmin.storage
      .from(MEDIA_BUCKET)
      .upload(safeName, plain, { contentType, upsert: true });
    if (error) throw internalError(error);
    const { error: metaError } = await supabaseAdmin.from("qbank_media").upsert(
      {
        qbank_id: data.qbank_id,
        name: safeName,
        drive_file_id: "",
        size_bytes: plain.length,
      },
      { onConflict: "qbank_id,name" },
    );
    if (metaError) throw internalError(metaError);
    await recordChange(supabaseAdmin, {
      entity: "media",
      qbank_id: data.qbank_id,
      ref_key: safeName,
      label: safeName,
      changed_by: context.userId,
    });
    return { ok: true, name: safeName, draft: false, bytes: plain.length };
  });

// ============================================================================
// Subjects & systems
// ============================================================================

export type TaxonomyRow = { id: number; name: string; count: number | null };
type TaxonomyKind = "subjects" | "systems";

function taxTable(kind: string): TaxonomyKind {
  if (kind !== "subjects" && kind !== "systems") throw new Error("Unknown list");
  return kind;
}

function applySourceFilter<T>(query: T, source?: string): T {
  const src = (source ?? "").trim();
  const q: any = query;
  if (src === "AMB_HY") return q.like("source", "AMB_HY_%");
  if (src === "NBME") return q.like("source", "NBME%");
  if (src === "SA") return q.like("source", "SA%");
  if (src === "CMS") return q.like("source", "CMS_%");
  if (src) return q.eq("source", src);
  return q;
}

export const listTaxonomy = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; kind: string; source?: string }) => d)
  .handler(async ({ context, data }): Promise<{ rows: TaxonomyRow[] }> => {
    await assertPerm(context.supabase, context.userId, "subjects", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from(taxTable(data.kind))
      .select("id, name, count")
      .eq("qbank_id", data.qbank_id)
      .order("name");
    if (error) throw internalError(error);
    const base = (rows ?? []) as TaxonomyRow[];
    const src = (data.source ?? "").trim();
    if (!src) return { rows: base };

    const col = data.kind === "subjects" ? "subject_id" : "system_id";
    const counts = new Map<number, number>();
    for (let from = 0; from < 40000; from += 1000) {
      let q = supabaseAdmin
        .from("questions")
        .select(col)
        .eq("qbank_id", data.qbank_id)
        .range(from, from + 999);
      q = applySourceFilter(q, src);
      const { data: page, error: pErr } = await q;
      if (pErr) throw internalError(pErr);
      for (const r of page ?? []) {
        const id = (r as any)[col] as number | null;
        if (id != null) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      if (!page || page.length < 1000) break;
    }

    return {
      rows: base
        .map((r) => ({ ...r, count: counts.get(r.id) ?? 0 }))
        .filter((r) => (r.count ?? 0) > 0),
    };
  });

export const saveTaxonomy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; kind: string; id?: number; name: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; id: number | null; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "subjects", data.qbank_id);
    const name = data.name.trim();
    if (!name) throw new Error("Name is required");
    const table = taxTable(data.kind);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { draft, result } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "taxonomy_save",
      qbank_id: data.qbank_id,
      ref_id: data.id ?? null,
      label: `${table === "subjects" ? "Subject" : "System"}: ${name}`,
      payload: { ...data, name },
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: table === "subjects" ? "subject" : "system",
        qbank_id: data.qbank_id,
        ref_id: result?.id ?? data.id ?? null,
        label: name,
        changed_by: context.userId,
      });
    }
    return { ok: true, id: result?.id ?? data.id ?? null, draft };
  });

export const deleteTaxonomy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; kind: string; id: number }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; inUse: number; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "subjects", data.qbank_id);
    const table = taxTable(data.kind);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const column = table === "subjects" ? "subject_id" : "system_id";
    const { count } = await supabaseAdmin
      .from("questions")
      .select("id", { count: "exact", head: true })
      .eq("qbank_id", data.qbank_id)
      .eq(column, data.id);
    if ((count ?? 0) > 0) {
      throw new Error(`${count} questions still use this — move them first`);
    }

    const { draft } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "taxonomy_delete",
      qbank_id: data.qbank_id,
      ref_id: data.id,
      label: `Delete ${data.kind} ${data.id}`,
      payload: data,
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: table === "subjects" ? "subject" : "system",
        qbank_id: data.qbank_id,
        ref_id: data.id,
        action: "delete",
        label: `${data.kind} ${data.id}`,
        changed_by: context.userId,
      });
    }
    return { ok: true, inUse: 0, draft };
  });

// ============================================================================
// Topics (the title on each question)
// ============================================================================

export type TopicRow = { name: string; count: number };

export const listTopics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; search?: string; source?: string }) => d)
  .handler(async ({ context, data }): Promise<{ rows: TopicRow[] }> => {
    await assertPerm(context.supabase, context.userId, "topics", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const term = (data.search ?? "").trim().replace(/[%_,()]/g, " ");
    const src = (data.source ?? "").trim();
    const counts = new Map<string, number>();
    for (let from = 0; from < 40000; from += 1000) {
      let q = supabaseAdmin
        .from("questions")
        .select("title")
        .eq("qbank_id", data.qbank_id)
        .range(from, from + 999);
      q = applySourceFilter(q, src);
      if (term) q = q.ilike("title", `%${term}%`);
      const { data: page, error } = await q;
      if (error) throw internalError(error);
      for (const r of page ?? []) {
        const t = (r.title as string | null)?.trim();
        if (!t) continue;
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      if (!page || page.length < 1000) break;
    }

    const rows = Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return { rows };
  });

export const renameTopic = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; from: string; to: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "topics", data.qbank_id);
    const to = data.to.trim();
    if (!to) throw new Error("New name is required");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "topic_rename",
      qbank_id: data.qbank_id,
      ref_key: `${data.from}\u0000${to}`,
      label: `${data.from} \u2192 ${to}`,
      payload: { ...data, to },
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "topic",
        qbank_id: data.qbank_id,
        ref_key: `${data.from}\u0000${to}`,
        label: `${data.from} \u2192 ${to}`,
        changed_by: context.userId,
      });
    }
    return { ok: true, draft };
  });

// ============================================================================
// Courses
// ============================================================================

export type CourseRow = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  questions: number;
};

export const listCourses = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ rows: CourseRow[] }> => {
    await assertPerm(context.supabase, context.userId, "courses");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("qbanks")
      .select("id, slug, name, description")
      .order("id");
    if (error) throw internalError(error);

    const rows: CourseRow[] = [];
    for (const c of data ?? []) {
      const { count } = await supabaseAdmin
        .from("questions")
        .select("id", { count: "exact", head: true })
        .eq("qbank_id", c.id as number);
      rows.push({ ...(c as any), questions: count ?? 0 });
    }
    return { rows };
  });

export const saveCourse = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id?: number; slug: string; name: string; description: string | null }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; id: number | null; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "courses");
    const name = data.name.trim();
    const slug = data.slug.trim().toLowerCase();
    if (!name) throw new Error("Name is required");
    if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug)) {
      throw new Error("Short code must be lowercase letters, numbers or dashes");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { draft, result } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "course_save",
      ref_id: data.id ?? null,
      label: `Course: ${name}`,
      payload: { ...data, name, slug },
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "course",
        ref_id: result?.id ?? data.id ?? null,
        label: name,
        changed_by: context.userId,
      });
    }
    return { ok: true, id: result?.id ?? data.id ?? null, draft };
  });

// ============================================================================
// Media library
// ============================================================================

export type MediaRow = { name: string; size_bytes: number | null };

export const listMedia = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; search?: string; source?: string; limit?: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: MediaRow[]; total: number }> => {
    await assertPerm(context.supabase, context.userId, "media", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const limit = Math.min(Math.max(data.limit ?? 60, 1), 200);
    const term = (data.search ?? "").trim().replace(/[%_,()]/g, " ");
    const src = (data.source ?? "").trim();

    if (!src) {
      let query = supabaseAdmin
        .from("qbank_media")
        .select("name, size_bytes", { count: "exact" })
        .eq("qbank_id", data.qbank_id);
      if (term) query = query.ilike("name", `%${term}%`);

      const { data: rows, error, count } = await query.order("name").range(0, limit - 1);
      if (error) throw internalError(error);
      return { rows: (rows ?? []) as MediaRow[], total: count ?? 0 };
    }

    // Source-scoped media: collect unique media names referenced by questions in this source
    const names = new Set<string>();
    const imgRe = /\/api\/media\/([^"'?\s>]+)|(?:src|href)=["']([^"'/?\s>]+\.(?:png|jpe?g|gif|webp|svg|mp4))["']/gi;
    for (let from = 0; from < 25000; from += 1000) {
      let q = supabaseAdmin
        .from("questions")
        .select("media_name, other_medias, question, explanation")
        .eq("qbank_id", data.qbank_id)
        .range(from, from + 999);
      q = applySourceFilter(q, src);
      const { data: page, error: pErr } = await q;
      if (pErr) throw internalError(pErr);
      for (const r of page ?? []) {
        for (const field of [r.media_name, r.other_medias]) {
          if (field) {
            for (const part of String(field).split(/[;,|\n\r\t]+/)) {
              const p = part.trim();
              if (p) names.add(p);
            }
          }
        }
        for (const html of [r.question, r.explanation]) {
          if (!html) continue;
          let m: RegExpExecArray | null;
          imgRe.lastIndex = 0;
          while ((m = imgRe.exec(html as string)) !== null) {
            const raw = decodeURIComponent((m[1] ?? m[2] ?? "").split("/").pop() ?? "").trim();
            if (raw) names.add(raw);
          }
        }
      }
      if (!page || page.length < 1000) break;
    }

    const lowerTerm = term.toLowerCase();
    const filtered = Array.from(names)
      .filter((n) => !n.startsWith("http") && (!lowerTerm || n.toLowerCase().includes(lowerTerm)))
      .sort((a, b) => a.localeCompare(b));
    const slice = filtered.slice(0, limit);

    const sizeMap = new Map<string, number | null>();
    if (slice.length > 0) {
      const { data: meta } = await supabaseAdmin
        .from("qbank_media")
        .select("name, size_bytes")
        .eq("qbank_id", data.qbank_id)
        .in("name", slice);
      for (const m of meta ?? []) sizeMap.set(m.name as string, (m.size_bytes as number | null) ?? null);
    }

    return {
      rows: slice.map((name) => ({ name, size_bytes: sizeMap.get(name) ?? null })),
      total: filtered.length,
    };
  });

export const deleteMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number; name: string }) => d)
  .handler(async ({ context, data }): Promise<{ ok: true; usedBy: number; draft: boolean }> => {
    await assertPerm(context.supabase, context.userId, "media", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { count } = await supabaseAdmin
      .from("questions")
      .select("id", { count: "exact", head: true })
      .eq("qbank_id", data.qbank_id)
      .eq("media_name", data.name);
    if ((count ?? 0) > 0) throw new Error(`${count} questions still use this image`);

    const { draft } = await draftOrApply(supabaseAdmin, context.userId, {
      entity: "media_delete",
      qbank_id: data.qbank_id,
      ref_key: data.name,
      label: `Delete image ${data.name}`,
      payload: data,
    });
    if (!draft) {
      await recordChange(supabaseAdmin, {
        entity: "media",
        qbank_id: data.qbank_id,
        ref_key: data.name,
        action: "delete",
        label: data.name,
        changed_by: context.userId,
      });
    }
    return { ok: true, usedBy: 0, draft };
  });

export type MissingMediaRow = { question_id: number; name: string };

export const findMissingMedia = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { qbank_id: number }) => d)
  .handler(async ({ context, data }): Promise<{ rows: MissingMediaRow[] }> => {
    await assertPerm(context.supabase, context.userId, "media", data.qbank_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const known = new Set<string>();
    for (let from = 0; from < 60000; from += 1000) {
      const { data: page, error } = await supabaseAdmin
        .from("qbank_media")
        .select("name")
        .eq("qbank_id", data.qbank_id)
        .range(from, from + 999);
      if (error) throw internalError(error);
      for (const r of page ?? []) known.add((r.name as string).toLowerCase());
      if (!page || page.length < 1000) break;
    }

    const rows: MissingMediaRow[] = [];
    for (let from = 0; from < 40000 && rows.length < 500; from += 1000) {
      const { data: page, error } = await supabaseAdmin
        .from("questions")
        .select("id, media_name")
        .eq("qbank_id", data.qbank_id)
        .not("media_name", "is", null)
        .range(from, from + 999);
      if (error) throw internalError(error);
      for (const r of page ?? []) {
        const raw = (r.media_name as string | null)?.trim();
        if (!raw) continue;
        for (const part of raw.split(/[;,|\n\r\t]+/)) {
          const name = part.trim();
          if (name && !known.has(name.toLowerCase())) {
            rows.push({ question_id: r.id as number, name });
          }
        }
      }
      if (!page || page.length < 1000) break;
    }
    return { rows };
  });
