/**
 * Pure matching, duplicate detection, and media-reference extraction helpers
 * for the StepFighter QBank Importer.
 *
 * Supports 3-tier matching scoped strictly to a target source (e.g. "SA1"):
 *   1. Exact ID match inside targetSource
 *   2. ID + offset match inside targetSource (e.g. +800000 for SA1/SA2/SA3)
 *   3. Normalized question stem text match inside targetSource
 */

export type IncomingQuestion = {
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
  ppl_taken?: number | null;
  corr_taken?: number | null;
  has_choices?: boolean;
  has_peer_stats?: boolean;
  pre_extracted_media?: string[];
  stem_hash?: string | null;
  exp_hash?: string | null;
  answers?: { answer_index: number; answer_text: string; correct_percentage?: number | null }[];
};

export type ExistingSourceQuestion = {
  id: number;
  source: string;
  question: string;
  explanation?: string | null;
  correct_answer?: number | null;
  media_name: string | null;
  other_medias: string | null;
  ppl_taken?: number | null;
  corr_taken?: number | null;
  stem_hash?: string | null;
  exp_hash?: string | null;
};

export type MatchKind = "exact_id" | "offset_id" | "stem_text" | "new";

export type MatchedImportRow = {
  incomingId: number;
  resolvedId: number;
  matchKind: MatchKind;
  conflictSource?: string;
  mediaRefs: string[];
  missingMedia: string[];
};

export type ImportDiffSummary = {
  textDiffSkipped?: boolean;
  unchangedMatched: number;
  stemChanged: number;
  stemMismatches: number;
  stemChangeSamples: { questionId: number; severe: boolean; dbPreview: string; filePreview: string }[];
  explanationChanged: number;
  correctAnswerChanged: number;
  correctAnswerChanges: { questionId: number; existingAnswer: number; incomingAnswer: number }[];
  withPeerStats: number;
  withChoices: number;
  missingCorrectAnswer: number;
  missingExplanation: number;
};

export type ImportAnalysisReport = {
  targetSource: string;
  appliedOffset: number;
  totalIncoming: number;
  uniqueIncoming: number;
  duplicateIncomingIds: number[];
  matchedById: number;
  matchedByOffset: number;
  matchedByText: number;
  newQuestions: number;
  obsoleteIds: number[];
  crossSourceConflicts: { incomingId: number; resolvedId: number; existingSource: string }[];
  totalMediaRefs: number;
  presentMediaRefs: number;
  missingMediaRefs: { questionId: number; filename: string }[];
  diffSummary: ImportDiffSummary;
  rows: MatchedImportRow[];
  dbMissingSubject?: number;
  dbMissingSystem?: number;
};

