import initSqlJs from "sql.js";
import type { Database, SqlJsStatic } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import type { ExportedQuestion, ImportItem } from "@/lib/admin-content.functions";

export type PackageReference = {
  ref_title: string | null;
  ref_link: string | null;
  ref_type: number | null;
};

export type PackageQuestion = ImportItem & {
  originalId: number;
  subject_name?: string | null;
  system_name?: string | null;
  ppl_taken?: number | null;
  corr_taken?: number | null;
  question_type?: number | null;
  question_format_type?: number | null;
  answers?: { answer_index: number; answer_text: string; correct_percentage?: number | null }[];
  refs?: PackageReference[];
};

export type ParsedPackage = {
  format: string;
  questions: PackageQuestion[];
  mediaNames: string[];
  encryptedCells: number;
};

export type PlanItem = {
  action: "add" | "update" | "unchanged";
  item: PackageQuestion;
  matchedBy: "id" | "wording";
};

export type UpdatePlan = {
  additions: PlanItem[];
  updates: PlanItem[];
  unchanged: PlanItem[];
  removals: ExportedQuestion[];
  conflicts: string[];
};

const V2_KEY_MATERIAL = "YHYZYNVLBEKPQCGDWFNPDAAIO";
const MEDIA_PATTERN = /[\w./-]+\.(?:jpe?g|png|gif|webp|svg|mp3|mp4|ogg|wav|flac)/gi;

function cleanName(value: string): string {
  return value.trim().replace(/^.*[\\/]/, "");
}

export function normalizeWording(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function comparable(value: unknown): unknown {
  if (value == null || value === "") return null;
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  return value;
}

function questionFingerprint(item: ImportItem): string {
  return JSON.stringify({
    title: comparable(item.title),
    question: comparable(item.question),
    explanation: comparable(item.explanation),
    correct_answer: item.correct_answer ?? null,
    ppl_taken: (item as PackageQuestion).ppl_taken ?? null,
    corr_taken: (item as PackageQuestion).corr_taken ?? null,
    question_type: (item as PackageQuestion).question_type ?? null,
    question_format_type: (item as PackageQuestion).question_format_type ?? null,
    media_name: comparable(item.media_name),
    other_medias: comparable(item.other_medias),
    subject_id: item.subject_id ?? null,
    system_id: item.system_id ?? null,
    answers: (item.answers ?? []).map((a) => [
      a.answer_index,
      comparable(a.answer_text),
      "correct_percentage" in a ? a.correct_percentage ?? null : null,
    ]),
    refs: ((item as PackageQuestion).refs ?? []).map((r) => [
      comparable(r.ref_title),
      comparable(r.ref_link),
      r.ref_type ?? null,
    ]),
  });
}

/**
 * Matches by stable question number first, then by exact normalized wording.
 * Wording matches reuse the existing number so attempts and bookmarks survive.
 */
export function buildUpdatePlan(
  incoming: PackageQuestion[],
  existing: ExportedQuestion[],
): UpdatePlan {
  const existingById = new Map(existing.map((q) => [Number(q.id), q]));
  const existingIdsByWording = new Map<string, number[]>();
  for (const q of existing) {
    const key = normalizeWording(q.question);
    if (!key) continue;
    const ids = existingIdsByWording.get(key) ?? [];
    ids.push(Number(q.id));
    existingIdsByWording.set(key, ids);
  }

  const plan: UpdatePlan = {
    additions: [],
    updates: [],
    unchanged: [],
    removals: [],
    conflicts: [],
  };
  const matchedExistingIds = new Set<number>();
  const incomingIds = new Set<number>();

  for (const original of incoming) {
    if (!Number.isSafeInteger(original.id) || original.id <= 0) {
      plan.conflicts.push(`Package question ${original.originalId} has an invalid resulting number`);
      continue;
    }
    if (incomingIds.has(original.id)) {
      plan.conflicts.push(`More than one package question resolves to #${original.id}`);
      continue;
    }
    incomingIds.add(original.id);

    let item = original;
    let match = existingById.get(original.id);
    let matchedBy: "id" | "wording" = "id";

    if (!match) {
      const wordingIds = existingIdsByWording.get(normalizeWording(original.question)) ?? [];
      if (wordingIds.length > 1) {
        plan.conflicts.push(
          `Package question ${original.originalId} matches several existing questions by wording`,
        );
        continue;
      }
      if (wordingIds.length === 1) {
        const existingId = wordingIds[0]!;
        match = existingById.get(existingId);
        item = { ...original, id: existingId };
        matchedBy = "wording";
      }
    }

    if (!match) {
      plan.additions.push({ action: "add", item, matchedBy: "id" });
      continue;
    }

    matchedExistingIds.add(match.id);
    const planItem = { action: "unchanged" as const, item, matchedBy };
    if (questionFingerprint(item) === questionFingerprint(match)) {
      plan.unchanged.push(planItem);
    } else {
      plan.updates.push({ ...planItem, action: "update" });
    }
  }

  plan.removals = existing.filter((q) => !matchedExistingIds.has(q.id));
  return plan;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot decompress the package; use a current Chrome or Edge");
  }
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function makeV2Key(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(V2_KEY_MATERIAL));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["decrypt"]);
}

