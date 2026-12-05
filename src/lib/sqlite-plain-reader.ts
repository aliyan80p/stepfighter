/**
 * Client-side plain SQLite (.db / .sqlite) reader for standard QBank schemas.
 * Reads unencrypted `questions` and `answers` tables into StepFighter's ImportItem[] format.
 */
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import type { ImportItem } from "./admin-content.functions";

let sqlPromise: ReturnType<typeof initSqlJs> | null = null;

function getSql() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({ locateFile: () => wasmUrl });
  }
  return sqlPromise;
}

function queryRows(db: any, sql: string): Record<string, any>[] {
  const res = db.exec(sql);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row: any[]) => {
    const obj: Record<string, any> = {};
    columns.forEach((col: string, i: number) => {
      obj[col.toLowerCase()] = row[i];
    });
    return obj;
  });
}

function pickStr(row: Record<string, any>, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
  }
  return null;
}

function pickNum(row: Record<string, any>, keys: string[]): number | null {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && v !== "") {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export async function parsePlainSqliteQuestions(
  buffer: ArrayBuffer,
): Promise<{ items: ImportItem[]; tables: string[] }> {
  const SQL = await getSql();
  const db = new SQL.Database(new Uint8Array(buffer));
  try {
    const tableRows = queryRows(
      db,
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    const tables = tableRows.map((r) => String(r.name));
    const lowerMap = new Map(tables.map((t) => [t.toLowerCase(), t]));

    const qTable =
      lowerMap.get("questions") ??
      lowerMap.get("question") ??
      tables.find((t) => /question/i.test(t));
    if (!qTable) {
      throw new Error(`No questions table found in SQLite file. Tables present: ${tables.join(", ") || "none"}`);
    }

    const qRows = queryRows(db, `SELECT * FROM "${qTable.replace(/"/g, '""')}"`);
    if (!qRows.length) throw new Error(`Table "${qTable}" contains 0 rows.`);

    // Optional answers / choices table
    const aTable =
      lowerMap.get("answers") ??
      lowerMap.get("answer") ??
      lowerMap.get("choices") ??
      tables.find((t) => /^(answers|choices)/i.test(t));

    const answersByQ = new Map<
      number,
      { answer_index: number; answer_text: string; correct_percentage: number | null; is_correct?: boolean }[]
    >();
    if (aTable) {
      const aRows = queryRows(db, `SELECT * FROM "${aTable.replace(/"/g, '""')}"`);
      for (const a of aRows) {
        const qid = pickNum(a, ["question_id", "questionid", "qid", "q_id"]);
        if (qid === null) continue;
        const text = pickStr(a, ["answer_text", "answertext", "text", "answer", "choice", "body"]) ?? "";
        const idx = pickNum(a, ["answer_index", "answerindex", "answerid", "answer_id", "choice_index", "idx", "order_index"]);
        const pct = pickNum(a, ["correct_percentage", "correctpercentage", "percentage", "pct", "choice_pct"]);
        const isCorrRaw = a["is_correct"] ?? a["iscorrect"] ?? a["correct"];
        const isCorr = isCorrRaw === 1 || isCorrRaw === true || String(isCorrRaw).toLowerCase() === "true" || String(isCorrRaw) === "1";
        const list = answersByQ.get(qid) ?? [];
        list.push({
          answer_index: idx !== null ? idx : list.length + 1,
          answer_text: text,
          correct_percentage: pct,
          is_correct: isCorr,
        });
        answersByQ.set(qid, list);
      }
      for (const list of answersByQ.values()) {
        list.sort((x, y) => x.answer_index - y.answer_index);
      }
    }

    // Optional refs / references table
    const rTable =
      lowerMap.get("refs") ??
      lowerMap.get("references") ??
      tables.find((t) => /^(refs|references)$/i.test(t));
    const refsByQ = new Map<number, { ref_title: string | null; ref_link: string | null; ref_type: number | null }[]>();
    if (rTable) {
      const rRows = queryRows(db, `SELECT * FROM "${rTable.replace(/"/g, '""')}"`);
      for (const r of rRows) {
        const qid = pickNum(r, ["question_id", "questionid", "qid", "q_id"]);
        if (qid === null) continue;
        const list = refsByQ.get(qid) ?? [];
        list.push({
          ref_title: pickStr(r, ["ref_title", "reftitle", "title", "name"]),
          ref_link: pickStr(r, ["ref_link", "reflink", "link", "url"]),
          ref_type: pickNum(r, ["ref_type", "reftype", "type"]),
        });
        refsByQ.set(qid, list);
      }
    }

    const items: ImportItem[] = [];
    for (const r of qRows) {
      const id = pickNum(r, ["id", "question_id", "questionid", "qid", "q_id", "number"]);
      if (id === null) continue;
      const stem = pickStr(r, ["question", "stem", "qtext", "question_text", "body", "text"]) ?? "";
      const explanation = pickStr(r, ["explanation", "exp", "rationale", "answer_explanation"]);
      const title = pickStr(r, ["title", "topic", "topic_name"]);
      const media_name = pickStr(r, ["media_name", "medianame", "media", "image"]);
      const other_medias = pickStr(r, ["other_medias", "othermedias", "extra_media"]);
      const subject_id = pickNum(r, ["subject_id", "subjectid"]);
      const system_id = pickNum(r, ["system_id", "systemid"]);
      const subject_name = pickStr(r, ["subject_name", "subjectname", "subject"]);
      const system_name = pickStr(r, ["system_name", "systemname", "system"]);
      const ppl_taken = pickNum(r, ["ppl_taken", "ppltaken", "people_taken", "total_taken"]);
      const corr_taken = pickNum(r, ["corr_taken", "corrtaken", "correct_taken"]);
      const question_type = pickNum(r, ["question_type", "questiontype"]);
      const question_format_type = pickNum(r, ["question_format_type", "questionformattype"]);

      const ansList = answersByQ.get(id) ?? [];
      let correct_answer = pickNum(r, [
        "corrans",
        "corr_ans",
        "correct_answer",
        "correctanswer",
        "correct_index",
        "answer_index",
        "correct",
        "right_answer",
      ]);
      if (correct_answer === null) {
        const letterRaw = pickStr(r, ["corrans", "corr_ans", "correct_answer", "correctanswer", "correct_option", "correct"]);
        if (letterRaw && /^[A-Za-z]$/.test(letterRaw.trim())) {
          correct_answer = letterRaw.trim().toUpperCase().charCodeAt(0) - 64; // A -> 1, B -> 2...
        }
      }
      if (correct_answer === null && ansList.length) {
        const corrChoice = ansList.find((a) => a.is_correct);
        if (corrChoice) correct_answer = corrChoice.answer_index;
      }

      items.push({
        id,
        title,
        question: stem,
        explanation,
        correct_answer,
        media_name,
        other_medias,
        subject_id,
        system_id,
        subject_name,
        system_name,
        ppl_taken,
        corr_taken,
        question_type,
        question_format_type,
        answers: ansList.map((a) => ({
          answer_index: a.answer_index,
          answer_text: a.answer_text,
          correct_percentage: a.correct_percentage,
        })),
        refs: refsByQ.get(id) ?? [],
      });
    }

    if (!items.length) {
      throw new Error(`Could not extract numeric question IDs from table "${qTable}".`);
    }

    return { items, tables };
  } finally {
    db.close();
  }
}
