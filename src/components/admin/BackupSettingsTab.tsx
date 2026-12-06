import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Download, Upload, Sparkles, Lock, Settings2 } from "lucide-react";
import { exportMyStudyBackup, importSolvedHistoryBatch, importHighlightsBatch, syncImportedTestTimestamps, listUsers } from "@/lib/admin.functions";
import { getClaudeProjectUrl, setClaudeProjectUrl } from "@/lib/ai-study-export";
import { AdminStatusBanner, type AdminStatus } from "./AdminStatusBanner";

const AI_PRESETS = [
  { label: "Claude (My Study Chat)", url: "https://claude.ai/chat/bcecfb0b-ee1b-430f-8467-3e64a9fed8c1" },
  { label: "Claude New Chat", url: "https://claude.ai/new" },
  { label: "ChatGPT", url: "https://chatgpt.com" },
  { label: "Gemini", url: "https://gemini.google.com/app" },
  { label: "Perplexity", url: "https://www.perplexity.ai" },
];

type FighterImportJson = {
  tests?: {
    test_name: string;
    completed_at?: string;
    mode?: string;
    timed?: boolean;
    question_ids?: number[];
    correct?: number;
    total?: number;
  }[];
  questions?: {
    question_id: number;
    marked?: boolean;
    notes?: { test_name?: string; note?: string }[];
    attempts?: {
      test_name?: string;
      completed_at?: string;
      chosen_option?: string | null;
      result?: string | null;
      time_seconds?: number | null;
    }[];
    highlights?: {
      location: string;
      start: number;
      end: number;
      color: string;
    }[];
  }[];
};

function optionLetterToIndex(opt: string | null | undefined): number | null {
  const s = (opt ?? "").trim().toUpperCase();
  if (!s) return null;
  const code = s.charCodeAt(0) - 64; // A -> 1, B -> 2, ...
  return code >= 1 && code <= 26 ? code : null;
}