async function decryptCell(
  value: unknown,
  context: string,
  key: CryptoKey,
  counter: { value: number },
): Promise<unknown> {
  if (typeof value !== "string" || !value.startsWith("v2:")) return value;
  const bytes = base64ToBytes(value.slice(3).trim());
  if (bytes.length < 30) throw new Error(`Encrypted field ${context} is truncated`);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(2, 14),
      additionalData: new TextEncoder().encode(`${context}|128`),
      tagLength: 128,
    },
    key,
    bytes.slice(14),
  );
  counter.value++;
  let output: Uint8Array = new Uint8Array(plain);
  if ((bytes[1]! & 1) !== 0) output = await gunzip(output);
  return new TextDecoder().decode(output);
}

type Row = Record<string, unknown>;

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function rowsFromTable(db: Database, table: string | undefined): Row[] {
  if (!table) return [];
  const result = db.exec(`SELECT * FROM ${quoteIdentifier(table)}`);
  const first = result[0];
  if (!first) return [];
  return first.values.map((values) =>
    Object.fromEntries(first.columns.map((column, index) => [column, values[index]])),
  );
}

function value(row: Row, ...aliases: string[]): unknown {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    const hit = entries.find(([key]) => key.toLowerCase() === alias.toLowerCase());
    if (hit) return hit[1];
  }
  return null;
}

function numberValue(input: unknown): number | null {
  if (input == null || input === "") return null;
  const n = Number(input);
  return Number.isFinite(n) ? n : null;
}

function stringValue(input: unknown): string | null {
  return input == null ? null : String(input);
}

function firstTaxonomyId(input: unknown): number | null {
  const first = String(input ?? "").split(",")[0]?.trim();
  return first ? numberValue(first) : null;
}

function findTable(tables: string[], ...candidates: string[]): string | undefined {
  return tables.find((table) => candidates.some((name) => name.toLowerCase() === table.toLowerCase()));
}

export function mediaReferences(questions: PackageQuestion[]): string[] {
  const names = new Set<string>();
  for (const q of questions) {
    const values = [
      q.media_name,
      q.other_medias,
      q.question,
      q.explanation,
      ...(q.answers ?? []).map((a) => a.answer_text),
    ];
    for (const raw of values) {
      for (const match of String(raw ?? "").matchAll(MEDIA_PATTERN)) {
        const name = cleanName(match[0]);
        if (name) names.add(name);
      }
    }
  }
  return [...names].sort();
}

