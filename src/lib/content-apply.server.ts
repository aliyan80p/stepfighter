/**
 * Applying a content change to the real tables.
 *
 * Every admin content edit is described as a small payload. On the live site
 * the payload is applied straight away; on the test site it is parked in
 * `content_drafts` and applied by this same code when someone presses
 * "Publish to live".
 */
import { internalError } from "./errors";

const MEDIA_BUCKET = "qbank-media-plain";

export function htmlToPlain(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type DraftEntity =
  | "question"
  | "question_import"
  | "question_delete"
  | "source_prune"
  | "media_upsert"
  | "library_upsert"
  | "library_delete"
  | "taxonomy_save"
  | "taxonomy_delete"
  | "topic_rename"
  | "course_save"
  | "media_delete";

function taxTable(kind: string): "subjects" | "systems" {
  if (kind !== "subjects" && kind !== "systems") throw new Error("Unknown list");
  return kind;
}

async function applyQuestion(admin: any, p: any) {
  const { error } = await admin
    .from("questions")
    .update({
      title: p.title,
      question: p.question,
      explanation: p.explanation,
      correct_answer: p.correct_answer,
      media_name: p.media_name,
      other_medias: p.other_medias,
    })
    .eq("qbank_id", p.qbank_id)
    .eq("id", p.id);
  if (error) throw internalError(error);

  const { data: existing, error: exErr } = await admin
    .from("answers")
    .select("id")
    .eq("qbank_id", p.qbank_id)
    .eq("question_id", p.id);
  if (exErr) throw internalError(exErr);

  const keepIds = (p.answers ?? [])
    .map((a: any) => a.id)
    .filter((v: any): v is number => typeof v === "number");
  const toDelete = (existing ?? [])
    .map((r: any) => r.id as number)
    .filter((id: number) => !keepIds.includes(id));
  if (toDelete.length) {
    const { error: delErr } = await admin
      .from("answers")
      .delete()
      .eq("qbank_id", p.qbank_id)
      .eq("question_id", p.id)
      .in("id", toDelete);
    if (delErr) throw internalError(delErr);
  }

  let nextId: number | null = null;
  if ((p.answers ?? []).some((a: any) => typeof a.id !== "number")) {
    const { data: maxRow } = await admin
      .from("answers")
      .select("id")
      .eq("qbank_id", p.qbank_id)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    nextId = ((maxRow?.id as number) ?? 0) + 1;
  }

  const rows = (p.answers ?? []).map((a: any) => ({
    id: typeof a.id === "number" ? a.id : (nextId = (nextId ?? 1) + 1) - 1,
    question_id: p.id,
    qbank_id: p.qbank_id,
    answer_index: a.answer_index,
    answer_text: a.answer_text,
  }));
  if (rows.length) {
    const { error: upErr } = await admin.from("answers").upsert(rows, { onConflict: "qbank_id,id" });
    if (upErr) throw internalError(upErr);
  }
}

async function resolveTaxonomy(
  admin: any,
  table: "subjects" | "systems",
  qbankId: number,
  names: string[],
): Promise<Map<string, number>> {
  const { data: rows, error } = await admin
    .from(table)
    .select("id, name")
    .eq("qbank_id", qbankId);
  if (error) throw internalError(error);
  const byName = new Map<string, number>();
  let nextId = 0;
  for (const row of rows ?? []) {
    byName.set(String(row.name).trim().toLowerCase(), Number(row.id));
    nextId = Math.max(nextId, Number(row.id));
  }
  const toInsert: { id: number; qbank_id: number; name: string; count: number }[] = [];
  for (const rawName of [...new Set(names.map((name) => name.trim()).filter(Boolean))]) {
    const key = rawName.toLowerCase();
    if (key === "all subjects" || key === "all systems" || byName.has(key)) continue;
    nextId++;
    toInsert.push({ id: nextId, qbank_id: qbankId, name: rawName, count: 0 });
    byName.set(key, nextId);
  }
  if (toInsert.length) {
    const { error: insertError } = await admin.from(table).insert(toInsert);
    if (insertError) throw internalError(insertError);
  }
  return byName;
}

async function refreshTaxonomyCounts(
  admin: any,
  qbankId: number,
  _rows: { subject_id: number | null; system_id: number | null }[],
) {
  const { error } = await admin.rpc("refresh_qbank_taxonomy_counts", { p_qbank_id: qbankId });
  if (error) throw internalError(error);
}

async function applyImport(admin: any, p: any): Promise<{ added: number; updated: number; skipped: number }> {
  const items: any[] = p.items ?? [];
  if (!items.length) return { added: 0, updated: 0, skipped: 0 };
  const targetSource: string | null = typeof p.target_source === "string" && p.target_source.trim()
    ? p.target_source.trim()
    : null;

  const ids = items.map((i) => Number(i.id));
  const { data: existingRows, error: exErr } = await admin
    .from("questions")
    .select("id, source, title, subject_id, system_id, media_name, other_medias")
    .eq("qbank_id", p.qbank_id)
    .in("id", ids);
  if (exErr) throw internalError(exErr);
  const existingById = new Map<number, any>(
    (existingRows ?? []).map((r: any) => [Number(r.id), r]),
  );
  const existingSourceById = new Map<number, string>(
    (existingRows ?? []).map((r: any) => [Number(r.id), String(r.source ?? "main")]),
  );
  const existing = new Set<number>(existingSourceById.keys());
  const collision = items.find((item) => {
    const existingSource = existingSourceById.get(Number(item.id));
    const expectedSource = targetSource ?? String(item.source ?? "main");
    return existingSource != null && existingSource !== expectedSource;
  });
  if (collision) {
    throw new Error(
      `Question #${collision.id} already belongs to ${existingSourceById.get(Number(collision.id))}; choose a different source or number offset`,
    );
  }

  const toWrite = items.filter((i) => p.mode === "all" || !existing.has(Number(i.id)));
  const skipped = items.length - toWrite.length;
  if (!toWrite.length) return { added: 0, updated: 0, skipped };

  const [subjects, systems] = await Promise.all([
    resolveTaxonomy(admin, "subjects", p.qbank_id, toWrite.map((i) => String(i.subject_name ?? ""))),
    resolveTaxonomy(admin, "systems", p.qbank_id, toWrite.map((i) => String(i.system_name ?? ""))),
  ]);
  const rows = toWrite.map((i) => {
    const prev = existingById.get(Number(i.id));
    return {
      id: Number(i.id),
      qbank_id: p.qbank_id,
      title: i.title ?? prev?.title ?? null,
      question: String(i.question ?? ""),
      explanation: i.explanation ?? null,
      correct_answer: i.correct_answer ?? null,
      media_name: i.media_name ?? prev?.media_name ?? null,
      other_medias: i.other_medias ?? prev?.other_medias ?? null,
      source: targetSource ?? i.source ?? "main",
      subject_id:
        i.subject_id ??
        subjects.get(String(i.subject_name ?? "").trim().toLowerCase()) ??
        prev?.subject_id ??
        null,
      system_id:
        i.system_id ??
        systems.get(String(i.system_name ?? "").trim().toLowerCase()) ??
        prev?.system_id ??
        null,
      ppl_taken: i.ppl_taken ?? null,
      corr_taken: i.corr_taken ?? null,
      question_type: i.question_type ?? 0,
      question_format_type: i.question_format_type ?? 0,
    };
  });
  const { error: upErr } = await admin.from("questions").upsert(rows, { onConflict: "qbank_id,id" });
  if (upErr) throw internalError(upErr);

  const withAnswers = toWrite.filter((i) => (i.answers ?? []).length);
  if (withAnswers.length) {
    const writeIds = withAnswers.map((i) => Number(i.id));
    const { error: delErr } = await admin
      .from("answers")
      .delete()
      .eq("qbank_id", p.qbank_id)
      .in("question_id", writeIds);
    if (delErr) throw internalError(delErr);

    const { data: maxRow } = await admin
      .from("answers")
      .select("id")
      .eq("qbank_id", p.qbank_id)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    let nextId = ((maxRow?.id as number) ?? 0) + 1;

    const answerRows = withAnswers.flatMap((i) =>
      (i.answers ?? []).map((a: any, idx: number) => ({
        id: nextId++,
        qbank_id: p.qbank_id,
        question_id: Number(i.id),
        answer_index: typeof a.answer_index === "number" ? a.answer_index : idx,
        answer_text: String(a.answer_text ?? ""),
        correct_percentage: a.correct_percentage ?? null,
      })),
    );
    const { error: aErr } = await admin.from("answers").upsert(answerRows, { onConflict: "qbank_id,id" });
    if (aErr) throw internalError(aErr);
  }

  if (writeReferencesSupported(toWrite)) {
    const writeIds = toWrite.map((i) => Number(i.id));
    const { error: deleteRefsError } = await admin
      .from("refs")
      .delete()
      .eq("qbank_id", p.qbank_id)
      .in("question_id", writeIds);
    if (deleteRefsError) throw internalError(deleteRefsError);
    const { data: maxRef } = await admin
      .from("refs")
      .select("id")
      .eq("qbank_id", p.qbank_id)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    let nextRefId = ((maxRef?.id as number) ?? 0) + 1;
    const refRows = toWrite.flatMap((i) =>
      (i.refs ?? []).map((r: any) => ({
        id: nextRefId++,
        qbank_id: p.qbank_id,
        question_id: Number(i.id),
        ref_title: r.ref_title ?? null,
        ref_link: r.ref_link ?? null,
        ref_type: r.ref_type ?? null,
      })),
    );
    if (refRows.length) {
      const { error: refsError } = await admin.from("refs").insert(refRows);
      if (refsError) throw internalError(refsError);
    }
  }

  await refreshTaxonomyCounts(admin, p.qbank_id, rows);
  const added = toWrite.filter((i) => !existing.has(Number(i.id))).length;
  return { added, updated: toWrite.length - added, skipped };
}

function writeReferencesSupported(items: any[]): boolean {
  return items.some((item) => Array.isArray(item.refs));
}

async function applyLibraryUpsert(admin: any, p: any): Promise<number> {
  if (typeof p.id === "number") {
    const { error } = await admin
      .from("library_docs")
      .update({ title: p.title, html: p.html, plain: htmlToPlain(p.html) })
      .eq("id", p.id);
    if (error) throw internalError(error);
    return p.id;
  }
  const { data: maxRow } = await admin
    .from("library_docs")
    .select("id")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const id = ((maxRow?.id as number) ?? 0) + 1;
  const { error } = await admin.from("library_docs").insert({
    id,
    qbank_id: p.qbank_id,
    title: p.title,
    html: p.html,
    plain: htmlToPlain(p.html),
    path: null,
  });
  if (error) throw internalError(error);
  return id;
}

async function applyTaxonomySave(admin: any, p: any): Promise<number> {
  const table = taxTable(p.kind);
  if (typeof p.id === "number") {
    const { error } = await admin
      .from(table)
      .update({ name: p.name })
      .eq("qbank_id", p.qbank_id)
      .eq("id", p.id);
    if (error) throw internalError(error);
    return p.id;
  }
  const { data: maxRow } = await admin
    .from(table)
    .select("id")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const id = ((maxRow?.id as number) ?? 0) + 1;
  const { error } = await admin.from(table).insert({ id, name: p.name, qbank_id: p.qbank_id, count: 0 });
  if (error) throw internalError(error);
  return id;
}

async function applyCourseSave(admin: any, p: any): Promise<number> {
  if (typeof p.id === "number") {
    const { error } = await admin
      .from("qbanks")
      .update({ slug: p.slug, name: p.name, description: p.description })
      .eq("id", p.id);
    if (error) throw internalError(error);
    return p.id;
  }
  const { data: maxRow } = await admin
    .from("qbanks")
    .select("id")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const id = ((maxRow?.id as number) ?? 0) + 1;
  const { error } = await admin
    .from("qbanks")
    .insert({ id, slug: p.slug, name: p.name, description: p.description });
  if (error) throw internalError(error);
  return id;
}

/** Writes one change into the real tables. Returns anything the caller needs back. */
export async function applyChange(admin: any, entity: DraftEntity, payload: any): Promise<any> {
  switch (entity) {
    case "question":
      await applyQuestion(admin, payload);
      return { ok: true };
    case "question_import":
      return applyImport(admin, payload);
    case "source_prune": {
      const ids: number[] = Array.isArray(payload.ids)
        ? payload.ids.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
        : [];
      const src = String(payload.target_source ?? "").trim();
      if (!src || !ids.length) return { removed: 0 };
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { error } = await admin
          .from("questions")
          .delete()
          .eq("qbank_id", payload.qbank_id)
          .eq("source", src)
          .in("id", chunk);
        if (error) throw internalError(error);
      }
      await refreshTaxonomyCounts(admin, payload.qbank_id, []);
      return { removed: ids.length };
    }
    case "question_delete": {
      const requested = (payload.ids ?? []).map(Number);
      const { data: matching, error: findError } = await admin
        .from("questions")
        .select("id")
        .eq("qbank_id", payload.qbank_id)
        .eq("source", payload.source)
        .in("id", requested);
      if (findError) throw internalError(findError);
      const ids = (matching ?? []).map((row: any) => Number(row.id));
      if (ids.length) {
        const { error: answersError } = await admin
          .from("answers")
          .delete()
          .eq("qbank_id", payload.qbank_id)
          .in("question_id", ids);
        if (answersError) throw internalError(answersError);
        const { error } = await admin
          .from("questions")
          .delete()
          .eq("qbank_id", payload.qbank_id)
          .eq("source", payload.source)
          .in("id", ids);
        if (error) throw internalError(error);
      }
      return { ok: true, deleted: ids.length, deletedIds: ids };
    }
    case "media_upsert": {
      const { data: blob, error: downloadError } = await admin.storage
        .from(MEDIA_BUCKET)
        .download(payload.stagingPath);
      if (downloadError) throw internalError(downloadError);
      const bytes = Buffer.from(await blob.arrayBuffer());
      const { error: uploadError } = await admin.storage
        .from(MEDIA_BUCKET)
        .upload(payload.name, bytes, {
          contentType: payload.contentType || blob.type || "application/octet-stream",
          upsert: true,
        });
      if (uploadError) throw internalError(uploadError);
      const { error: metaError } = await admin.from("qbank_media").upsert(
        {
          qbank_id: payload.qbank_id,
          name: payload.name,
          drive_file_id: "",
          size_bytes: bytes.length,
        },
        { onConflict: "qbank_id,name" },
      );
      if (metaError) throw internalError(metaError);
      await admin.storage.from(MEDIA_BUCKET).remove([payload.stagingPath]);
      return { ok: true, name: payload.name };
    }
    case "library_upsert":
      return { ok: true, id: await applyLibraryUpsert(admin, payload) };
    case "library_delete": {
      await admin.from("library_toc").update({ doc_id: null }).eq("doc_id", payload.id);
      const { error } = await admin.from("library_docs").delete().eq("id", payload.id);
      if (error) throw internalError(error);
      return { ok: true };
    }
    case "taxonomy_save":
      return { ok: true, id: await applyTaxonomySave(admin, payload) };
    case "taxonomy_delete": {
      const table = taxTable(payload.kind);
      const { error } = await admin
        .from(table)
        .delete()
        .eq("qbank_id", payload.qbank_id)
        .eq("id", payload.id);
      if (error) throw internalError(error);
      return { ok: true };
    }
    case "topic_rename": {
      const { error } = await admin
        .from("questions")
        .update({ title: payload.to })
        .eq("qbank_id", payload.qbank_id)
        .eq("title", payload.from);
      if (error) throw internalError(error);
      return { ok: true };
    }
    case "course_save":
      return { ok: true, id: await applyCourseSave(admin, payload) };
    case "media_delete": {
      await admin.storage.from(MEDIA_BUCKET).remove([payload.name]);
      const { error } = await admin
        .from("qbank_media")
        .delete()
        .eq("qbank_id", payload.qbank_id)
        .eq("name", payload.name);
      if (error) throw internalError(error);
      return { ok: true };
    }
    default:
      throw new Error("Unknown change type");
  }
}