function parseCustomQuizNameDate(testName: string | undefined, completedAt?: string): Date | null {
  if (!testName) return null;
  // Matches "12/3/2026, 7:57:58 PM", "29/12/2025, 16:28:40", "12/27/2025, 16:29:28"
  const m = testName.match(/(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?/i);
  if (!m) return null;
  const p1 = Number(m[1]);
  const p2 = Number(m[2]);
  const year = Number(m[3]);
  let hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  const ampm = m[7]?.toUpperCase();
  if (ampm === "PM" && hour < 12) hour += 12;
  if (ampm === "AM" && hour === 12) hour = 0;

  // Disambiguate DD/MM/YYYY vs MM/DD/YYYY using unambiguous YYYY-MM-DD from completed_at when available
  let month: number;
  let day: number;
  if (p1 > 12) { day = p1; month = p2; }
  else if (p2 > 12) { month = p1; day = p2; }
  else {
    const cm = completedAt?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (cm) {
      const refMs = new Date(Number(cm[1]), Number(cm[2]) - 1, Number(cm[3])).getTime();
      const ddmmyyyyMs = new Date(year, p2 - 1, p1).getTime();
      const mmddyyyyMs = new Date(year, p1 - 1, p2).getTime();
      if (Math.abs(ddmmyyyyMs - refMs) < Math.abs(mmddyyyyMs - refMs)) {
        day = p1; month = p2;
      } else {
        month = p1; day = p2;
      }
    } else if (!ampm) {
      day = p1; month = p2;
    } else {
      month = p1; day = p2;
    }
  }

  const d = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatCustomQuizName(d: Date, origName: string): string {
  if (!/^Custom Quiz\b/i.test(origName.trim())) return origName;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const h24 = d.getHours();
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = String(h24 % 12 || 12).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const sec = String(d.getSeconds()).padStart(2, "0");
  return `Custom Quiz ${dd}/${mm}/${yyyy}, ${h12}:${min}:${sec} ${ampm}`;
}

function parseTimestamp(raw: string | undefined, testName?: string): string {
  const fromName = parseCustomQuizNameDate(testName, raw);
  if (fromName) return fromName.toISOString();
  if (!raw) return new Date().toISOString();
  // Interpret naive "YYYY-MM-DD HH:MM" timestamps in the user's local timezone (do NOT append Z)
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T") + (raw.length <= 16 ? ":00" : "");
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function BackupSettingsTab() {
  const qc = useQueryClient();
  const backupFn = useServerFn(exportMyStudyBackup);
  const importFn = useServerFn(importSolvedHistoryBatch);
  const importHlFn = useServerFn(importHighlightsBatch);
  const syncTsFn = useServerFn(syncImportedTestTimestamps);
  const listUsersFn = useServerFn(listUsers);

  const usersQ = useQuery({
    queryKey: ["admin-users", ""],
    queryFn: () => listUsersFn({ data: { limit: 100 } }),
  });

  const [aiUrl, setAiUrl] = useState(() => getClaudeProjectUrl());
  const [exporting, setExporting] = useState(false);
  const [lastBackupCounts, setLastBackupCounts] = useState<Record<string, number> | null>(null);
  const [status, setStatus] = useState<AdminStatus>(null);

  // Solved QBank History Import state
  const [targetUserId, setTargetUserId] = useState<string>("");
  const [parsedImport, setParsedImport] = useState<FighterImportJson | null>(null);
  const [importFilename, setImportFilename] = useState<string>("");
  const [replaceExisting, setReplaceExisting] = useState<boolean>(false);
  const [bookmarksNotesOnly, setBookmarksNotesOnly] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [importProgress, setImportProgress] = useState<string>("");

  const runHighlightsImport = async () => {
    if (!parsedImport || !targetUserId) return;
    setImporting(true);
    setStatus(null);
    try {
      const items = (parsedImport.questions ?? [])
        .filter((q) => (q.highlights?.length ?? 0) > 0)
        .map((q) => ({
          question_id: q.question_id,
          stem: (q.highlights ?? [])
            .filter((h) => h.location === "stem")
            .map((h) => ({ start: h.start, end: h.end, color: String(h.color ?? "2") })),
          explanation: (q.highlights ?? [])
            .filter((h) => h.location === "explanation")
            .map((h) => ({ start: h.start, end: h.end, color: String(h.color ?? "2") })),
        }));

      // Use small batches (15 Qs) with 3-way concurrency + auto-retry so each Worker call
      // stays well under Cloudflare's CPU/RAM limits while still finishing quickly.
      const batchSize = 15;
      const batches: typeof items[] = [];
      for (let i = 0; i < items.length; i += batchSize) {
        batches.push(items.slice(i, i + batchSize));
      }
      let completedBatches = 0;
      let totalSaved = 0;
      let failedBatches = 0;
      let cursor = 0;

      const worker = async () => {
        while (cursor < batches.length) {
          const idx = cursor++;
          const slice = batches[idx];
          let ok = false;
          for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            try {
              const res = await importHlFn({
                data: { targetUserId, qbankId: 1, items: slice },
              });
              if (res && typeof res.saved === "number") {
                totalSaved += res.saved;
                ok = true;
              }
            } catch {
              // retry once
            }
          }
          if (!ok) failedBatches++;
          completedBatches++;
          setImportProgress(
            `Importing highlights (${completedBatches}/${batches.length} batches · ${totalSaved.toLocaleString()} saved)…`,
          );
        }
      };

      await Promise.all(Array.from({ length: Math.min(3, batches.length) }, () => worker()));

      setImportProgress("");
      setStatus({
        kind: failedBatches ? "err" : "ok",
        text: failedBatches
          ? `Imported highlights for ${totalSaved.toLocaleString()} questions (${failedBatches} small batches failed — you can click Import Highlights Only again to fill any gaps).`
          : `Imported highlights for ${totalSaved.toLocaleString()} questions!`,
      });
    } catch (e) {
      setImportProgress("");
      setStatus({ kind: "err", text: `Highlight import failed: ${(e as Error).message}` });
    } finally {
      setImporting(false);
    }
  };

  useEffect(() => {
    if (!targetUserId && usersQ.data?.rows.length) {
      const preferred = usersQ.data.rows.find((u) => u.email === "drmuhamadmuzammil@gmail.com");
      setTargetUserId(preferred?.id ?? usersQ.data.rows[0].id);
    }
  }, [usersQ.data, targetUserId]);

  const handleFilePick = async (file: File) => {
    setStatus(null);
    try {
      const text = await file.text();
      const json = JSON.parse(text) as FighterImportJson;
      if (!Array.isArray(json.tests) && !Array.isArray(json.questions)) {
        throw new Error("File does not look like a USMLE Fighter JSON export (missing tests/questions arrays).");
      }
      setParsedImport(json);
      setImportFilename(file.name);
    } catch (e) {
      setParsedImport(null);
      setStatus({ kind: "err", text: `Could not read JSON: ${(e as Error).message}` });
    }
  };

  const runSyncTimestampsOnly = async () => {
    if (!parsedImport || !targetUserId) return;
    const tests = parsedImport.tests ?? [];
    if (!tests.length) {
      setStatus({ kind: "err", text: "No tests found in this JSON file." });
      return;
    }
    setImporting(true);
    setStatus(null);
    try {
      const BATCH = 25;
      const totalBatches = Math.ceil(tests.length / BATCH);
      let totalUpdated = 0;
      for (let i = 0; i < totalBatches; i++) {
        setImportProgress(`Syncing names & dates (${i + 1}/${totalBatches})…`);
        const slice = tests.slice(i * BATCH, (i + 1) * BATCH);
        const res = await syncTsFn({
          data: {
            targetUserId,
            qbankId: 1,
            items: slice.map((t) => {
              const iso = parseTimestamp(t.completed_at, t.test_name);
              const parsedDate = parseCustomQuizNameDate(t.test_name, t.completed_at) ?? new Date(iso);
              return {
                name: formatCustomQuizName(parsedDate, t.test_name),
                created_at: iso,
                question_ids: t.question_ids ?? [],
              };
            }),
          },
        });
        totalUpdated += res.updated;
      }
      await qc.invalidateQueries({ queryKey: ["tests"] });
      setStatus({
        kind: "ok",
        text: `Updated exact names & timestamps on ${totalUpdated} of ${tests.length} tests (all other tests & attempts untouched).`,
      });
    } catch (e) {
      setStatus({ kind: "err", text: `Timestamp sync failed: ${(e as Error).message}` });
    } finally {
      setImporting(false);
      setImportProgress("");
    }
  };

  const runImport = async () => {
    if (!parsedImport || !targetUserId) return;
    setImporting(true);
    setStatus(null);
    try {
      const tests = parsedImport.tests ?? [];
      const questions = parsedImport.questions ?? [];

      const testIdMap: Record<string, number> = {};
      let totalTests = 0;
      let totalAttempts = 0;
      let totalSkipped = 0;
      let totalBookmarks = 0;
      let totalNotes = 0;

      // 1. Optional clear + import tests in batches of 40 (skipped if bookmarksNotesOnly)
      if (!bookmarksNotesOnly) {
        const testBatchSize = 40;
        const totalTestBatches = Math.max(1, Math.ceil(tests.length / testBatchSize));
        for (let i = 0; i < totalTestBatches; i++) {
          setImportProgress(`Importing tests (${i + 1}/${totalTestBatches})…`);
          const slice = tests.slice(i * testBatchSize, (i + 1) * testBatchSize);
          const res = await importFn({
            data: {
              targetUserId,
              qbankId: 1,
              clearExisting: i === 0 && replaceExisting,
              tests: slice.map((t, idx) => {
                const total = t.total ?? t.question_ids?.length ?? 0;
                const correct = t.correct ?? 0;
                return {
                  key: `${t.test_name}__${i * testBatchSize + idx}`,
                  name: t.test_name,
                  mode: t.mode === "tutor" ? "tutor" : "exam",
                  timed: Boolean(t.timed),
                  question_ids: t.question_ids ?? [],
                  right_count: correct,
                  wrong_count: Math.max(0, total - correct),
                  created_at: parseTimestamp(t.completed_at, t.test_name),
                };
              }),
            },
          });
          for (const [k, v] of Object.entries(res.testIdMap)) {
            const origName = k.slice(0, k.lastIndexOf("__"));
            testIdMap[origName] = v;
          }
          totalTests += res.insertedTests;
        }
      }

      // 2. Collect all attempts, bookmarks, notes
      const allAttempts: {
        question_id: number;
        selected_answer: number | null;
        is_correct: boolean | null;
        time_seconds: number | null;
        test_id: number | null;
        created_at: string;
      }[] = [];
      const allBookmarks: number[] = [];
      const allNotes: { question_id: number; content: string }[] = [];

      for (const q of questions) {
        if (q.marked) allBookmarks.push(q.question_id);
        for (const n of q.notes ?? []) {
          if (n.note && n.note.trim()) {
            allNotes.push({ question_id: q.question_id, content: n.note.trim() });
          }
        }
        for (const a of q.attempts ?? []) {
          allAttempts.push({
            question_id: q.question_id,
            selected_answer: optionLetterToIndex(a.chosen_option),
            is_correct: a.result === "correct" ? true : a.result === "incorrect" ? false : null,
            time_seconds: typeof a.time_seconds === "number" ? a.time_seconds : null,
            test_id: a.test_name ? (testIdMap[a.test_name] ?? null) : null,
            created_at: parseTimestamp(a.completed_at),
          });
        }
      }

      // 3. Import attempts in batches of 400 (skipped if bookmarksNotesOnly)
      if (!bookmarksNotesOnly) {
        const attBatchSize = 400;
        const totalAttBatches = Math.ceil(allAttempts.length / attBatchSize);
        for (let i = 0; i < totalAttBatches; i++) {
          setImportProgress(`Importing attempts (${i + 1}/${totalAttBatches})…`);
          const slice = allAttempts.slice(i * attBatchSize, (i + 1) * attBatchSize);
          const res = await importFn({
            data: {
              targetUserId,
              qbankId: 1,
              attempts: slice,
            },
          });
          totalAttempts += res.insertedAttempts;
          totalSkipped += res.skippedAttempts;
        }
      }

      // 4. Import bookmarks & notes
      if (allBookmarks.length > 0 || allNotes.length > 0) {
        setImportProgress("Importing bookmarks & notes…");
        const res = await importFn({
          data: {
            targetUserId,
            qbankId: 1,
            bookmarks: allBookmarks,
            notes: allNotes,
          },
        });
        totalBookmarks += res.insertedBookmarks;
        totalNotes += res.insertedNotes;
      }

      setImportProgress("");
      setParsedImport(null);
      setImportFilename("");
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-inventory"] });
      setStatus({
        kind: "ok",
        text: `Imported ${totalTests} tests, ${totalAttempts} attempts (${totalSkipped} missing IDs skipped), ${totalBookmarks} bookmarks, and ${totalNotes} notes!`,
      });
    } catch (e) {
      setImportProgress("");
      setStatus({ kind: "err", text: `Import failed: ${(e as Error).message}` });
    } finally {
      setImporting(false);
    }
  };

  const saveAiUrl = () => {
    const cleaned = aiUrl.trim();
    if (cleaned && !/^https:\/\//i.test(cleaned)) {
      setStatus({ kind: "err", text: "AI URL must start with https://" });
      return;
    }
    const saved = setClaudeProjectUrl(cleaned);
    setAiUrl(saved);
    setStatus({ kind: "ok", text: `Saved default AI study tool URL: ${saved}` });
  };

  const downloadBackup = async () => {
    setExporting(true);
    setStatus(null);
    try {
      const payload = await backupFn();
      setLastBackupCounts(payload.counts);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `stepfighter-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus({
        kind: "ok",
        text: `Downloaded backup (${payload.counts.attempts} attempts, ${payload.counts.tests} tests, ${payload.counts.bookmarks} bookmarks, ${payload.counts.flashcards} flashcards).`,
      });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setExporting(false);
    }
  };

  const previewCounts = parsedImport
    ? {
        tests: parsedImport.tests?.length ?? 0,
        attempts: (parsedImport.questions ?? []).reduce((s, q) => s + (q.attempts?.length ?? 0), 0),
        bookmarks: (parsedImport.questions ?? []).filter((q) => q.marked).length,
        notes: (parsedImport.questions ?? []).reduce(
          (s, q) => s + (q.notes ?? []).filter((n) => n.note?.trim()).length,
          0,
        ),
        highlights: (parsedImport.questions ?? []).reduce((s, q) => s + (q.highlights?.length ?? 0), 0),
      }
    : null;

  return (
    <div className="space-y-4">
      <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />

      {/* Import Solved QBank History */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Upload className="h-5 w-5" /> Import Solved QBank History (USMLE Fighter JSON)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Upload your <code>usmle_fighter_import.json</code> file to import solved Step 2 CK UWorld tests,
            attempts, marked questions, and notes directly into a user account.
          </p>
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <Label className="text-xs">Target account</Label>
              <select
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                className="border rounded h-9 px-2 text-sm block bg-background min-w-[240px]"
              >
                {(usersQ.data?.rows ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.email} ({u.attempts_count} attempts)
                  </option>
                ))}
              </select>
            </div>
            <label className="inline-flex">
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFilePick(f);
                  e.target.value = "";
                }}
              />
              <span className="inline-flex items-center h-9 px-3 rounded-md border bg-secondary text-secondary-foreground text-sm cursor-pointer hover:bg-secondary/80">
                <Upload className="h-4 w-4 mr-1.5" /> {importFilename || "Choose usmle_fighter_import.json"}
              </span>
            </label>
          </div>

          {previewCounts && (
            <div className="rounded-lg border p-3 bg-muted/20 space-y-3">
              <div className="text-xs font-medium">
                Ready to import from <span className="font-mono">{importFilename}</span>:
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded border bg-background px-3 py-1.5 text-xs">
                  <div className="text-muted-foreground">Tests</div>
                  <div className="text-base font-bold">{previewCounts.tests.toLocaleString()}</div>
                </div>
                <div className="rounded border bg-background px-3 py-1.5 text-xs">
                  <div className="text-muted-foreground">Attempts</div>
                  <div className="text-base font-bold">{previewCounts.attempts.toLocaleString()}</div>
                </div>
                <div className="rounded border bg-background px-3 py-1.5 text-xs">
                  <div className="text-muted-foreground">Bookmarks</div>
                  <div className="text-base font-bold">{previewCounts.bookmarks.toLocaleString()}</div>
                </div>
                <div className="rounded border bg-background px-3 py-1.5 text-xs">
                  <div className="text-muted-foreground">Notes</div>
                  <div className="text-base font-bold">{previewCounts.notes.toLocaleString()}</div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={replaceExisting}
                  disabled={bookmarksNotesOnly}
                  onCheckedChange={(v) => setReplaceExisting(Boolean(v))}
                />
                Replace existing Step 2 CK tests/attempts for this account (leave unchecked to merge)
              </label>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={bookmarksNotesOnly}
                  onCheckedChange={(v) => setBookmarksNotesOnly(Boolean(v))}
                />
                Import Bookmarks &amp; Notes only (skip tests &amp; attempts)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={runImport} disabled={importing || !targetUserId}>
                  {importing ? importProgress || "Importing…" : "Start Import"}
                </Button>
                {previewCounts.tests > 0 && (
                  <Button
                    variant="secondary"
                    onClick={runSyncTimestampsOnly}
                    disabled={importing || !targetUserId}
                  >
                    {importing ? importProgress || "Syncing…" : "Sync Names & Dates Only"}
                  </Button>
                )}
                {previewCounts.highlights > 0 && (
                  <Button
                    variant="secondary"
                    onClick={runHighlightsImport}
                    disabled={importing || !targetUserId}
                  >
                    {importing
                      ? importProgress || "Importing…"
                      : `Import Highlights Only (${previewCounts.highlights.toLocaleString()})`}
                  </Button>
                )}
                {!importing && (
                  <Button variant="ghost" size="sm" onClick={() => { setParsedImport(null); setImportFilename(""); }}>
                    Cancel
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Download className="h-5 w-5" /> Personal Study Data Backup
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Export a complete JSON snapshot of your personal study progress — tests, attempts, bookmarks,
            question notes, highlights, flashcards, and medical library highlights.
          </p>
          <Button onClick={downloadBackup} disabled={exporting}>
            <Download className="h-4 w-4 mr-2" />
            {exporting ? "Preparing backup…" : "Download Full JSON Backup"}
          </Button>
          {lastBackupCounts && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
              {Object.entries(lastBackupCounts).map(([k, v]) => (
                <div key={k} className="rounded-md border px-3 py-2 text-xs">
                  <div className="text-muted-foreground capitalize">{k}</div>
                  <div className="text-base font-bold mt-0.5">{v.toLocaleString()}</div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-5 w-5" /> AI Study Tool Target
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Choose which AI assistant opens when you use <strong>Ask Claude / Send to AI</strong> in tests,
            results, or performance reports. Works with Claude, ChatGPT, Gemini, Perplexity, or any custom chat link.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {AI_PRESETS.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="sm"
                variant={aiUrl === p.url ? "default" : "outline"}
                onClick={() => {
                  const saved = setClaudeProjectUrl(p.url);
                  setAiUrl(saved);
                  setStatus({ kind: "ok", text: `Switched AI target to ${p.label}.` });
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 items-end pt-1">
            <div className="flex-1 min-w-[260px]">
              <Label className="text-xs">Custom AI Chat URL (https://…)</Label>
              <Input value={aiUrl} onChange={(e) => setAiUrl(e.target.value)} placeholder="https://claude.ai/..." />
            </div>
            <Button type="button" onClick={saveAiUrl}>Save URL</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Lock className="h-5 w-5" /> Security & Access Mode
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-muted-foreground">Public registration (/auth)</span>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              Disabled (Private / Invite-only)
            </span>
          </div>
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-muted-foreground">Self-service account deletion</span>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              Disabled
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Account creation</span>
            <span className="inline-flex items-center gap-1 text-xs font-medium">
              <Settings2 className="h-3.5 w-3.5" /> Admin → Users → Create user
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
