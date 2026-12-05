/**
 * Client-side flashcard file parser for plain SQLite (.db / .sqlite), JSON, and CSV/TSV decks.
 * Runs 100% in the browser using sql.js WASM so large files never hit Worker upload limits.
 */
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

export type ParsedFlashcard = {
  external_id: string;
  deck: string;
  category?: string | null;
  front_html: string;
  back_html: string;
  subject?: string | null;
  system?: string | null;
  tags: string[];
  media_names: string[];
};

export type ParsedFlashcardDeckResult = {
  cards: ParsedFlashcard[];
  decks: { name: string; category: string | null; count: number }[];
  mediaNames: string[];
  detectedTables?: string[];
  detectedColumns?: string[];
};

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
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return null;
}

function extractMediaFromHtmlAndFields(fields: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const clean = (raw ?? "").trim();
    if (!clean || /^https?:\/\//i.test(clean) || /^data:/i.test(clean)) return;
    const base = clean.split("/").pop()?.split("?")[0]?.trim();
    if (base && /\.(?:png|jpe?g|gif|webp|svg|bmp|mp4|mp3|wav)$/i.test(base)) out.add(base);
  };
  const tagRe = /(?:src|href)=["']([^"']+\.(?:png|jpe?g|gif|webp|svg|bmp|mp4|mp3|wav))["']/gi;
  for (const f of fields) {
    if (!f) continue;
    if (/<[^>]+>/.test(f)) {
      tagRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(f)) !== null) add(m[1]);
    } else {
      for (const part of f.split(/[;,|\n\r\t]+/)) add(part);
    }
  }
  return Array.from(out);
}