/** Normalize HTML into lowercase alphanumeric-only text matching Postgres get_source_content_fingerprints. */
export function normalizeForHash(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-zA-Z0-9#]+;/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Human-readable 180-char normalized stem preview matching Postgres get_source_content_fingerprints.stem_preview. */
export function normalizeStemPreview(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-zA-Z0-9#]+;/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 180);
}

/** Returns true when two normalized stem previews share <35% of words (likely a completely different question / ID mismatch). */
function isSevereStemMismatch(dbPreview: string, filePreview: string): boolean {
  const aWords = new Set(dbPreview.split(/\s+/).filter((w) => w.length >= 3));
  const bWords = new Set(filePreview.split(/\s+/).filter((w) => w.length >= 3));
  if (aWords.size < 4 || bWords.size < 4) return false;
  let shared = 0;
  for (const w of aWords) if (bWords.has(w)) shared++;
  const overlap = shared / Math.min(aWords.size, bWords.size);
  return overlap < 0.35;
}

/** Pure-JS RFC 1321 MD5 (matches Postgres md5(text) on ASCII/UTF-8 strings). */
export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const len = bytes.length;
  const wordCount = (((len + 8) >>> 6) + 1) << 4;
  const words = new Uint32Array(wordCount);
  for (let i = 0; i < len; i++) {
    words[i >>> 2] |= bytes[i] << ((i & 3) << 3);
  }
  words[len >>> 2] |= 0x80 << ((len & 3) << 3);
  const bitLen = len * 8;
  words[wordCount - 2] = bitLen >>> 0;
  words[wordCount - 1] = Math.floor(bitLen / 0x100000000) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  for (let i = 0; i < wordCount; i += 16) {
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let j = 0; j < 64; j++) {
      let F: number;
      let g: number;
      if (j < 16) {
        F = (B & C) | (~B & D);
        g = j;
      } else if (j < 32) {
        F = (D & B) | (~D & C);
        g = (5 * j + 1) & 15;
      } else if (j < 48) {
        F = B ^ C ^ D;
        g = (3 * j + 5) & 15;
      } else {
        F = C ^ (B | ~D);
        g = (7 * j) & 15;
      }
      const sum = (A + F + K[j] + words[i + g]) >>> 0;
      const shift = s[j];
      const rot = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rot) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const toHex = (n: number) => {
    let out = "";
    for (let b = 0; b < 4; b++) {
      out += ((n >>> (b * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return out;
  };
  return toHex(a0) + toHex(b0) + toHex(c0) + toHex(d0);
}

/** Hash normalized HTML content (empty string if blank) — matches Postgres get_source_content_fingerprints. */
export function hashHtml(html: string | null | undefined): string {
  const norm = normalizeForHash(html);
  return norm ? md5Hex(norm) : "";
}

/** Normalize HTML question stem into a stable plain-text fingerprint for text matching. */
export function normalizeStem(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase()
    .slice(0, 260);
}

/** Extract all referenced media filenames from media_name, other_medias, and inline <img>/<video> tags. */
export function extractMediaRefs(item: {
  media_name?: string | null;
  other_medias?: string | null;
  question?: string | null;
  explanation?: string | null;
}): string[] {
  const out = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const clean = (raw ?? "").trim();
    if (!clean || /^https?:\/\//i.test(clean) || /^data:/i.test(clean)) return;
    const base = clean.split("/").pop()?.split("?")[0]?.trim();
    if (base && /\.[a-z0-9]{2,5}$/i.test(base)) out.add(base);
  };

  if (item.media_name) {
    for (const part of item.media_name.split(/[,;]+/)) add(part);
  }
  if (item.other_medias) {
    for (const part of item.other_medias.split(/[,;]+/)) add(part);
  }

  const tagRe = /(?:src|href)=["']([^"']+\.(?:png|jpe?g|gif|webp|svg|mp4|mp3|wav))["']/gi;
  for (const html of [item.question, item.explanation]) {
    if (!html) continue;
    tagRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) add(m[1]);
  }
  return Array.from(out);
}

/**
 * Auto-detect an integer ID offset (e.g. 800000 for SA1) when incoming IDs don't
 * directly overlap with existing target-source IDs.
 */
export function detectIdOffset(
  incomingIds: number[],
  existingSourceIds: Set<number>,
  explicitOffset?: number | null,
): number {
  if (typeof explicitOffset === "number" && Number.isFinite(explicitOffset)) {
    return explicitOffset;
  }
  if (!incomingIds.length || !existingSourceIds.size) return 0;

  // Compare direct hits against common StepFighter source offsets (e.g. +800000 for SA1/SA2/SA3)
  const directHits = incomingIds.filter((id) => existingSourceIds.has(id)).length;
  if (directHits >= Math.ceil(incomingIds.length * 0.5)) return 0;

  const candidates = new Set<number>([
    800000, 3500000, 700000, 900000, 1000000, 2000000, 3000000, 4000000, 5000000,
    500000, 600000, 200000, 100000,
  ]);
  // Also dynamically infer the exact offset from min(existing) - min(incoming) (e.g. NBME +3,500,000 or CMS +4,xxx,xxx)
  const minIn = Math.min(...incomingIds);
  let minEx = Infinity;
  for (const id of existingSourceIds) if (id < minEx) minEx = id;
  if (Number.isFinite(minEx) && minEx > minIn) {
    candidates.add(minEx - minIn);
    candidates.add(minEx - minIn - 1);
    candidates.add(minEx - minIn + 1);
  }
  let bestOffset = 0;
  let bestHits = directHits;
  for (const off of candidates) {
    const hits = incomingIds.filter((id) => existingSourceIds.has(id + off)).length;
    if (hits > bestHits) {
      bestHits = hits;
      bestOffset = off;
    }
  }
  return bestOffset;
}

/**
 * Run a full, deterministic dry-run analysis of incoming questions against a target source.
 */
export function analyzeImportItems(params: {
  targetSource: string;
  incoming: IncomingQuestion[];
  existingInTargetSource: ExistingSourceQuestion[];
  otherSourceIdMap: Map<number, string>;
  storedMediaNames: Set<string>;
  uploadedMediaNames?: Set<string>;
  explicitOffset?: number | null;
  compareFullText?: boolean;
}): ImportAnalysisReport {
  const {
    targetSource,
    incoming,
    existingInTargetSource,
    otherSourceIdMap,
    storedMediaNames,
    uploadedMediaNames,
    explicitOffset,
    compareFullText = true,
  } = params;

  // 1. Detect duplicate incoming IDs (keep last occurrence for resolution, report all duplicates)
  const seenIncoming = new Set<number>();
  const dupSet = new Set<number>();
  const deduped: IncomingQuestion[] = [];
  for (const item of incoming) {
    if (seenIncoming.has(item.id)) {
      dupSet.add(item.id);
    } else {
      seenIncoming.add(item.id);
      deduped.push(item);
    }
  }

  // 2. Build lookup indexes for targetSource
  const targetIdSet = new Set<number>();
  const existingById = new Map<number, ExistingSourceQuestion>();
  const stemToTargetId = new Map<string, number>();
  const stemHashToTargetId = new Map<string, number>();
  for (const ex of existingInTargetSource) {
    targetIdSet.add(ex.id);
    existingById.set(ex.id, ex);
    const norm = normalizeStem(ex.question);
    if (norm.length >= 25 && !stemToTargetId.has(norm)) {
      stemToTargetId.set(norm, ex.id);
    }
    if (ex.stem_hash && !stemHashToTargetId.has(ex.stem_hash)) {
      stemHashToTargetId.set(ex.stem_hash, ex.id);
    }
  }

  // 3. Determine ID offset
  const appliedOffset = detectIdOffset(
    deduped.map((i) => i.id),
    targetIdSet,
    explicitOffset,
  );

  // 4. Lowercased media lookup (existing stored + newly staged upload files)
  const availableMedia = new Set<string>();
  for (const m of storedMediaNames) availableMedia.add(m.toLowerCase());
  if (uploadedMediaNames) {
    for (const m of uploadedMediaNames) availableMedia.add(m.toLowerCase());
  }

  let matchedById = 0;
  let matchedByOffset = 0;
  let matchedByText = 0;
  let newQuestions = 0;
  const crossSourceConflicts: { incomingId: number; resolvedId: number; existingSource: string }[] = [];
  const missingMediaRefs: { questionId: number; filename: string }[] = [];
  let totalMediaRefs = 0;
  let presentMediaRefs = 0;
  const diffSummary: ImportDiffSummary = {
    textDiffSkipped: !compareFullText,
    unchangedMatched: 0,
    stemChanged: 0,
    stemMismatches: 0,
    stemChangeSamples: [],
    explanationChanged: 0,
    correctAnswerChanged: 0,
    correctAnswerChanges: [],
    withPeerStats: 0,
    withChoices: 0,
    missingCorrectAnswer: 0,
    missingExplanation: 0,
  };
  const severeSamples: { questionId: number; severe: boolean; dbPreview: string; filePreview: string }[] = [];
  const minorSamples: { questionId: number; severe: boolean; dbPreview: string; filePreview: string }[] = [];
  const rows: MatchedImportRow[] = [];

  // Precompute word sets for small sources (<= 300 Qs, e.g. CMS/NBME/UWSA) so minor punctuation/word edits
  // never split an existing question into +1 new / -1 old when IDs don't match!
  const useFuzzyStem = existingInTargetSource.length > 0 && existingInTargetSource.length <= 300;
  const exWordsById = new Map<number, Set<string>>();
  if (useFuzzyStem) {
    for (const ex of existingInTargetSource) {
      const ws = new Set(normalizeStemPreview(ex.question).split(/\s+/).filter((w) => w.length >= 3));
      if (ws.size >= 4) exWordsById.set(ex.id, ws);
    }
  }
  const claimedTargetIds = new Set<number>();
  const findFuzzyStemMatch = (questionHtml: string): number | undefined => {
    if (!useFuzzyStem) return undefined;
    const inWords = new Set(normalizeStemPreview(questionHtml).split(/\s+/).filter((w) => w.length >= 3));
    if (inWords.size < 4) return undefined;
    let bestId: number | undefined;
    let bestOverlap = 0.65;
    for (const [exId, exWords] of exWordsById) {
      if (claimedTargetIds.has(exId)) continue;
      let shared = 0;
      for (const w of inWords) if (exWords.has(w)) shared++;
      const overlap = shared / Math.min(inWords.size, exWords.size);
      if (overlap >= bestOverlap) {
        bestOverlap = overlap;
        bestId = exId;
      }
    }
    return bestId;
  };

  for (const item of deduped) {
    if (item.has_choices || (item.answers?.length ?? 0) > 0) diffSummary.withChoices++;
    if (item.correct_answer === null || item.correct_answer === undefined) diffSummary.missingCorrectAnswer++;
    if (!item.explanation || !item.explanation.trim()) diffSummary.missingExplanation++;
    const hasPeer =
      Boolean(item.has_peer_stats) ||
      (typeof item.ppl_taken === "number" && item.ppl_taken > 0) ||
      (item.answers ?? []).some((a) => typeof a.correct_percentage === "number" && a.correct_percentage > 0);
    if (hasPeer) diffSummary.withPeerStats++;

    let resolvedId = item.id + appliedOffset;
    let matchKind: MatchKind = "new";

    const stemOverlap = (a: string, b: string): number => {
      const aw = new Set(normalizeStemPreview(a).split(/\s+/).filter((w) => w.length >= 3));
      const bw = new Set(normalizeStemPreview(b).split(/\s+/).filter((w) => w.length >= 3));
      if (aw.size < 4 || bw.size < 4) return 1;
      let shared = 0;
      for (const w of aw) if (bw.has(w)) shared++;
      return shared / Math.min(aw.size, bw.size);
    };

    const norm = normalizeStem(item.question);
    const exactHashHit =
      item.stem_hash && stemHashToTargetId.has(item.stem_hash)
        ? stemHashToTargetId.get(item.stem_hash)
        : undefined;
    const exactTextHit = norm.length >= 25 ? stemToTargetId.get(norm) : undefined;

    if (targetIdSet.has(item.id)) {
      resolvedId = item.id;
      matchKind = "exact_id";
      matchedById++;
    } else if (
      appliedOffset !== 0 &&
      targetIdSet.has(item.id + appliedOffset) &&
      !claimedTargetIds.has(item.id + appliedOffset) &&
      (() => {
        const candidateEx = existingById.get(item.id + appliedOffset);
        if (!candidateEx) return true;
        if (item.stem_hash && candidateEx.stem_hash && item.stem_hash === candidateEx.stem_hash) return true;
        // If another ID in targetSource has an EXACT stem match, don't force this wrong offset ID!
        if (exactHashHit !== undefined && exactHashHit !== item.id + appliedOffset) return false;
        if (exactTextHit !== undefined && exactTextHit !== item.id + appliedOffset) return false;
        return stemOverlap(candidateEx.question, item.question) >= 0.35;
      })()
    ) {
      resolvedId = item.id + appliedOffset;
      matchKind = "offset_id";
      matchedByOffset++;
    } else if (exactHashHit !== undefined && !claimedTargetIds.has(exactHashHit)) {
      resolvedId = exactHashHit;
      matchKind = "stem_text";
      matchedByText++;
    } else if (exactTextHit !== undefined && !claimedTargetIds.has(exactTextHit)) {
      resolvedId = exactTextHit;
      matchKind = "stem_text";
      matchedByText++;
    } else {
      const fuzzyHit = findFuzzyStemMatch(item.question);
      if (fuzzyHit !== undefined) {
        resolvedId = fuzzyHit;
        matchKind = "stem_text";
        matchedByText++;
      } else {
        newQuestions++;
      }
    }
    if (matchKind !== "new") claimedTargetIds.add(resolvedId);

    if (matchKind !== "new") {
      const ex = existingById.get(resolvedId);
      if (ex) {
        const useStemHash = typeof ex.stem_hash === "string" && typeof item.stem_hash === "string";
        const useExpHash = typeof ex.exp_hash === "string" && typeof item.exp_hash === "string";
        const stemDiff = compareFullText
          ? useStemHash
            ? item.stem_hash !== ex.stem_hash
            : normalizeStem(item.question) !== normalizeStem(ex.question)
          : false;
        const expDiff = compareFullText
          ? useExpHash
            ? Boolean(item.exp_hash) && item.exp_hash !== ex.exp_hash
            : Boolean(item.explanation) && normalizeStem(item.explanation) !== normalizeStem(ex.explanation)
          : false;
        const ansDiff =
          item.correct_answer != null &&
          ex.correct_answer != null &&
          item.correct_answer !== ex.correct_answer;
        if (stemDiff) {
          diffSummary.stemChanged++;
          const dbPrev = normalizeStemPreview(ex.question);
          const filePrev = normalizeStemPreview(item.question);
          const severe = isSevereStemMismatch(dbPrev, filePrev);
          if (severe) {
            diffSummary.stemMismatches++;
            if (severeSamples.length < 20) {
              severeSamples.push({ questionId: resolvedId, severe: true, dbPreview: dbPrev, filePreview: filePrev });
            }
          } else if (minorSamples.length < 15) {
            minorSamples.push({ questionId: resolvedId, severe: false, dbPreview: dbPrev, filePreview: filePrev });
          }
        }
        if (expDiff) diffSummary.explanationChanged++;
        if (ansDiff) {
          diffSummary.correctAnswerChanged++;
          if (diffSummary.correctAnswerChanges.length < 100) {
            diffSummary.correctAnswerChanges.push({
              questionId: resolvedId,
              existingAnswer: ex.correct_answer!,
              incomingAnswer: item.correct_answer!,
            });
          }
        }
        if (!stemDiff && !expDiff && !ansDiff) diffSummary.unchangedMatched++;
      }
    }

    const conflictSource = otherSourceIdMap.get(resolvedId);
    if (conflictSource && conflictSource !== targetSource) {
      crossSourceConflicts.push({
        incomingId: item.id,
        resolvedId,
        existingSource: conflictSource,
      });
    }

    const mediaRefs = item.pre_extracted_media ?? extractMediaRefs(item);
    const missingMedia: string[] = [];
    for (const ref of mediaRefs) {
      totalMediaRefs++;
      const lowerRef = ref.toLowerCase();
      if (availableMedia.has(lowerRef) || availableMedia.has(`highresdefault_${lowerRef}`)) {
        presentMediaRefs++;
      } else {
        missingMedia.push(ref);
        missingMediaRefs.push({ questionId: resolvedId, filename: ref });
      }
    }

    rows.push({
      incomingId: item.id,
      resolvedId,
      matchKind,
      conflictSource,
      mediaRefs,
      missingMedia,
    });
  }

  diffSummary.stemChangeSamples = [...severeSamples, ...minorSamples].slice(0, 25);

  const incomingResolvedIds = new Set(rows.map((r) => r.resolvedId));
  const obsoleteIds: number[] = [];
  for (const existingId of targetIdSet) {
    if (!incomingResolvedIds.has(existingId)) obsoleteIds.push(existingId);
  }
  obsoleteIds.sort((a, b) => a - b);

  return {
    targetSource,
    appliedOffset,
    totalIncoming: incoming.length,
    uniqueIncoming: deduped.length,
    duplicateIncomingIds: Array.from(dupSet).sort((a, b) => a - b),
    matchedById,
    matchedByOffset,
    matchedByText,
    newQuestions,
    obsoleteIds,
    crossSourceConflicts,
    totalMediaRefs,
    presentMediaRefs,
    missingMediaRefs,
    diffSummary,
    rows,
  };
}
