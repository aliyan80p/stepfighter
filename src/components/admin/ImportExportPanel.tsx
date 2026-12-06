import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Download, Upload, FileSearch, ShieldCheck, RotateCcw, Image as ImageIcon, AlertTriangle, Eye,
} from "lucide-react";
import {
  exportQuestionsPage,
  exportSourceSnapshot,
  analyzeQuestionImport,
  importQuestions,
  pruneSourceQuestions,
  compareMediaBatch,
  createMediaSignedUploadBatch,
  registerUploadedMediaBatch,
  type ExportedQuestion,
  type ImportItem,
  type MediaCompareRow,
} from "@/lib/admin-content.functions";
import { extractMediaRefs, hashHtml, normalizeStemPreview, type ImportAnalysisReport } from "@/lib/importer-matching";
import { parsePlainSqliteQuestions } from "@/lib/sqlite-plain-reader";
import { AdminStatusBanner, type AdminStatus } from "./AdminStatusBanner";
import { useMediaToken } from "@/lib/use-media-token";
import { withMediaToken } from "@/lib/media";

type StagedImport = {
  fileName: string;
  items: ImportItem[];
  analysis: ImportAnalysisReport;
  detectedSchema?: {
    tables: string[];
    questionColumns: string[];
    withSubject: number;
    withSystem: number;
    withTopic: number;
  };
};

type StagedMedia = {
  files: File[];
  fileMap: Map<string, File>;
  rows: MediaCompareRow[];
};

type SourceGroup = { label: string; options: { value: string; label: string }[] };

function getSourceGroups(qbankId: number): SourceGroup[] {
  const ambHyGroup: SourceGroup = {
    label: "AMBOSS High-Yield",
    options: [
      { value: "AMB_HY_200", label: "AMBOSS 200 Concepts (AMB_HY_200)" },
      { value: "AMB_HY_ETHICS", label: "AMBOSS HY Ethics" },
      { value: "AMB_HY_RISK", label: "AMBOSS HY Risk Factors" },
      { value: "AMB_HY_TABLES", label: "AMBOSS HY Tables" },
      { value: "AMB_HY_SCREEN", label: "AMBOSS HY Screening" },
      { value: "AMB_HY_NUTRITION", label: "AMBOSS HY Nutrition" },
      { value: "AMB_HY_SAFETY", label: "AMBOSS HY Patient Safety" },
    ],
  };

  if (qbankId === 2) {
    return [
      {
        label: "Main QBanks",
        options: [
          { value: "main", label: "main (UWorld Step 1 Main)" },
          { value: "AMB_main", label: "AMB_main (AMBOSS Step 1 Main)" },
        ],
      },
      {
        label: "UWSA Self-Assessments",
        options: [
          { value: "SA1", label: "SA1 (UWSA 1)" },
          { value: "SA2", label: "SA2 (UWSA 2)" },
          { value: "SA3", label: "SA3 (UWSA 3)" },
        ],
      },
      {
        label: "NBME Forms",
        options: [25, 26, 27, 28, 29, 30, 31, 32, 33, 34].map((n) => ({
          value: `NBME${n}`,
          label: `NBME ${n}`,
        })),
      },
      ambHyGroup,
    ];
  }
  if (qbankId === 3) {
    return [
      {
        label: "Main QBanks",
        options: [
          { value: "main", label: "main (UWorld Step 3 Main)" },
          { value: "AMB_main", label: "AMB_main (AMBOSS Step 3 Main)" },
        ],
      },
      {
        label: "UWSA Self-Assessments",
        options: [
          { value: "SA1", label: "SA1 (UWSA 1)" },
          { value: "SA2", label: "SA2 (UWSA 2)" },
        ],
      },
    ];
  }
  return [
    {
      label: "Main QBanks",
      options: [
        { value: "main", label: "main (UWorld Main)" },
        { value: "AMB_main", label: "AMB_main (AMBOSS Main)" },
      ],
    },
    {
      label: "UWSA Self-Assessments",
      options: [
        { value: "SA1", label: "SA1 (UWSA 1)" },
        { value: "SA2", label: "SA2 (UWSA 2)" },
        { value: "SA3", label: "SA3 (UWSA 3)" },
      ],
    },
    {
      label: "NBME Forms",
      options: [9, 10, 11, 12, 13, 14, 15, 16, 17].map((n) => ({
        value: `NBME${n}`,
        label: `NBME ${n}`,
      })),
    },
    {
      label: "CMS — Internal Medicine",
      options: [5, 6, 7, 8, 9, 10].map((n) => ({ value: `CMS_IM${n}`, label: `Medicine Form ${n} (CMS_IM${n})` })),
    },
    {
      label: "CMS — Surgery",
      options: [5, 6, 7, 8, 9].map((n) => ({ value: `CMS_SUR${n}`, label: `Surgery Form ${n} (CMS_SUR${n})` })),
    },
    {
      label: "CMS — Pediatrics",
      options: [5, 6, 7, 8, 9].map((n) => ({ value: `CMS_PEDS${n}`, label: `Pediatrics Form ${n} (CMS_PEDS${n})` })),
    },
    {
      label: "CMS — OB/GYN",
      options: [5, 6, 7, 8, 9, 10, 11, 12].map((n) => ({ value: `CMS_OBG${n}`, label: `OB/GYN Form ${n} (CMS_OBG${n})` })),
    },
    {
      label: "CMS — Psychiatry",
      options: [5, 6, 7, 8].map((n) => ({ value: `CMS_PSY${n}`, label: `Psychiatry Form ${n} (CMS_PSY${n})` })),
    },
    {
      label: "CMS — Neurology",
      options: [5, 6, 7, 8, 9, 10, 11].map((n) => ({ value: `CMS_NEU${n}`, label: `Neurology Form ${n} (CMS_NEU${n})` })),
    },
    {
      label: "CMS — Family Medicine",
      options: [2, 3, 4, 5, 6, 7].map((n) => ({ value: `CMS_FM${n}`, label: `Family Med Form ${n} (CMS_FM${n})` })),
    },
    {
      label: "CMS — Emergency Medicine",
      options: [1, 2, 3, 4].map((n) => ({ value: `CMS_EM${n}`, label: `Emergency Med Form ${n} (CMS_EM${n})` })),
    },
    {
      label: "AMBOSS High-Yield",
      options: [
        { value: "AMB_HY_200", label: "AMBOSS 200 Concepts (AMB_HY_200)" },
        { value: "AMB_HY_ETHICS", label: "AMBOSS HY Ethics" },
        { value: "AMB_HY_RISK", label: "AMBOSS HY Risk Factors" },
        { value: "AMB_HY_TABLES", label: "AMBOSS HY Tables" },
        { value: "AMB_HY_SCREEN", label: "AMBOSS HY Screening" },
        { value: "AMB_HY_NUTRITION", label: "AMBOSS HY Nutrition" },
        { value: "AMB_HY_SAFETY", label: "AMBOSS HY Patient Safety" },
      ],
    },
  ];
}

const CHUNK = 25;

type BatchEntry = {
  id: string;
  file: File;
  targetSource: string;
  checked: boolean;
  status: "pending" | "analyzing" | "identical" | "changed" | "blocked" | "swapping" | "done" | "error";
  note?: string;
  items?: ImportItem[];
  analysis?: ImportAnalysisReport;
};