export async function parseQbankDatabase(
  bytes: Uint8Array,
  options: { source: string; idOffset: number },
  onProgress?: (message: string) => void,
): Promise<ParsedPackage> {
  onProgress?.("Opening the SQLite package…");
  const SQL: SqlJsStatic = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new SQL.Database(bytes);
  try {
    const tableRows = rowsFromTable(db, "sqlite_master");
    const tables = tableRows
      .filter((row) => value(row, "type") === "table")
      .map((row) => String(value(row, "name") ?? ""));
    const questionsTable = findTable(tables, "Questions", "questions");
    if (!questionsTable) throw new Error("No Questions table was found in this database");

    const answersTable = findTable(tables, "Answers", "answers");
    const refsTable = findTable(tables, "Refs", "refs", "References", "references");
    const subjectsTable = findTable(tables, "Subjects", "subjects");
    const systemsTable = findTable(tables, "Systems", "systems");
    const questionRows = rowsFromTable(db, questionsTable);
    if (!questionRows.length) throw new Error("The Questions table is empty");

    const subjectNames = new Map<number, string>();
    const systemNames = new Map<number, string>();
    for (const row of rowsFromTable(db, subjectsTable)) {
      const id = numberValue(value(row, "id", "subject_id", "subjectId"));
      const name = stringValue(value(row, "name", "subject", "subject_name"));
      if (id != null && name) subjectNames.set(id, name);
    }
    for (const row of rowsFromTable(db, systemsTable)) {
      const id = numberValue(value(row, "id", "system_id", "systemId"));
      const name = stringValue(value(row, "name", "system", "system_name"));
      if (id != null && name) systemNames.set(id, name);
    }

    const key = await makeV2Key();
    const counter = { value: 0 };
    const questions: PackageQuestion[] = [];
    let encryptedDetected = false;

    for (let index = 0; index < questionRows.length; index++) {
      const row = questionRows[index]!;
      const originalId = numberValue(value(row, "id", "question_id", "questionId"));
      if (originalId == null) throw new Error("Every question needs a numeric id");
      const context = String(originalId);
      const decrypt = (input: unknown) => decryptCell(input, context, key, counter);
      if (Object.values(row).some((cell) => typeof cell === "string" && cell.startsWith("v2:"))) {
        encryptedDetected = true;
      }
      const question = String(await decrypt(value(row, "question", "stem", "question_text")) ?? "");
      if (!question.trim()) throw new Error(`Question ${originalId} has no question text`);
      const subjectId = firstTaxonomyId(value(row, "subId", "subject_id", "subjectId"));
      const systemId = firstTaxonomyId(value(row, "sysId", "system_id", "systemId"));
      const subjectName = subjectId == null ? null : subjectNames.get(subjectId) ?? null;
      const systemName = systemId == null ? null : systemNames.get(systemId) ?? null;
      const id = originalId + options.idOffset;
      questions.push({
        id,
        originalId,
        title: stringValue(await decrypt(value(row, "title", "topic"))),
        question,
        explanation: stringValue(await decrypt(value(row, "explanation", "rationale"))),
        correct_answer: numberValue(value(row, "corrAns", "correct_answer", "correctAnswer")),
        media_name: stringValue(value(row, "mediaName", "media_name")),
        other_medias: stringValue(value(row, "otherMedias", "other_medias")),
        source: options.source,
        subject_id: null,
        system_id: null,
        subject_name: subjectName && subjectName !== "All Subjects" ? subjectName : null,
        system_name: systemName && systemName !== "All Systems" ? systemName : null,
        ppl_taken: numberValue(value(row, "pplTaken", "ppl_taken")),
        corr_taken: numberValue(value(row, "corrTaken", "corr_taken")),
        question_type: numberValue(value(row, "questionType", "question_type")) ?? 0,
        question_format_type: numberValue(value(row, "questionFormatType", "question_format_type")) ?? 0,
        answers: [],
        refs: [],
      });
      if (index % 50 === 0 || index === questionRows.length - 1) {
        onProgress?.(`Decrypted and read ${index + 1} of ${questionRows.length} questions…`);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }

    const byOriginalId = new Map(questions.map((q) => [q.originalId, q]));
    const answerRows = rowsFromTable(db, answersTable);
    for (let index = 0; index < answerRows.length; index++) {
      const row = answerRows[index]!;
      const questionId = numberValue(value(row, "qId", "question_id", "questionId"));
      if (questionId == null) continue;
      const question = byOriginalId.get(questionId);
      if (!question) continue;
      const text = String(
        (await decryptCell(value(row, "answerText", "answer_text", "text"), String(questionId), key, counter)) ?? "",
      );
      question.answers!.push({
        answer_index: numberValue(value(row, "answerId", "answer_index", "answerIndex")) ?? question.answers!.length,
        answer_text: text,
        correct_percentage: numberValue(value(row, "correctPercentage", "correct_percentage")),
      });
      if (index % 250 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    for (const row of rowsFromTable(db, refsTable)) {
      const questionId = numberValue(value(row, "qId", "question_id", "questionId"));
      if (questionId == null) continue;
      const question = byOriginalId.get(questionId);
      if (!question) continue;
      question.refs!.push({
        ref_title: stringValue(
          await decryptCell(value(row, "refTitle", "ref_title", "title"), String(questionId), key, counter),
        ),
        ref_link: stringValue(
          await decryptCell(value(row, "refLink", "ref_link", "link"), String(questionId), key, counter),
        ),
        ref_type: numberValue(value(row, "refType", "ref_type", "type")),
      });
    }

    for (const question of questions) {
      question.answers!.sort((a, b) => a.answer_index - b.answer_index);
      if (!question.answers!.length) throw new Error(`Question ${question.originalId} has no answer choices`);
      if (
        question.correct_answer != null &&
        !question.answers!.some((a) => a.answer_index === question.correct_answer)
      ) {
        throw new Error(`Question ${question.originalId} points to a missing correct answer`);
      }
    }

    return {
      format: encryptedDetected ? "Amboss encrypted SQLite (v2)" : "Plain / compatible SQLite",
      questions,
      mediaNames: mediaReferences(questions),
      encryptedCells: counter.value,
    };
  } finally {
    db.close();
  }
}
