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

function pickNumList(row: Record<string, any>, keys: string[]): number[] {
  const out: number[] = [];
  for (const k of keys) {
    const v = row[k];
    if (v === undefined || v === null || v === "") continue;
    const direct = Number(v);
    if (Number.isFinite(direct)) {
      out.push(direct);
      return out;
    }
    for (const part of String(v).split(/[;,|\s]+/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const n = Number(trimmed);
      if (Number.isFinite(n)) out.push(n);
    }
    if (out.length) return out;
  }
  return out;
}

export async function parsePlainSqliteQuestions(
  buffer: ArrayBuffer,
): Promise<{ items: ImportItem[]; tables: string[]; questionColumns: string[] }> {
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
    const questionColumns = Object.keys(qRows[0] ?? {});

    // Optional lookup tables for subjects, systems, topics
    const readLookup = (names: string[], regex: RegExp): Map<number, string> => {
      const tbl = names.map((n) => lowerMap.get(n)).find(Boolean) ?? tables.find((t) => regex.test(t));
      const map = new Map<number, string>();
      if (!tbl) return map;
      try {
        const rows = queryRows(db, `SELECT * FROM "${tbl.replace(/"/g, '""')}"`);
        for (const r of rows) {
          const id = pickNum(r, [
            "id", "subject_id", "subjectid", "subid", "sub_id",
            "system_id", "systemid", "sysid", "sys_id",
            "topic_id", "topicid", "category_id", "catid", "division_id", "subdivision_id",
          ]);
          const name = pickStr(r, ["name", "title", "subject_name", "system_name", "topic_name", "label", "text"]);
          if (id !== null && name) map.set(id, name.trim());
        }
      } catch {
        // ignore unreadable optional table
      }
      return map;
    };

    const subjectLookup = readLookup(
      ["subjects", "subject", "divisions", "division", "categories", "category"],
      /^(subjects?|divisions?|categories|category)$/i,
    );
    const systemLookup = readLookup(
      ["systems", "system", "subdivisions", "subdivision", "subcategories", "subcategory"],
      /^(systems?|subdivisions?|subcategories|subcategory)$/i,
    );
    const topicLookup = readLookup(
      ["topics", "topic", "concepts", "subtopics"],
      /^(topics?|concepts?|subtopics?)$/i,
    );

    // Optional join tables (e.g. question_subjects, subject_questions, question_systems, question_topics)
    const readJoin = (regex: RegExp, targetIdKeys: string[], targetNameKeys: string[], lookup: Map<number, string>) => {
      const tbl = tables.find((t) => regex.test(t));
      const out = new Map<number, { id: number | null; name: string | null }>();
      if (!tbl) return out;
      try {
        const rows = queryRows(db, `SELECT * FROM "${tbl.replace(/"/g, '""')}"`);
        for (const r of rows) {
          const qid = pickNum(r, ["question_id", "questionid", "qid", "q_id"]);
          if (qid === null || out.has(qid)) continue;
          const tid = pickNum(r, targetIdKeys);
          const tname = pickStr(r, targetNameKeys) ?? (tid !== null ? lookup.get(tid) ?? null : null);
          if (tid !== null || tname) out.set(qid, { id: tid, name: tname });
        }
      } catch {
        // ignore unreadable optional join table
      }
      return out;
    };

    const qSubjectJoin = readJoin(
      /(question.*subject|subject.*question|q_subject|question.*division|question.*cat)/i,
      ["subject_id", "subjectid", "sub_id", "subid", "division_id", "cat_id", "catid"],
      ["subject_name", "subject", "name", "title"],
      subjectLookup,
    );
    const qSystemJoin = readJoin(
      /(question.*system|system.*question|q_system|question.*subdivision|question.*subcat)/i,
      ["system_id", "systemid", "sys_id", "sysid", "subdivision_id", "subcat_id", "subcatid"],
      ["system_name", "system", "name", "title"],
      systemLookup,
    );
    const qTopicJoin = readJoin(
      /(question.*topic|topic.*question|q_topic)/i,
      ["topic_id", "topicid"],
      ["topic_name", "topic", "name", "title"],
      topicLookup,
    );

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
      const topicIdRaw = pickNum(r, ["topic_id", "topicid"]);
      const title =
        pickStr(r, ["title", "topic", "topic_name", "topicname", "qtitle", "q_title", "concept", "subtopic"]) ??
        (topicIdRaw !== null ? topicLookup.get(topicIdRaw) ?? null : null) ??
        qTopicJoin.get(id)?.name ??
        null;
      const media_name = pickStr(r, ["media_name", "medianame", "media", "image"]);
      const other_medias = pickStr(r, ["other_medias", "othermedias", "extra_media"]);

      const rawSubjectIds = pickNumList(r, ["subject_id", "subjectid", "sub_id", "subid", "subj_id", "subjid", "division_id", "divisionid", "category_id", "categoryid", "cat_id", "catid"]);
      const rawSubjectId =
        rawSubjectIds.find((sid) => subjectLookup.has(sid)) ??
        rawSubjectIds[0] ??
        qSubjectJoin.get(id)?.id ??
        null;
      const rawSystemIds = pickNumList(r, ["system_id", "systemid", "sys_id", "sysid", "subdivision_id", "subdivisionid", "subcategory_id", "subcategoryid", "subcat_id", "subcatid"]);
      const rawSystemId =
        rawSystemIds.find((sid) => systemLookup.has(sid)) ??
        rawSystemIds[0] ??
        qSystemJoin.get(id)?.id ??
        null;

      const rawSubjectStr =
        pickStr(r, ["subject_name", "subjectname", "subject", "subjects", "discipline", "disciplines", "specialty", "specialties", "division", "division_name", "category", "category_name"]) ??
        (rawSubjectId !== null ? subjectLookup.get(rawSubjectId) ?? null : null) ??
        qSubjectJoin.get(id)?.name ??
        null;
      const subject_name = rawSubjectStr ? rawSubjectStr.split(/[;,|]/)[0]?.trim() || rawSubjectStr.trim() : null;
      const rawSystemStr =
        pickStr(r, ["system_name", "systemname", "system", "systems", "organ_system", "subdivision", "subdivision_name", "subcategory", "subcategory_name"]) ??
        (rawSystemId !== null ? systemLookup.get(rawSystemId) ?? null : null) ??
        qSystemJoin.get(id)?.name ??
        null;
      const system_name = rawSystemStr ? rawSystemStr.split(/[;,|]/)[0]?.trim() || rawSystemStr.trim() : null;

      // When subject_name/system_name is known, pass null for numeric ID so the server resolves by name against Supabase's taxonomy
      const subject_id = subject_name ? null : rawSubjectId;
      const system_id = system_name ? null : rawSystemId;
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

    return { items, tables, questionColumns };
  } finally {
    db.close();
  }
}