/** Heuristic filename -> target source mapper (always editable in the batch table). */
function guessSourceFromFilename(rawPath: string, qbankId: number): string {
  // Strip top-level root folder (e.g. "NBME-Decrypted-Exports/") so root folder name doesn't fool CMS matching
  const rel = rawPath.includes("/") ? rawPath.split("/").slice(1).join("/") : rawPath;
  const n = rel.toLowerCase();
  const validValues = new Set(getSourceGroups(qbankId).flatMap((g) => g.options.map((o) => o.value)));
  const pick = (v: string) => (validValues.has(v) ? v : null);

  // 1. Check CMS subjects FIRST (Emergency & Family Medicine BEFORE generic Medicine!)
  const cmsPatterns: [RegExp, string][] = [
    [/(?:emergency[\s_-]*med\w*|emerg\w*|(?<![a-z])em(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_EM"],
    [/(?:family[\s_-]*med\w*|family|(?<![a-z])fm(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_FM"],
    [/(?:internal[\s_-]*med\w*|medicine|(?<![a-z])med(?![a-z])|(?<![a-z])im(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_IM"],
    [/(?:surgery|surg\w*|(?<![a-z])sur(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_SUR"],
    [/(?:pediatric\w*|peds?|(?<![a-z])ped(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_PEDS"],
    [/(?:ob[\s_-]*gyn|obgyn|obstetric\w*|gynecolog\w*|(?<![a-z])obg(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_OBG"],
    [/(?:psychiatr\w*|psych\w*|(?<![a-z])psy(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_PSY"],
    [/(?:neurolog\w*|neuro\w*|(?<![a-z])neu(?![a-z]))[^\d]*(\d{1,2})\b/, "CMS_NEU"],
  ];
  for (const [re, prefix] of cmsPatterns) {
    const m = n.match(re);
    if (m) {
      const hit = pick(`${prefix}${Number(m[1])}`);
      if (hit) return hit;
    }
  }

  // 2. UWSA Self-Assessments
  const sa = n.match(/(?:uwsa|self[\s_-]*assess\w*|(?<![a-z])sa)[\s_-]*(?:step[\s_-]*[123][\s_-]*)?([123])\b/);
  if (sa) {
    const hit = pick(`SA${sa[1]}`);
    if (hit) return hit;
  }

  // 3. AMBOSS High-Yield & Main
  if (/amboss|amb[\s_-]/.test(n)) {
    if (/200/.test(n) && pick("AMB_HY_200")) return "AMB_HY_200";
    if (/ethic/.test(n) && pick("AMB_HY_ETHICS")) return "AMB_HY_ETHICS";
    if (/risk/.test(n) && pick("AMB_HY_RISK")) return "AMB_HY_RISK";
    if (/table/.test(n) && pick("AMB_HY_TABLES")) return "AMB_HY_TABLES";
    if (/screen/.test(n) && pick("AMB_HY_SCREEN")) return "AMB_HY_SCREEN";
    if (/nutrit/.test(n) && pick("AMB_HY_NUTRITION")) return "AMB_HY_NUTRITION";
    if (/safety/.test(n) && pick("AMB_HY_SAFETY")) return "AMB_HY_SAFETY";
    if (pick("AMB_main")) return "AMB_main";
  }

  // 4. NBME forms (e.g. nbme-2-9.db, nbme_14.db, nbme-1-28.db)
  const nbme = n.match(/nbme[\s_-]*(?:step[\s_-]*[123][\s_-]*|[123][\s_-]+)?(\d{1,2})\b/);
  if (nbme) {
    const hit = pick(`NBME${Number(nbme[1])}`);
    if (hit) return hit;
  }

  return "main";
}

/** Returns true if parsed stems look like encrypted ciphertext (long strings with almost no spaces). */
function looksEncrypted(items: ImportItem[]): boolean {
  const sample = items.slice(0, 20).filter((i) => (i.question ?? "").length > 40);
  if (!sample.length) return false;
  const noSpace = sample.filter((i) => !/\s/.test(i.question)).length;
  return noSpace / sample.length >= 0.5;
}

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ImportExportPanel({ qbankId, qbankName, onChanged }: {
  qbankId: number;
  qbankName: string;
  onChanged: () => void;
}) {
  const exportFn = useServerFn(exportQuestionsPage);
  const snapshotFn = useServerFn(exportSourceSnapshot);
  const analyzeFn = useServerFn(analyzeQuestionImport);
  const importFn = useServerFn(importQuestions);
  const pruneFn = useServerFn(pruneSourceQuestions);
  const compareMediaFn = useServerFn(compareMediaBatch);
  const mediaToken = useMediaToken(qbankId);
  const signedBatchFn = useServerFn(createMediaSignedUploadBatch);
  const registerBatchFn = useServerFn(registerUploadedMediaBatch);

  const fileRef = useRef<HTMLInputElement>(null);
  const batchFileRef = useRef<HTMLInputElement>(null);
  const batchFolderRef = useRef<HTMLInputElement>(null);
  const rollbackRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);
  const mediaFolderRef = useRef<HTMLInputElement>(null);

  const [targetSource, setTargetSource] = useState<string>("SA1");
  const [offsetInput, setOffsetInput] = useState<string>("");
  const [questionBusy, setQuestionBusy] = useState<string | null>(null);
  const [batchEntries, setBatchEntries] = useState<BatchEntry[]>([]);
  const [mediaBusy, setMediaBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<AdminStatus>(null);
  const [staged, setStaged] = useState<StagedImport | null>(null);
  const [stagedMedia, setStagedMedia] = useState<StagedMedia | null>(null);
  const [previewFile, setPreviewFile] = useState<{ row: MediaCompareRow; localUrl: string } | null>(null);

  const doExportAll = async () => {
    setQuestionBusy("Preparing full course export…");
    setStatus(null);
    try {
      const all: ExportedQuestion[] = [];
      let offset = 0;
      for (;;) {
        const page = await exportFn({ data: { qbank_id: qbankId, offset } });
        all.push(...page.rows);
        setQuestionBusy(`Collected ${all.length} questions…`);
        if (page.done) break;
        offset = page.nextOffset;
      }
      downloadJson(`${qbankName.replace(/\s+/g, "-").toLowerCase()}-questions.json`, all);
      setStatus({ kind: "ok", text: `Downloaded ${all.length.toLocaleString()} questions.` });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setQuestionBusy(null);
    }
  };

  const doSourceBackup = async (sourceName = targetSource) => {
    setQuestionBusy(`Creating ${sourceName} backup snapshot…`);
    setStatus(null);
    try {
      const snap = await snapshotFn({ data: { qbank_id: qbankId, source: sourceName } });
      if (!snap || typeof snap.count !== "number") {
        setStatus({
          kind: "err",
          text: `Backup snapshot timed out (source too large for a single JSON download). Use "Swap Directly (Skip Backup)" — your existing questions are upserted safely in place.`,
        });
        return false;
      }
      downloadJson(
        `backup-${qbankName.replace(/\s+/g, "-").toLowerCase()}-${sourceName}-${new Date().toISOString().slice(0, 10)}.json`,
        snap,
      );
      setStatus({
        kind: "ok",
        text: `Saved ${sourceName} backup snapshot (${snap.count} questions + answers).`,
      });
      return true;
    } catch (e) {
      setStatus({ kind: "err", text: `Backup failed: ${(e as Error).message}` });
      return false;
    } finally {
      setQuestionBusy(null);
    }
  };

  const readQuestionFile = async (file: File) => {
    setQuestionBusy(`Reading ${file.name}…`);
    setStatus(null);
    setStaged(null);
    try {
      let items: ImportItem[];
      let detectedTables: string[] = [];
      let detectedColumns: string[] = [];
      if (/\.(db|sqlite|sqlite3)$/i.test(file.name)) {
        const buf = await file.arrayBuffer();
        const res = await parsePlainSqliteQuestions(buf);
        items = res.items.map((i) => ({ ...i, source: targetSource }));
        detectedTables = res.tables;
        detectedColumns = res.questionColumns;
      } else {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const raw: any[] = Array.isArray(parsed) ? parsed : (parsed?.questions ?? []);
        if (!Array.isArray(raw) || !raw.length) throw new Error("That file has no questions in it.");

        items = raw.map((r) => ({
          id: Number(r.id ?? r.question_id),
          title: r.title ?? null,
          question: String(r.question ?? r.stem ?? ""),
          explanation: r.explanation ?? null,
          correct_answer: r.correct_answer ?? null,
          media_name: r.media_name ?? r.mediaName ?? null,
          other_medias: r.other_medias ?? r.otherMedias ?? null,
          source: targetSource,
          subject_id: r.subject_id ?? null,
          system_id: r.system_id ?? null,
          answers: Array.isArray(r.answers)
            ? r.answers.map((a: any, i: number) => ({
                answer_index: typeof a.answer_index === "number" ? a.answer_index : i + 1,
                answer_text: String(a.answer_text ?? a.text ?? ""),
                correct_percentage: a.correct_percentage ?? null,
              }))
            : [],
          refs: Array.isArray(r.refs)
            ? r.refs.map((ref: any) => ({
                ref_title: ref.ref_title ?? null,
                ref_link: ref.ref_link ?? null,
                ref_type: ref.ref_type ?? null,
              }))
            : [],
        }));
      }
      if (items.some((i) => !Number.isFinite(i.id))) {
        throw new Error("Every question in the file needs a numeric id / question_id.");
      }

      setQuestionBusy(`Parsed ${items.length.toLocaleString()} questions — analyzing against ${targetSource}…`);
      const explicitOffset = offsetInput.trim() !== "" && Number.isFinite(Number(offsetInput))
        ? Number(offsetInput)
        : null;

      const analysis = await analyzeFn({
        data: {
          qbank_id: qbankId,
          target_source: targetSource,
          explicit_offset: explicitOffset,
          uploaded_media_names: stagedMedia ? stagedMedia.rows.map((r) => r.name) : [],
          items: items.map((i) => ({
            id: i.id,
            // Send compact human-readable normalized preview (180 chars) + full-text MD5 hashes + pre-extracted media refs
            question: normalizeStemPreview(i.question),
            explanation: i.explanation && i.explanation.trim() ? "1" : null,
            stem_hash: hashHtml(i.question),
            exp_hash: hashHtml(i.explanation),
            correct_answer: i.correct_answer,
            ppl_taken: i.ppl_taken,
            corr_taken: i.corr_taken,
            has_choices: (i.answers?.length ?? 0) > 0,
            has_peer_stats:
              (typeof i.ppl_taken === "number" && i.ppl_taken > 0) ||
              (i.answers ?? []).some((a) => typeof a.correct_percentage === "number" && a.correct_percentage > 0),
            pre_extracted_media: extractMediaRefs(i),
          })),
        },
      });
      if (!analysis || !Array.isArray(analysis.rows)) {
        throw new Error("Analysis returned an empty response — please refresh and try again.");
      }

      const withSubject = items.filter((i) => i.subject_id != null || Boolean(i.subject_name?.trim())).length;
      const withSystem = items.filter((i) => i.system_id != null || Boolean(i.system_name?.trim())).length;
      const withTopic = items.filter((i) => Boolean(i.title?.trim())).length;

      setStaged({
        fileName: file.name,
        items,
        analysis,
        detectedSchema: {
          tables: detectedTables,
          questionColumns: detectedColumns,
          withSubject,
          withSystem,
          withTopic,
        },
      });
    } catch (e) {
      setStatus({ kind: "err", text: `Analyze failed: ${(e as Error).message}` });
    } finally {
      setQuestionBusy(null);
    }
  };

  const runCompleteSwap = async (skipBackup = false) => {
    if (!staged) return;
    if (staged.analysis.crossSourceConflicts.length > 0) {
      setStatus({
        kind: "err",
        text: `Blocked: ${staged.analysis.crossSourceConflicts.length} question ID(s) conflict with another source. Adjust ID offset first.`,
      });
      return;
    }

    if (!skipBackup) {
      // Automatic pre-swap backup of target source
      const backedUp = await doSourceBackup(staged.analysis.targetSource);
      if (!backedUp) return;
    }

    const resolvedByIncoming = new Map<number, { resolvedId: number; matchKind: string }>();
    for (const r of staged.analysis.rows) {
      resolvedByIncoming.set(r.incomingId, { resolvedId: r.resolvedId, matchKind: r.matchKind });
    }

    // Deduplicate incoming by resolvedId
    const dedupMap = new Map<number, ImportItem>();
    for (const item of staged.items) {
      const m = resolvedByIncoming.get(item.id);
      if (!m) continue;
      dedupMap.set(m.resolvedId, { ...item, id: m.resolvedId, source: staged.analysis.targetSource });
    }
    const toSend = Array.from(dedupMap.values());
    if (!toSend.length) {
      setStatus({ kind: "err", text: "Cannot swap with an empty file." });
      return;
    }

    setQuestionBusy(`Swapping ${toSend.length} questions into ${staged.analysis.targetSource}…`);
    let added = 0, updated = 0, removed = 0, queued = 0;
    try {
      for (let i = 0; i < toSend.length; i += CHUNK) {
        const batch = toSend.slice(i, i + CHUNK);
        let res: { added: number; updated: number; queued: number } | null = null;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            res = await importFn({
              data: {
                qbank_id: qbankId,
                target_source: staged.analysis.targetSource,
                mode: "all",
                items: batch,
              },
            });
            break;
          } catch (e) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
        if (!res) throw lastErr ?? new Error("Import batch failed");
        added += res.added;
        updated += res.updated;
        queued += res.queued;
        setQuestionBusy(`Saved ${Math.min(i + CHUNK, toSend.length)} of ${toSend.length}…`);
      }

      const obsoleteIds = staged.analysis.obsoleteIds ?? [];
      if (obsoleteIds.length > 0) {
        setQuestionBusy(`Removing ${obsoleteIds.length} old questions not in new file…`);
        const pruneRes = await pruneFn({
          data: {
            qbank_id: qbankId,
            target_source: staged.analysis.targetSource,
            ids: obsoleteIds,
          },
        });
        removed = pruneRes.removed;
        queued += pruneRes.queued;
      }

      setStatus({
        kind: "ok",
        text: queued
          ? `Queued complete swap for ${staged.analysis.targetSource} (${toSend.length} upserts${obsoleteIds.length ? `, ${obsoleteIds.length} removals` : ""}) — open Publish tab to make live.`
          : `${staged.analysis.targetSource} swapped: ${added} added, ${updated} updated${removed ? `, ${removed} old removed` : ""}.`,
      });
      setStaged(null);
      onChanged();
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setQuestionBusy(null);
    }
  };

  const runRollback = async (file: File) => {
    setQuestionBusy("Restoring backup snapshot…");
    setStatus(null);
    try {
      const snap = JSON.parse(await file.text());
      const src = String(snap?.source ?? targetSource);
      const items: ImportItem[] = Array.isArray(snap?.questions) ? snap.questions : [];
      if (!items.length) throw new Error("Snapshot file contains no questions.");
      if (!window.confirm(`Restore ${items.length} questions into source "${src}" from ${file.name}?`)) return;

      let restored = 0;
      for (let i = 0; i < items.length; i += CHUNK) {
        const res = await importFn({
          data: { qbank_id: qbankId, target_source: src, mode: "all", items: items.slice(i, i + CHUNK) },
        });
        restored += res.added + res.updated + res.queued;
        setQuestionBusy(`Restored ${Math.min(i + CHUNK, items.length)} of ${items.length}…`);
      }
      setStatus({ kind: "ok", text: `Rollback complete: restored ${restored} questions into ${src}.` });
      onChanged();
    } catch (e) {
      setStatus({ kind: "err", text: `Rollback failed: ${(e as Error).message}` });
    } finally {
      setQuestionBusy(null);
    }
  };

  const stageMediaFiles = async (fileList: FileList) => {
    const rawFiles = Array.from(fileList).filter((f) => /\.(png|jpe?g|gif|webp|svg|mp4)$/i.test(f.name));
    // Deduplicate by filename (if the same image exists in multiple subfolders, keep the largest / highest-res copy)
    const bestByName = new Map<string, File>();
    for (const f of rawFiles) {
      const prev = bestByName.get(f.name);
      if (!prev || f.size > prev.size) bestByName.set(f.name, f);
    }
    const files = Array.from(bestByName.values());
    if (!files.length) {
      setStatus({ kind: "err", text: "No supported media files (.png, .jpg, .gif, .webp, .svg, .mp4) found." });
      return;
    }
    setMediaBusy(`Comparing ${files.length} media files against existing storage…`);
    setStatus(null);
    setPreviewFile(null);
    try {
      const COMPARE_CHUNK = 200;
      const chunks: File[][] = [];
      for (let i = 0; i < files.length; i += COMPARE_CHUNK) {
        chunks.push(files.slice(i, i + COMPARE_CHUNK));
      }
      const chunkResults: MediaCompareRow[][] = new Array(chunks.length);
      let compared = 0;
      let nextChunk = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, chunks.length) }, async () => {
          while (nextChunk < chunks.length) {
            const ci = nextChunk++;
            const slice = chunks[ci];
            const res = await compareMediaFn({
              data: {
                qbank_id: qbankId,
                files: slice.map((f) => ({ name: f.name, size_bytes: f.size })),
              },
            });
            if (!res || !Array.isArray(res.rows)) {
              throw new Error("Server returned an empty comparison response — please refresh and try again.");
            }
            chunkResults[ci] = res.rows;
            compared += slice.length;
            setMediaBusy(`Comparing ${compared.toLocaleString()} / ${files.length.toLocaleString()} media files…`);
          }
        }),
      );
      const allRows = chunkResults.flat();
      const fileMap = new Map<string, File>();
      files.forEach((f, idx) => {
        const safeName = allRows[idx]?.name ?? f.name;
        fileMap.set(safeName, f);
      });
      setStagedMedia({ files, fileMap, rows: allRows });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setMediaBusy(null);
    }
  };

  const uploadMediaFiltered = async (filter: "new" | "better" | "changed" | "all") => {
    if (!stagedMedia) return;
    const targets = stagedMedia.rows.filter((r) => {
      if (filter === "new") return r.status === "new";
      if (filter === "better") return r.status === "new" || r.status === "larger";
      if (filter === "changed") return r.status !== "same";
      return true;
    });
    if (!targets.length) {
      setStatus({ kind: "ok", text: "No files match the selected upload filter." });
      return;
    }
    setMediaBusy(`Preparing fast direct upload for ${targets.length} media files…`);
    setStatus(null);
    let doneCount = 0;
    const succeeded: { name: string; size_bytes: number }[] = [];
    const failed: string[] = [];

    try {
      // Pipelined fast upload: sign URLs in parallel (4 × 40) while 24 direct binary PUTs
      // upload to Supabase Storage immediately as URLs arrive (no waiting for all URLs first!)
      const startedAt = Date.now();
      let lastUiUpdate = 0;
      const updateProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastUiUpdate < 150) return;
        lastUiUpdate = now;
        const elapsedSec = Math.max((now - startedAt) / 1000, 0.5);
        const rate = Math.round(doneCount / elapsedSec);
        setMediaBusy(`Uploading ${doneCount.toLocaleString()} / ${targets.length.toLocaleString()} (${rate} files/s)…`);
      };

      const SIGN_BATCH = 20;
      const UPLOAD_CONCURRENCY = 20;
      const signBatches: MediaCompareRow[][] = [];
      for (let i = 0; i < targets.length; i += SIGN_BATCH) {
        signBatches.push(targets.slice(i, i + SIGN_BATCH));
      }

      const readyQueue: { row: MediaCompareRow; signedUrl: string }[] = [];
      let signingDone = false;
      let wakeUploaders: (() => void)[] = [];
      const notifyUploaders = () => {
        const list = wakeUploaders;
        wakeUploaders = [];
        for (const fn of list) fn();
      };

      // Producer: 4 parallel URL signers (20 URLs/call stays safely under Cloudflare's 50-subrequest cap)
      let signCursor = 0;
      const signPromise = Promise.all(
        Array.from({ length: Math.min(4, signBatches.length) }, async () => {
          while (signCursor < signBatches.length) {
            const batch = signBatches[signCursor++];
            let items: { name: string; signedUrl: string }[] | null = null;
            let lastErr = "";
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const res = await signedBatchFn({
                  data: { qbank_id: qbankId, filenames: batch.map((r) => r.name) },
                });
                if (res && Array.isArray(res.items)) {
                  items = res.items;
                  break;
                }
                lastErr = "Empty response from signer";
              } catch (err) {
                lastErr = (err as Error).message || "Sign error";
              }
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
            const urlMap = new Map((items ?? []).map((x) => [x.name, x.signedUrl]));
            for (const row of batch) {
              const signedUrl = urlMap.get(row.name);
              if (signedUrl) {
                readyQueue.push({ row, signedUrl });
              } else {
                failed.push(`${row.name}: ${lastErr || "Could not get upload URL"}`);
                doneCount++;
              }
            }
            notifyUploaders();
          }
        }),
      ).finally(() => {
        signingDone = true;
        notifyUploaders();
      });

      // Consumers: 24 concurrent direct binary PUTs to Supabase Storage
      const uploadWorkers = Array.from({ length: Math.min(UPLOAD_CONCURRENCY, targets.length) }, async () => {
        while (true) {
          const job = readyQueue.shift();
          if (!job) {
            if (signingDone) break;
            await new Promise<void>((resolve) => wakeUploaders.push(resolve));
            continue;
          }
          const { row, signedUrl } = job;
          const file = stagedMedia.fileMap.get(row.name);
          if (!file) {
            failed.push(`${row.name}: File not found`);
            doneCount++;
            updateProgress();
            continue;
          }
          try {
            let ok = false;
            let lastPutErr = "";
            for (let attempt = 0; attempt < 2; attempt++) {
              const putResp = await fetch(signedUrl, {
                method: "PUT",
                headers: {
                  "content-type": file.type || "application/octet-stream",
                  "x-upsert": "true",
                },
                body: file,
              });
              if (putResp.ok) {
                ok = true;
                break;
              }
              const errText = await putResp.text().catch(() => "");
              lastPutErr = `HTTP ${putResp.status}: ${errText.slice(0, 100)}`;
              await new Promise((r) => setTimeout(r, 300));
            }
            if (!ok) throw new Error(lastPutErr);
            succeeded.push({ name: row.name, size_bytes: file.size });
          } catch (err) {
            failed.push(`${row.name}: ${(err as Error).message}`);
          } finally {
            doneCount++;
            updateProgress();
          }
        }
      });

      await Promise.all([signPromise, ...uploadWorkers]);
      updateProgress(true);

      // 3. Register all uploaded files in qbank_media in safe 400-file chunks
      if (succeeded.length > 0) {
        setMediaBusy(`Registering ${succeeded.length} uploaded files…`);
        for (let i = 0; i < succeeded.length; i += 400) {
          await registerBatchFn({ data: { qbank_id: qbankId, files: succeeded.slice(i, i + 400) } });
        }
      }

      setStatus({
        kind: failed.length ? "err" : "ok",
        text: failed.length
          ? `Uploaded ${succeeded.length}/${targets.length} media files. ${failed.length} failed (${failed[0]}).`
          : `Uploaded ${succeeded.length} media file${succeeded.length === 1 ? "" : "s"} directly to Supabase Storage.`,
      });
      setStagedMedia(null);
      setPreviewFile(null);
    } catch (e) {
      setStatus({ kind: "err", text: `Media upload error: ${(e as Error).message}` });
    } finally {
      setMediaBusy(null);
    }
  };

  const stageBatchFiles = (fileList: FileList) => {
    const files = Array.from(fileList).filter((f) => /\.(db|sqlite|sqlite3|json)$/i.test(f.name));
    if (!files.length) {
      setStatus({ kind: "err", text: "No supported .db / .sqlite / .json files found in selection." });
      return;
    }
    setStaged(null);
    setStatus(null);
    setBatchEntries(
      files.map((file, idx) => {
        const rel = (file as any).webkitRelativePath || file.name;
        return {
          id: `${rel}-${idx}-${Date.now()}`,
          file,
          targetSource: guessSourceFromFilename(rel, qbankId),
          checked: false,
          status: "pending",
        };
      }),
    );
  };

  const analyzeOneBatchEntry = async (entry: BatchEntry): Promise<BatchEntry> => {
    try {
      let items: ImportItem[];
      if (/\.(db|sqlite|sqlite3)$/i.test(entry.file.name)) {
        const buf = await entry.file.arrayBuffer();
        const parsed = await parsePlainSqliteQuestions(buf);
        items = parsed.items.map((x) => ({ ...x, source: entry.targetSource }));
      } else {
        const parsed = JSON.parse(await entry.file.text());
        const raw: any[] = Array.isArray(parsed) ? parsed : (parsed?.questions ?? []);
        items = raw.map((r) => ({
          id: Number(r.id ?? r.question_id),
          title: r.title ?? null,
          question: String(r.question ?? r.stem ?? ""),
          explanation: r.explanation ?? null,
          correct_answer: r.correct_answer ?? null,
          media_name: r.media_name ?? r.mediaName ?? null,
          other_medias: r.other_medias ?? r.otherMedias ?? null,
          source: entry.targetSource,
          subject_id: r.subject_id ?? null,
          system_id: r.system_id ?? null,
          subject_name: r.subject_name ?? null,
          system_name: r.system_name ?? null,
          ppl_taken: r.ppl_taken ?? null,
          corr_taken: r.corr_taken ?? null,
          question_type: r.question_type ?? 0,
          question_format_type: r.question_format_type ?? 0,
          answers: Array.isArray(r.answers) ? r.answers : [],
          refs: Array.isArray(r.refs) ? r.refs : [],
        }));
      }

      if (!items.length) {
        return { ...entry, status: "blocked", checked: false, note: "0 questions found" };
      }
      if (looksEncrypted(items)) {
        return {
          ...entry,
          status: "blocked",
          checked: false,
          note: "Encrypted / unreadable text — blocked for safety",
        };
      }

      const analysis = await analyzeFn({
        data: {
          qbank_id: qbankId,
          target_source: entry.targetSource,
          explicit_offset: null,
          uploaded_media_names: stagedMedia ? stagedMedia.rows.map((r) => r.name) : [],
          items: items.map((x) => ({
            id: x.id,
            question: normalizeStemPreview(x.question),
            explanation: x.explanation && x.explanation.trim() ? "1" : null,
            stem_hash: hashHtml(x.question),
            exp_hash: hashHtml(x.explanation),
            correct_answer: x.correct_answer,
            ppl_taken: x.ppl_taken,
            corr_taken: x.corr_taken,
            has_choices: (x.answers?.length ?? 0) > 0,
            has_peer_stats:
              (typeof x.ppl_taken === "number" && x.ppl_taken > 0) ||
              (x.answers ?? []).some((a) => typeof a.correct_percentage === "number" && a.correct_percentage > 0),
            pre_extracted_media: extractMediaRefs(x),
          })),
        },
      });

      if (!analysis || !Array.isArray(analysis.rows)) {
        throw new Error("Empty analysis response");
      }

      const hasConflicts = analysis.crossSourceConflicts.length > 0;
      const d = analysis.diffSummary;
      const isIdentical =
        !hasConflicts &&
        analysis.newQuestions === 0 &&
        (analysis.obsoleteIds?.length ?? 0) === 0 &&
        d.stemChanged === 0 &&
        d.explanationChanged === 0 &&
        d.correctAnswerChanged === 0;

      if (hasConflicts) {
        return {
          ...entry,
          status: "blocked",
          checked: false,
          items,
          analysis,
          note: `${analysis.crossSourceConflicts.length} cross-source ID conflicts`,
        };
      }
      if (isIdentical) {
        return {
          ...entry,
          status: "identical",
          checked: false,
          items,
          analysis,
          note: `${analysis.uniqueIncoming} Qs — 100% identical (0 changes)`,
        };
      }

      const parts: string[] = [];
      if (analysis.newQuestions) parts.push(`+${analysis.newQuestions} new`);
      if (d.stemChanged) parts.push(`${d.stemChanged} stem`);
      if (d.explanationChanged) parts.push(`${d.explanationChanged} exp`);
      if (d.correctAnswerChanged) parts.push(`${d.correctAnswerChanged} ans`);
      if (analysis.obsoleteIds?.length) parts.push(`-${analysis.obsoleteIds.length} old`);
      if (analysis.missingMediaRefs.length) parts.push(`${analysis.missingMediaRefs.length} missing media`);
      return {
        ...entry,
        status: "changed",
        checked: true,
        items,
        analysis,
        note: `${analysis.uniqueIncoming} Qs (${parts.join(", ") || "updated"})`,
      };
    } catch (err) {
      return {
        ...entry,
        status: "error",
        checked: false,
        note: (err as Error).message,
      };
    }
  };

  const analyzeSingleBatchRow = async (idx: number) => {
    const entry = batchEntries[idx];
    if (!entry) return;
    setStatus(null);
    setQuestionBusy(`Analyzing ${entry.file.name} → ${entry.targetSource}…`);
    setBatchEntries((prev) => prev.map((e, i) => (i === idx ? { ...e, status: "analyzing", note: "Analyzing…" } : e)));
    try {
      const res = await analyzeOneBatchEntry(entry);
      setBatchEntries((prev) => prev.map((e, i) => (i === idx ? res : e)));
    } finally {
      setQuestionBusy(null);
    }
  };

  const analyzeBatchAll = async () => {
    if (!batchEntries.length) return;
    setStatus(null);
    const updated = [...batchEntries];
    let identicalCount = 0;
    let changedCount = 0;
    let blockedCount = 0;

    try {
      for (let i = 0; i < updated.length; i++) {
        const entry = updated[i];
        setQuestionBusy(`Batch analyzing ${i + 1} / ${updated.length}: ${entry.file.name} → ${entry.targetSource}…`);
        updated[i] = { ...entry, status: "analyzing", note: "Parsing & comparing…" };
        setBatchEntries([...updated]);

        const res = await analyzeOneBatchEntry(entry);
        updated[i] = res;
        if (res.status === "identical") identicalCount++;
        else if (res.status === "changed") changedCount++;
        else blockedCount++;
        setBatchEntries([...updated]);
      }

      setStatus({
        kind: "ok",
        text: `Batch analysis done: ${changedCount} changed (auto-checked), ${identicalCount} identical (skipped), ${blockedCount} blocked/error.`,
      });
    } finally {
      setQuestionBusy(null);
    }
  };

  const swapOneBatchEntry = async (target: BatchEntry, progressPrefix: string): Promise<BatchEntry> => {
    if (!target.items || !target.analysis) {
      return { ...target, status: "error", note: "Run Analyze first" };
    }
    try {
      setQuestionBusy(`${progressPrefix}${target.targetSource} (backing up…)`);
      const backedUp = await doSourceBackup(target.targetSource);
      if (!backedUp) throw new Error("Backup failed");

      const resolvedByIncoming = new Map<number, number>();
      for (const r of target.analysis.rows) resolvedByIncoming.set(r.incomingId, r.resolvedId);
      const dedupMap = new Map<number, ImportItem>();
      for (const item of target.items) {
        const rid = resolvedByIncoming.get(item.id);
        if (rid === undefined) continue;
        dedupMap.set(rid, { ...item, id: rid, source: target.targetSource });
      }
      const toSend = Array.from(dedupMap.values());

      for (let i = 0; i < toSend.length; i += CHUNK) {
        setQuestionBusy(
          `${progressPrefix}${target.targetSource} (${Math.min(i + CHUNK, toSend.length)}/${toSend.length})…`,
        );
        await importFn({
          data: {
            qbank_id: qbankId,
            target_source: target.targetSource,
            mode: "all",
            items: toSend.slice(i, i + CHUNK),
          },
        });
      }

      const obsoleteIds = target.analysis.obsoleteIds ?? [];
      if (obsoleteIds.length > 0) {
        await pruneFn({
          data: { qbank_id: qbankId, target_source: target.targetSource, ids: obsoleteIds },
        });
      }

      return {
        ...target,
        status: "done",
        checked: false,
        note: `Swapped ${toSend.length} Qs${obsoleteIds.length ? `, removed ${obsoleteIds.length} old` : ""}`,
      };
    } catch (err) {
      return {
        ...target,
        status: "error",
        note: `Swap failed: ${(err as Error).message}`,
      };
    }
  };

  const swapSingleBatchRow = async (idx: number) => {
    const target = batchEntries[idx];
    if (!target || target.status !== "changed") return;
    setStatus(null);
    setBatchEntries((prev) => prev.map((e, i) => (i === idx ? { ...e, status: "swapping", note: "Swapping…" } : e)));
    try {
      const res = await swapOneBatchEntry(target, "Swapping ");
      setBatchEntries((prev) => prev.map((e, i) => (i === idx ? res : e)));
      setStatus({
        kind: res.status === "done" ? "ok" : "err",
        text: `${target.targetSource}: ${res.note}`,
      });
      if (res.status === "done") onChanged();
    } finally {
      setQuestionBusy(null);
    }
  };

  const swapBatchChecked = async () => {
    const targets = batchEntries.filter((e) => e.checked && e.items && e.analysis && e.status === "changed");
    if (!targets.length) {
      setStatus({ kind: "ok", text: "No changed files checked to swap." });
      return;
    }
    setStatus(null);
    const updated = [...batchEntries];
    let doneFiles = 0;
    let failedFiles = 0;

    try {
      for (const target of targets) {
        const idx = updated.findIndex((x) => x.id === target.id);
        if (idx < 0) continue;
        updated[idx] = { ...updated[idx], status: "swapping", note: "Backing up & swapping…" };
        setBatchEntries([...updated]);

        const res = await swapOneBatchEntry(target, `Swapping ${doneFiles + 1}/${targets.length}: `);
        updated[idx] = res;
        if (res.status === "done") doneFiles++;
        else failedFiles++;
        setBatchEntries([...updated]);
      }

      setStatus({
        kind: failedFiles ? "err" : "ok",
        text: `Batch swap finished: ${doneFiles} source${doneFiles === 1 ? "" : "s"} updated${failedFiles ? `, ${failedFiles} failed` : ""}.`,
      });
      onChanged();
    } finally {
      setQuestionBusy(null);
    }
  };

  const mediaCounts = stagedMedia
    ? {
        new: stagedMedia.rows.filter((r) => r.status === "new").length,
        larger: stagedMedia.rows.filter((r) => r.status === "larger").length,
        same: stagedMedia.rows.filter((r) => r.status === "same").length,
        smaller: stagedMedia.rows.filter((r) => r.status === "smaller").length,
      }
    : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <FileSearch className="h-4 w-4" /> Source-Scoped Importer, Backup &amp; Media Upload
          </span>
          <span className="text-xs font-normal rounded-full border bg-muted/50 px-2.5 py-0.5 text-muted-foreground">
            {qbankName} · media: <span className="font-mono">{qbankId === 2 ? "step1/" : qbankId === 3 ? "step3/" : "root"}</span>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />

        {/* Target Source + Offset + Actions */}
        <div className="flex flex-wrap gap-3 items-end">
          <div>
            <Label className="text-xs">Target source (isolated)</Label>
            <select
              value={targetSource}
              onChange={(e) => { setTargetSource(e.target.value); setStaged(null); }}
              className="border rounded h-9 px-2 text-sm block bg-background min-w-[220px]"
            >
              {getSourceGroups(qbankId).map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="w-32">
            <Label className="text-xs">ID offset (optional)</Label>
            <Input
              value={offsetInput}
              onChange={(e) => setOffsetInput(e.target.value)}
              placeholder="Auto (e.g. 800000)"
              className="h-9 text-xs"
            />
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json,.db,.sqlite,.sqlite3"
            className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) readQuestionFile(f); e.target.value = ""; }}
          />
          <Button variant="default" size="sm" onClick={() => fileRef.current?.click()} disabled={questionBusy !== null}>
            <Upload className="h-4 w-4 mr-1.5" /> Analyze Questions (.db / .json)
          </Button>

          <input
            ref={batchFileRef}
            type="file"
            multiple
            accept="application/json,.json,.db,.sqlite,.sqlite3"
            className="hidden"
            onChange={(e) => { if (e.target.files?.length) stageBatchFiles(e.target.files); e.target.value = ""; }}
          />
          <Button variant="secondary" size="sm" onClick={() => batchFileRef.current?.click()} disabled={questionBusy !== null}>
            <FileSearch className="h-4 w-4 mr-1.5" /> Batch Files (.db)
          </Button>

          <input
            ref={batchFolderRef}
            type="file"
            multiple
            {...({ webkitdirectory: "", directory: "" } as any)}
            className="hidden"
            onChange={(e) => { if (e.target.files?.length) stageBatchFiles(e.target.files); e.target.value = ""; }}
          />
          <Button variant="secondary" size="sm" onClick={() => batchFolderRef.current?.click()} disabled={questionBusy !== null}>
            <FileSearch className="h-4 w-4 mr-1.5" /> Scan Folder (All Subfolders)
          </Button>

          <input
            ref={mediaRef}
            type="file"
            multiple
            accept="image/*,video/mp4"
            className="hidden"
            onChange={(e) => { if (e.target.files?.length) stageMediaFiles(e.target.files); e.target.value = ""; }}
          />
          <Button variant="secondary" size="sm" onClick={() => mediaRef.current?.click()} disabled={mediaBusy !== null}>
            <ImageIcon className="h-4 w-4 mr-1.5" /> Compare &amp; Upload Media
          </Button>

          <input
            ref={mediaFolderRef}
            type="file"
            multiple
            {...({ webkitdirectory: "", directory: "" } as any)}
            className="hidden"
            onChange={(e) => { if (e.target.files?.length) stageMediaFiles(e.target.files); e.target.value = ""; }}
          />
          <Button variant="secondary" size="sm" onClick={() => mediaFolderRef.current?.click()} disabled={mediaBusy !== null}>
            <ImageIcon className="h-4 w-4 mr-1.5" /> Scan Media Folder (All Subfolders)
          </Button>

          <Button variant="outline" size="sm" onClick={() => doSourceBackup(targetSource)} disabled={questionBusy !== null}>
            <ShieldCheck className="h-4 w-4 mr-1.5" /> Backup {targetSource}
          </Button>

          <input
            ref={rollbackRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) runRollback(f); e.target.value = ""; }}
          />
          <Button variant="outline" size="sm" onClick={() => rollbackRef.current?.click()} disabled={questionBusy !== null}>
            <RotateCcw className="h-4 w-4 mr-1.5" /> Rollback Snapshot
          </Button>

          <Button variant="ghost" size="sm" onClick={doExportAll} disabled={questionBusy !== null}>
            <Download className="h-4 w-4 mr-1.5" /> Export All
          </Button>
        </div>

        <p className="text-xs text-muted-foreground">
          All analysis &amp; updates are locked strictly to <strong>{targetSource}</strong> (never modifies <code>main</code> or other sources).
          Questions and media uploads run independently — you can run both at the same time.
        </p>

        {questionBusy && <div className="text-xs font-medium text-primary">Questions: {questionBusy}</div>}
        {mediaBusy && <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Media: {mediaBusy}</div>}

        {/* Multi-File Batch Analyzer & Swapper */}
        {batchEntries.length > 0 && (
          <div className="border rounded-lg p-4 space-y-3 bg-muted/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium">
                Batch Queue ({batchEntries.length} file{batchEntries.length === 1 ? "" : "s"})
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={analyzeBatchAll} disabled={questionBusy !== null}>
                  Analyze All ({batchEntries.length})
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={swapBatchChecked}
                  disabled={
                    questionBusy !== null ||
                    batchEntries.filter((e) => e.checked && e.status === "changed").length === 0
                  }
                >
                  Backup &amp; Swap Checked ({batchEntries.filter((e) => e.checked && e.status === "changed").length})
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setBatchEntries([])}
                  disabled={questionBusy !== null}
                >
                  Clear
                </Button>
              </div>
            </div>

            <div className="max-h-[420px] overflow-auto border rounded bg-background divide-y text-xs">
              {batchEntries.map((entry, idx) => {
                const rawRel: string = (entry.file as any).webkitRelativePath || entry.file.name;
                const displayPath = rawRel.includes("/") ? rawRel.split("/").slice(1).join("/") : rawRel;
                return (
                <div key={entry.id} className="flex flex-col gap-1.5 px-3 py-2">
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 shrink-0"
                      checked={entry.checked}
                      disabled={questionBusy !== null || entry.status !== "changed"}
                      onChange={(e) => {
                        const next = [...batchEntries];
                        next[idx] = { ...entry, checked: e.target.checked };
                        setBatchEntries(next);
                      }}
                    />
                    <span
                      className="font-mono break-all text-foreground leading-snug"
                      title={rawRel}
                    >
                      {displayPath}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-5">
                  <select
                    value={entry.targetSource}
                    disabled={questionBusy !== null}
                    onChange={(e) => {
                      const next = [...batchEntries];
                      next[idx] = { ...entry, targetSource: e.target.value, status: "pending", checked: false, note: "Source changed — click Analyze" };
                      setBatchEntries(next);
                    }}
                    title="Manually change target QBank source for this file"
                    className="border rounded h-7 px-2 text-xs bg-background min-w-[175px]"
                  >
                    {getSourceGroups(qbankId).map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.options.map((s) => (
                          <option key={s.value} value={s.value}>{s.label}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <span
                    className={`px-2 py-0.5 rounded font-medium ${
                      entry.status === "identical"
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : entry.status === "changed"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : entry.status === "done"
                            ? "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                            : entry.status === "blocked" || entry.status === "error"
                              ? "bg-destructive/15 text-destructive"
                              : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {entry.note ?? (entry.status === "pending" ? "Ready to analyze" : entry.status)}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[11px]"
                      disabled={questionBusy !== null}
                      onClick={() => analyzeSingleBatchRow(idx)}
                    >
                      Analyze
                    </Button>
                    {entry.analysis && entry.items && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px]"
                        disabled={questionBusy !== null}
                        onClick={() =>
                          setStaged({
                            fileName: entry.file.name,
                            items: entry.items!,
                            analysis: entry.analysis!,
                          })
                        }
                      >
                        Details
                      </Button>
                    )}
                    {entry.status === "changed" && (
                      <Button
                        size="sm"
                        className="h-6 px-2 text-[11px]"
                        disabled={questionBusy !== null}
                        onClick={() => swapSingleBatchRow(idx)}
                      >
                        Swap
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                      disabled={questionBusy !== null}
                      title="Remove from batch"
                      onClick={() => setBatchEntries((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ×
                    </Button>
                  </div>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Dry-Run Question Analysis Report */}
        {staged && (
          <div className="border rounded-lg p-4 space-y-3 bg-muted/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium">
                Dry-Run Report: <span className="font-mono">{staged.fileName}</span> →{" "}
                <span className="rounded bg-primary/15 px-1.5 py-0.5 text-xs text-primary">{staged.analysis.targetSource}</span>
              </div>
              <div className="text-xs text-muted-foreground">
                Applied ID offset: <span className="font-mono font-semibold">+{staged.analysis.appliedOffset}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <StatBox label="Incoming" value={staged.analysis.totalIncoming} />
              <StatBox label="Matched (ID / Offset)" value={staged.analysis.matchedById + staged.analysis.matchedByOffset} />
              <StatBox label="Matched (Stem Text)" value={staged.analysis.matchedByText} />
              <StatBox label="New Questions" value={staged.analysis.newQuestions} />
              <StatBox
                label="Old to Remove"
                value={staged.analysis.obsoleteIds?.length ?? 0}
                warn={(staged.analysis.obsoleteIds?.length ?? 0) > 0}
              />
              <StatBox label="Duplicate IDs" value={staged.analysis.duplicateIncomingIds.length} warn={staged.analysis.duplicateIncomingIds.length > 0} />
              <StatBox label="Cross-Source Conflicts" value={staged.analysis.crossSourceConflicts.length} warn={staged.analysis.crossSourceConflicts.length > 0} />
              <StatBox label="Media Present" value={staged.analysis.presentMediaRefs} />
              <StatBox label="Media Missing" value={staged.analysis.missingMediaRefs.length} warn={staged.analysis.missingMediaRefs.length > 0} />
            </div>

            {staged.analysis.diffSummary && (
              <div className="rounded border bg-background p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Content &amp; Metadata Check (Stem, Explanation, Correct Option, Peer %)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <StatBox
                    label="Stem Changed"
                    value={staged.analysis.diffSummary.textDiffSkipped ? "Fast mode" : staged.analysis.diffSummary.stemChanged}
                  />
                  <StatBox
                    label="Explanation Changed"
                    value={staged.analysis.diffSummary.textDiffSkipped ? "Fast mode" : staged.analysis.diffSummary.explanationChanged}
                  />
                  <StatBox
                    label="Correct Option Changed"
                    value={staged.analysis.diffSummary.correctAnswerChanged}
                    warn={staged.analysis.diffSummary.correctAnswerChanged > 0}
                  />
                  <StatBox label="Unchanged Matched" value={staged.analysis.diffSummary.unchangedMatched} />
                  <StatBox label="With Answer Choices" value={staged.analysis.diffSummary.withChoices} />
                  <StatBox label="With Peer % / Stats" value={staged.analysis.diffSummary.withPeerStats} />
                  <StatBox
                    label="Missing Correct Option"
                    value={staged.analysis.diffSummary.missingCorrectAnswer}
                    warn={staged.analysis.diffSummary.missingCorrectAnswer > 0}
                  />
                  <StatBox
                    label="Missing Explanation"
                    value={staged.analysis.diffSummary.missingExplanation}
                    warn={staged.analysis.diffSummary.missingExplanation > 0}
                  />
                  {staged.detectedSchema && (
                    <>
                      <StatBox
                        label="With Subject"
                        value={staged.detectedSchema.withSubject}
                        warn={staged.detectedSchema.withSubject === 0}
                      />
                      <StatBox
                        label="With System"
                        value={staged.detectedSchema.withSystem}
                        warn={staged.detectedSchema.withSystem === 0}
                      />
                      <StatBox
                        label="With Topic / Title"
                        value={staged.detectedSchema.withTopic}
                        warn={staged.detectedSchema.withTopic === 0}
                      />
                      {typeof staged.analysis.dbMissingSubject === "number" && (
                        <StatBox
                          label="Missing Subject in DB"
                          value={staged.analysis.dbMissingSubject}
                          warn={staged.analysis.dbMissingSubject > 0}
                        />
                      )}
                      {typeof staged.analysis.dbMissingSystem === "number" && (
                        <StatBox
                          label="Missing System in DB"
                          value={staged.analysis.dbMissingSystem}
                          warn={staged.analysis.dbMissingSystem > 0}
                        />
                      )}
                    </>
                  )}
                </div>
                {staged.detectedSchema &&
                  ((staged.analysis.dbMissingSubject ?? 0) > 0 && staged.detectedSchema.withSubject > 0 ||
                    (staged.analysis.dbMissingSystem ?? 0) > 0 && staged.detectedSchema.withSystem > 0) && (
                    <div className="text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded p-2">
                      Swapping this file will fill missing metadata in Supabase:
                      {(staged.analysis.dbMissingSubject ?? 0) > 0 && staged.detectedSchema.withSubject > 0
                        ? ` up to ${staged.analysis.dbMissingSubject!.toLocaleString()} missing subjects`
                        : ""}
                      {(staged.analysis.dbMissingSubject ?? 0) > 0 &&
                      staged.detectedSchema.withSubject > 0 &&
                      (staged.analysis.dbMissingSystem ?? 0) > 0 &&
                      staged.detectedSchema.withSystem > 0
                        ? " and"
                        : ""}
                      {(staged.analysis.dbMissingSystem ?? 0) > 0 && staged.detectedSchema.withSystem > 0
                        ? ` up to ${staged.analysis.dbMissingSystem!.toLocaleString()} missing systems`
                        : ""}
                      .
                    </div>
                  )}
                {staged.detectedSchema &&
                  (staged.detectedSchema.withSubject < staged.items.length ||
                    staged.detectedSchema.withSystem < staged.items.length) &&
                  staged.detectedSchema.tables.length > 0 && (
                    <div className="text-[11px] font-mono text-amber-600 dark:text-amber-400 bg-muted/40 border rounded p-2">
                      Detected SQLite tables: {staged.detectedSchema.tables.join(", ")}
                      <br />
                      Question columns: {staged.detectedSchema.questionColumns.join(", ")}
                    </div>
                  )}
                {staged.analysis.diffSummary.textDiffSkipped && (
                  <p className="text-[11px] text-muted-foreground">
                    Large bank (&gt;600 Qs) fast mode: full HTML stem/explanation diff is skipped during dry-run to stay within server memory limits. Correct option, answer choices, peer %, IDs, and media are still checked 100%, and clicking Update will write all latest stems &amp; explanations.
                  </p>
                )}
                {(staged.analysis.diffSummary.correctAnswerChanges?.length ?? 0) > 0 && (
                  <div className="text-xs space-y-1 pt-1">
                    <div className="font-medium text-amber-600 dark:text-amber-400">
                      Correct option changes ({staged.analysis.diffSummary.correctAnswerChanged}):
                    </div>
                    <div className="font-mono max-h-28 overflow-auto bg-muted/40 border rounded p-2 space-y-0.5">
                      {staged.analysis.diffSummary.correctAnswerChanges.map((c) => (
                        <div key={c.questionId}>
                          Q#{c.questionId}: DB #{c.existingAnswer} → File #{c.incomingAnswer}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {(staged.analysis.diffSummary.stemChangeSamples?.length ?? 0) > 0 && (
                  <div className="text-xs space-y-1 pt-1">
                    <div className={`font-medium ${(staged.analysis.diffSummary.stemMismatches ?? 0) > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                      {(staged.analysis.diffSummary.stemMismatches ?? 0) > 0
                        ? `⚠️ Possible ID mismatch: ${staged.analysis.diffSummary.stemMismatches} matched questions have completely different stems! (Showing samples)`
                        : `Stem change samples (${staged.analysis.diffSummary.stemChanged} total — minor edits on same questions):`}
                    </div>
                    <div className="max-h-48 overflow-auto bg-muted/40 border rounded p-2 space-y-2 text-[11px]">
                      {staged.analysis.diffSummary.stemChangeSamples.map((s) => (
                        <div key={s.questionId} className={`border-b pb-1.5 last:border-b-0 last:pb-0 ${s.severe ? "text-destructive" : ""}`}>
                          <div className="font-mono font-semibold">
                            Q#{s.questionId} {s.severe ? "— DIFFERENT QUESTION STEM" : "— minor edit"}
                          </div>
                          <div><span className="font-semibold">DB:</span> {s.dbPreview || "(empty)"}</div>
                          <div><span className="font-semibold">File:</span> {s.filePreview || "(empty)"}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {staged.analysis.crossSourceConflicts.length > 0 && (
              <div className="rounded border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive space-y-1">
                <div className="font-semibold flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" /> Cross-source ID conflicts detected (writes blocked for safety):
                </div>
                <div className="font-mono">
                  {staged.analysis.crossSourceConflicts.slice(0, 10).map((c) => `#${c.resolvedId} (${c.existingSource})`).join(", ")}
                </div>
              </div>
            )}

            {staged.analysis.missingMediaRefs.length > 0 && (
              <div className="text-xs space-y-1">
                <div className="font-medium text-amber-600 dark:text-amber-400">
                  Missing media references ({staged.analysis.missingMediaRefs.length}):
                </div>
                <div className="font-mono max-h-24 overflow-auto bg-background border rounded p-2">
                  {staged.analysis.missingMediaRefs.slice(0, 40).map((m, idx) => (
                    <div key={`${m.questionId}-${m.filename}-${idx}`}>Q#{m.questionId} → {m.filename}</div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                size="sm"
                onClick={() => runCompleteSwap(false)}
                disabled={questionBusy !== null || staged.analysis.uniqueIncoming === 0 || staged.analysis.crossSourceConflicts.length > 0}
              >
                Backup &amp; Complete Swap ({staged.analysis.uniqueIncoming} in file
                {(staged.analysis.obsoleteIds?.length ?? 0) > 0
                  ? `, remove ${staged.analysis.obsoleteIds.length} old`
                  : ""})
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => runCompleteSwap(true)}
                disabled={questionBusy !== null || staged.analysis.uniqueIncoming === 0 || staged.analysis.crossSourceConflicts.length > 0}
                title="Recommended for large banks (>1,000 Qs) where single-file JSON backup times out"
              >
                Swap Directly (Skip Backup)
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setStaged(null)} disabled={questionBusy !== null}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {/* Media Quality Comparator & Bulk Uploader */}
        {stagedMedia && mediaCounts && (
          <div className="border rounded-lg p-4 space-y-3 bg-muted/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium flex items-center gap-2">
                <ImageIcon className="h-4 w-4" /> Media Quality Comparison ({stagedMedia.rows.length} files selected)
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="rounded bg-blue-500/15 px-2 py-0.5 text-blue-700 dark:text-blue-300">{mediaCounts.new} new</span>
                <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">{mediaCounts.larger} larger / higher quality</span>
                <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">{mediaCounts.same} same size</span>
                <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">{mediaCounts.smaller} smaller</span>
              </div>
            </div>

            {previewFile && (
              <div className="grid sm:grid-cols-2 gap-3 border rounded-md p-3 bg-background">
                <div className="space-y-1">
                  <div className="text-xs font-medium text-muted-foreground">
                    Existing on Website ({previewFile.row.existing_size ? `${Math.round(previewFile.row.existing_size / 1024)} KB` : "None"})
                  </div>
                  {previewFile.row.existing_url ? (
                    <img src={withMediaToken(previewFile.row.existing_url, mediaToken)} alt="Existing" className="max-h-56 rounded border object-contain mx-auto" />
                  ) : (
                    <div className="h-32 flex items-center justify-center text-xs text-muted-foreground border rounded">Not stored yet</div>
                  )}
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    New File ({Math.round(previewFile.row.incoming_size / 1024)} KB)
                  </div>
                  <img src={previewFile.localUrl} alt="New" className="max-h-56 rounded border object-contain mx-auto" />
                </div>
              </div>
            )}

            <div className="divide-y border rounded-md max-h-52 overflow-y-auto bg-background text-xs">
              {stagedMedia.rows.slice(0, 120).map((r) => (
                <div key={r.name} className="flex items-center gap-2 px-2.5 py-1.5">
                  <span className="font-mono flex-1 truncate">{r.name}</span>
                  <span className="text-muted-foreground whitespace-nowrap">
                    {r.existing_size != null ? `${Math.round(r.existing_size / 1024)} KB → ` : ""}
                    <strong>{Math.round(r.incoming_size / 1024)} KB</strong>
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      r.status === "new"
                        ? "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                        : r.status === "larger"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : r.status === "smaller"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {r.status}
                  </span>
                  {/\.(png|jpe?g|gif|webp|svg)$/i.test(r.name) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5"
                      onClick={() => {
                        const f = stagedMedia.fileMap.get(r.name);
                        if (f) setPreviewFile({ row: r, localUrl: URL.createObjectURL(f) });
                      }}
                      title="Compare Old vs New"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => uploadMediaFiltered("changed")}
                disabled={mediaBusy !== null || (stagedMedia.rows.length - mediaCounts.same) === 0}
              >
                Upload New &amp; Changed Only ({stagedMedia.rows.length - mediaCounts.same})
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => uploadMediaFiltered("all")}
                disabled={mediaBusy !== null}
              >
                Overwrite All ({stagedMedia.rows.length})
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { setStagedMedia(null); setPreviewFile(null); }}
                disabled={mediaBusy !== null}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function StatBox({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className={`rounded border px-2.5 py-1.5 bg-background ${warn ? "border-amber-500/50" : ""}`}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={`text-base font-bold ${warn ? "text-amber-600 dark:text-amber-400" : ""}`}>
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
    </div>
  );
}