function buildResult(
  cards: ParsedFlashcard[],
  detectedTables?: string[],
  detectedColumns?: string[],
): ParsedFlashcardDeckResult {
  const deckMap = new Map<string, { name: string; category: string | null; count: number }>();
  const mediaSet = new Set<string>();
  for (const c of cards) {
    const d = deckMap.get(c.deck);
    if (d) d.count++;
    else deckMap.set(c.deck, { name: c.deck, category: c.category ?? null, count: 1 });
    for (const m of c.media_names) mediaSet.add(m);
  }
  return {
    cards,
    decks: Array.from(deckMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    mediaNames: Array.from(mediaSet),
    detectedTables,
    detectedColumns,
  };
}

function parseCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === delim) {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export async function parseFlashcardFile(file: File): Promise<ParsedFlashcardDeckResult> {
  const lower = file.name.toLowerCase();
  const defaultDeck = file.name.replace(/\.(db|sqlite|sqlite3|json|csv|tsv)$/i, "").trim() || "Imported Deck";

  if (lower.endsWith(".json")) {
    const raw = JSON.parse(await file.text());
    const arr: any[] = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.cards)
        ? raw.cards
        : Array.isArray(raw?.flashcards)
          ? raw.flashcards
          : Array.isArray(raw?.items)
            ? raw.items
            : [];
    const cards: ParsedFlashcard[] = [];
    arr.forEach((item, idx) => {
      const r: Record<string, any> = {};
      for (const [k, v] of Object.entries(item ?? {})) r[k.toLowerCase()] = v;
      const front = pickStr(r, ["front_html", "front", "question", "prompt", "term", "title"]) ?? "";
      const back = pickStr(r, ["back_html", "back", "answer", "explanation", "definition", "response", "content"]) ?? "";
      if (!front && !back) return;
      const subject = pickStr(r, ["subject", "subject_name", "category", "section"]);
      const system = pickStr(r, ["system", "system_name", "topic", "subtopic", "subsection"]);
      const deck = pickStr(r, ["deck", "deck_name", "folder", "group"]) ?? subject ?? system ?? defaultDeck;
      const tagsRaw = r.tags;
      const tags = Array.isArray(tagsRaw)
        ? tagsRaw.map((t) => String(t).trim()).filter(Boolean)
        : typeof tagsRaw === "string"
          ? tagsRaw.split(/[,;|]+/).map((t) => t.trim()).filter(Boolean)
          : [];
      const media_names = extractMediaFromHtmlAndFields([
        front,
        back,
        pickStr(r, ["front_image", "frontimage", "medianame", "media_name"]),
        pickStr(r, ["back_image", "backimage", "othermedias", "other_medias"]),
      ]);
      const extId = pickStr(r, ["external_id", "id", "card_id", "qid", "uid"]) ?? `json-${idx + 1}`;
      cards.push({ external_id: extId, deck, category: system, front_html: front, back_html: back, subject, system, tags, media_names });
    });
    return buildResult(cards);
  }

  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const text = await file.text();
    const delim = lower.endsWith(".tsv") ? "\t" : ",";
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (!lines.length) return buildResult([]);
    const header = parseCsvLine(lines[0], delim).map((h) => h.trim().toLowerCase());
    const hasHeader = header.some((h) => ["front", "back", "question", "answer", "deck", "term", "definition"].includes(h));
    const startIdx = hasHeader ? 1 : 0;
    const colIdx = (names: string[]) => {
      if (!hasHeader) return -1;
      return header.findIndex((h) => names.includes(h));
    };
    const fIdx = hasHeader ? colIdx(["front", "front_html", "question", "prompt", "term"]) : 0;
    const bIdx = hasHeader ? colIdx(["back", "back_html", "answer", "explanation", "definition"]) : 1;
    const dIdx = colIdx(["deck", "deck_name", "subject", "category"]);
    const sIdx = colIdx(["subject", "category"]);
    const sysIdx = colIdx(["system", "topic"]);
    const tIdx = colIdx(["tags", "tag"]);

    const cards: ParsedFlashcard[] = [];
    for (let i = startIdx; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i], delim);
      const front = (fIdx >= 0 ? cols[fIdx] : cols[0] ?? "").trim();
      const back = (bIdx >= 0 ? cols[bIdx] : cols[1] ?? "").trim();
      if (!front && !back) continue;
      const subject = sIdx >= 0 ? (cols[sIdx] ?? "").trim() || null : null;
      const system = sysIdx >= 0 ? (cols[sysIdx] ?? "").trim() || null : null;
      const deck = (dIdx >= 0 ? (cols[dIdx] ?? "").trim() : "") || subject || defaultDeck;
      const tags = tIdx >= 0 ? (cols[tIdx] ?? "").split(/[;|,]+/).map((t) => t.trim()).filter(Boolean) : [];
      const media_names = extractMediaFromHtmlAndFields([front, back]);
      cards.push({ external_id: `csv-${i}`, deck, category: system, front_html: front, back_html: back, subject, system, tags, media_names });
    }
    return buildResult(cards);
  }

  // Plain SQLite (.db / .sqlite / .sqlite3)
  const SQL = await getSql();
  const buf = new Uint8Array(await file.arrayBuffer());
  const db = new SQL.Database(buf);
  try {
    const tables = queryRows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .map((r) => String(r.name))
      .filter((t) => !/^(search|spell)/i.test(t));

    // Build lookup maps for common taxonomy / deck tables
    const loadLookup = (candidates: string[]): Map<string, string> => {
      const m = new Map<string, string>();
      const tbl = tables.find((t) => candidates.includes(t.toLowerCase()));
      if (!tbl) return m;
      try {
        for (const r of queryRows(db, `SELECT * FROM "${tbl}"`)) {
          const id = pickStr(r, ["id", "uid", "code", "did", "subid", "sysid", "catid", "topicid", "folderid"]);
          const name = pickStr(r, ["name", "title", "label", "text", "deckname", "subject", "system", "category", "topic"]);
          if (id && name) m.set(id, name);
        }
      } catch {}
      return m;
    };

    const deckLookup = loadLookup(["decks", "deck", "folders", "folder", "groups", "sections", "chapters"]);
    const subjectLookup = loadLookup(["subjects", "subject", "categories", "category", "divisions"]);
    const systemLookup = loadLookup(["systems", "system", "topics", "topic", "subcategories", "units"]);

    // Find the main card table
    const preferredOrder = ["flashcards", "cards", "notes", "questions", "items", "entries"];
    let cardTable: string | null = null;
    let cardCols: string[] = [];

    const inspectTable = (t: string): string[] => {
      try {
        return queryRows(db, `PRAGMA table_info("${t}")`).map((c) => String(c.name).toLowerCase());
      } catch {
        return [];
      }
    };

    for (const pref of preferredOrder) {
      const found = tables.find((t) => t.toLowerCase() === pref);
      if (found) {
        const cols = inspectTable(found);
        const hasContent = cols.some((c) =>
          ["front", "front_html", "fronttext", "question", "questiontext", "flds", "prompt", "term", "side1", "cardfront"].includes(c),
        );
        if (hasContent) {
          cardTable = found;
          cardCols = cols;
          break;
        }
      }
    }

    if (!cardTable) {
      for (const t of tables) {
        const cols = inspectTable(t);
        const hasFront = cols.some((c) =>
          ["front", "front_html", "fronttext", "question", "questiontext", "flds", "prompt", "term", "side1", "cardfront"].includes(c),
        );
        const hasBack = cols.some((c) =>
          ["back", "back_html", "backtext", "answer", "answertext", "explanation", "definition", "side2", "cardback"].includes(c),
        );
        if (hasFront && hasBack) {
          cardTable = t;
          cardCols = cols;
          break;
        }
      }
    }

    if (!cardTable) {
      throw new Error(`Could not find a flashcard table in SQLite database. Found tables: ${tables.join(", ") || "none"}`);
    }

    const rawRows = queryRows(db, `SELECT * FROM "${cardTable}"`);
    const cards: ParsedFlashcard[] = [];

    rawRows.forEach((r, idx) => {
      let front = "";
      let back = "";

      if (r.flds && typeof r.flds === "string") {
        // Anki-style notes table (\x1f delimited fields)
        const parts = r.flds.split("\x1f");
        front = (parts[0] ?? "").trim();
        back = parts.slice(1).join("<hr/>").trim();
      } else {
        front =
          pickStr(r, ["front_html", "front", "fronttext", "cardfront", "side1", "question", "questiontext", "prompt", "term", "title"]) ?? "";
        back =
          pickStr(r, ["back_html", "back", "backtext", "cardback", "side2", "answer", "answertext", "explanation", "definition", "response", "content"]) ?? "";
      }

      if (!front && !back) return;

      const deckIdVal = pickStr(r, ["deckid", "deck_id", "did", "folderid", "folder_id", "groupid", "sectionid", "chapterid"]);
      const subIdVal = pickStr(r, ["subid", "subjectid", "subject_id", "catid", "categoryid", "category_id"]);
      const sysIdVal = pickStr(r, ["sysid", "systemid", "system_id", "topicid", "topic_id"]);

      const subject =
        pickStr(r, ["subject", "subjectname", "subject_name", "category", "categoryname"]) ??
        (subIdVal ? subjectLookup.get(subIdVal) ?? null : null);
      const system =
        pickStr(r, ["system", "systemname", "system_name", "topic", "topicname"]) ??
        (sysIdVal ? systemLookup.get(sysIdVal) ?? null : null);
      const deckName =
        pickStr(r, ["deck", "deckname", "deck_name", "folder", "section", "chapter"]) ??
        (deckIdVal ? deckLookup.get(deckIdVal) ?? null : null) ??
        subject ??
        system ??
        defaultDeck;

      const tagsStr = pickStr(r, ["tags", "tag", "keywords"]);
      const tags = tagsStr
        ? tagsStr.split(/[;,|\s]+/).map((t) => t.trim()).filter((t) => t.length > 0 && t.length <= 40)
        : [subject, system].filter((x): x is string => Boolean(x));

      const frontImg = pickStr(r, ["frontimage", "front_image", "medianame", "media_name", "image", "img"]);
      const backImg = pickStr(r, ["backimage", "back_image", "othermedias", "other_medias", "backmedia"]);
      const media_names = extractMediaFromHtmlAndFields([front, back, frontImg, backImg]);

      // If frontImage / backImage are stored as separate columns and not already in HTML, append individual <img> tags
      let frontHtml = front;
      let backHtml = back;
      const appendMissingImgs = (html: string, rawField: string | null): string => {
        if (!rawField) return html;
        let out = html;
        const lowerOut = out.toLowerCase();
        const parts = rawField.split(/[;,|\n\r\t]+/).map((s) => s.trim()).filter(Boolean);
        for (const img of parts) {
          if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(img)) continue;
          const base = img.split("/").pop()?.trim() ?? img;
          const stripped = base.replace(/^highresdefault_/i, "");
          if (lowerOut.includes(base.toLowerCase()) || lowerOut.includes(`highresdefault_${stripped.toLowerCase()}`)) continue;
          out += `<div class="mt-2"><img src="${base}" /></div>`;
        }
        return out;
      };
      frontHtml = appendMissingImgs(frontHtml, frontImg);
      backHtml = appendMissingImgs(backHtml, backImg);

      const extId = pickStr(r, ["id", "uid", "cardid", "card_id", "qid", "nid", "guid"]) ?? `row-${idx + 1}`;
      cards.push({
        external_id: extId,
        deck: deckName,
        category: system ?? subject,
        front_html: frontHtml,
        back_html: backHtml,
        subject,
        system,
        tags: Array.from(new Set(tags)).slice(0, 15),
        media_names,
      });
    });

    return buildResult(cards, tables, cardCols);
  } finally {
    db.close();
  }
}
