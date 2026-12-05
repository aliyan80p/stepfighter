import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileImage,
  Loader2,
  PackageOpen,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  checkPackageMedia,
  deleteQuestions,
  exportQuestionsPage,
  importQuestions,
  listPackageTaxonomy,
  listQuestionSources,
  uploadPackageMedia,
  type ExportedQuestion,
} from "@/lib/admin-content.functions";
import {
  buildUpdatePlan,
  mediaReferences,
  parseQbankDatabase,
  normalizeWording,
  type PackageQuestion,
  type ParsedPackage,
  type UpdatePlan,
} from "@/lib/qbank-package";

const CHUNK = 100;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fileStem(name: string): string {
  return name.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").toLowerCase();
}

function shortText(html: string): string {
  return normalizeWording(html).slice(0, 150) || "Untitled question";
}

export function QbankPackageUpdater({ qbankId, onChanged }: { qbankId: number; onChanged: () => void }) {
  const sourcesFn = useServerFn(listQuestionSources);
  const taxonomyFn = useServerFn(listPackageTaxonomy);
  const exportFn = useServerFn(exportQuestionsPage);
  const checkMediaFn = useServerFn(checkPackageMedia);
  const importFn = useServerFn(importQuestions);
  const deleteFn = useServerFn(deleteQuestions);
  const uploadMediaFn = useServerFn(uploadPackageMedia);

  const dbRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);
  const [dbFile, setDbFile] = useState<File | null>(null);
  const [mediaFiles, setMediaFiles] = useState<File[]>([]);
  const [source, setSource] = useState("AMB_main");
  const [idOffset, setIdOffset] = useState(9_000_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedPackage | null>(null);
  const [plan, setPlan] = useState<UpdatePlan | null>(null);
  const [storageMissing, setStorageMissing] = useState<string[]>([]);
  const [includeAdditions, setIncludeAdditions] = useState(true);
  const [includeUpdates, setIncludeUpdates] = useState(true);
  const [includeRemovals, setIncludeRemovals] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);

  const sourcesQ = useQuery({
    queryKey: ["admin-question-sources", qbankId],
    queryFn: () => sourcesFn({ data: { qbank_id: qbankId } }),
  });

  useEffect(() => {
    setParsed(null);
    setPlan(null);
    setApplied(null);
    setStorageMissing([]);
    setIncludeRemovals(false);
  }, [qbankId, source, idOffset, dbFile]);

  const mediaByExactName = useMemo(
    () => new Map(mediaFiles.map((file) => [file.name.replace(/^.*[\\/]/, "").toLowerCase(), file])),
    [mediaFiles],
  );
  const mediaByStem = useMemo(() => {
    const map = new Map<string, File>();
    for (const file of mediaFiles) if (!map.has(fileStem(file.name))) map.set(fileStem(file.name), file);
    return map;
  }, [mediaFiles]);

  const mediaFileFor = (name: string): File | undefined =>
    mediaByExactName.get(name.toLowerCase()) ?? mediaByStem.get(fileStem(name));

  const unresolvedMissing = storageMissing.filter((name) => !mediaFileFor(name));
  const selectedMedia = (parsed?.mediaNames ?? [])
    .map((name) => ({ name, file: mediaFileFor(name) }))
    .filter((entry): entry is { name: string; file: File } => Boolean(entry.file));

  const chooseDb = (file: File | null) => {
    setDbFile(file);
    setParsed(null);
    setPlan(null);
    setApplied(null);
    if (file && /amboss/i.test(file.name)) {
      setIdOffset(9_000_000);
      if (!source.trim()) setSource("AMB_main");
    }
  };

  const analyze = async () => {
    if (!dbFile) return toast.error("Choose the new .db file first");
    if (!source.trim()) return toast.error("Enter the source this package should update");
    if (!Number.isSafeInteger(idOffset) || idOffset < 0) return toast.error("Question number offset is invalid");
    setApplied(null);
    setPlan(null);
    setParsed(null);
    setBusy("Reading the database…");
    try {
      const nextParsed = await parseQbankDatabase(
        new Uint8Array(await dbFile.arrayBuffer()),
        { source: source.trim(), idOffset },
        setBusy,
      );
      setBusy("Reading the current questions and categories…");
      const [taxonomy, existing] = await Promise.all([
        taxonomyFn({ data: { qbank_id: qbankId } }),
        (async (): Promise<ExportedQuestion[]> => {
          const all: ExportedQuestion[] = [];
          let offset = 0;
          for (;;) {
            const page = await exportFn({ data: { qbank_id: qbankId, source: source.trim(), offset } });
            all.push(...page.rows);
            if (page.done) break;
            offset = page.nextOffset;
          }
          return all;
        })(),
      ]);
      const subjectIds = new Map(taxonomy.subjects.map((row) => [row.name.trim().toLowerCase(), row.id]));
      const systemIds = new Map(taxonomy.systems.map((row) => [row.name.trim().toLowerCase(), row.id]));
      for (const question of nextParsed.questions) {
        question.subject_id = subjectIds.get(question.subject_name?.trim().toLowerCase() ?? "") ?? null;
        question.system_id = systemIds.get(question.system_name?.trim().toLowerCase() ?? "") ?? null;
      }
      const nextPlan = buildUpdatePlan(nextParsed.questions, existing);
      setBusy("Checking that referenced media files exist…");
      const writeQuestions = [...nextPlan.additions, ...nextPlan.updates].map((entry) => entry.item);
      const neededMedia = mediaReferences(writeQuestions);
      const media = await checkMediaFn({ data: { qbank_id: qbankId, names: neededMedia } });
      setParsed(nextParsed);
      setPlan(nextPlan);
      setStorageMissing(media.missing);
      setIncludeRemovals(false);
      setBusy(null);
      toast.success("Package reviewed — nothing has been changed yet");
    } catch (error) {
      setBusy(null);
      toast.error((error as Error).message);
    }
  };

  const apply = async () => {
    if (!plan || !parsed) return;
    if (plan.conflicts.length) return toast.error("Resolve the matching conflicts first");
    if (unresolvedMissing.length) return toast.error("Add every missing media file before applying");
    const additions = includeAdditions ? plan.additions : [];
    const updates = includeUpdates ? plan.updates : [];
    const writeItems = [...additions, ...updates].map((entry) => entry.item);
    const removals = includeRemovals ? plan.removals : [];
    if (!writeItems.length && !removals.length && !selectedMedia.length) {
      return toast.error("There is nothing selected to apply");
    }
    if (removals.length) {
      const confirmed = confirm(
        `Permanently remove ${removals.length} old question${removals.length === 1 ? "" : "s"} from ${source}? ` +
          "Their student attempts and bookmarks will also be removed. On the test site this happens only after Publish.",
      );
      if (!confirmed) return;
      if (removals.length > 20 && removals.length > parsed.questions.length * 0.2) {
        const phrase = `REMOVE ${removals.length}`;
        const typed = prompt(
          `This package removes more than 20% of the source. It may be incomplete. Type ${phrase} to continue.`,
        );
        if (typed !== phrase) return;
      }
    }

    let anyDraft = false;
    let added = 0;
    let updated = 0;
    let removed = 0;
    let mediaDone = 0;
    setBusy("Preparing the approved update…");
    try {
      for (const { name, file } of selectedMedia) {
        setBusy(`Decrypting and saving media ${++mediaDone} of ${selectedMedia.length}: ${name}`);
        const result = await uploadMediaFn({
          data: {
            qbank_id: qbankId,
            filename: name,
            sourceName: file.name,
            contentBase64: base64(new Uint8Array(await file.arrayBuffer())),
          },
        });
        anyDraft ||= result.draft;
      }

      for (let index = 0; index < writeItems.length; index += CHUNK) {
        const items = writeItems.slice(index, index + CHUNK);
        setBusy(`Saving questions ${index + 1}–${Math.min(index + CHUNK, writeItems.length)} of ${writeItems.length}…`);
        const result = await importFn({ data: { qbank_id: qbankId, mode: "all", items } });
        anyDraft ||= result.draft;
        added += result.draft ? items.filter((item) => plan.additions.some((entry) => entry.item.id === item.id)).length : result.added;
        updated += result.draft ? items.length - items.filter((item) => plan.additions.some((entry) => entry.item.id === item.id)).length : result.updated;
      }

      for (let index = 0; index < removals.length; index += CHUNK) {
        const batch = removals.slice(index, index + CHUNK);
        setBusy(`Reviewing removals ${index + 1}–${Math.min(index + CHUNK, removals.length)} of ${removals.length}…`);
        const result = await deleteFn({
          data: { qbank_id: qbankId, source: source.trim(), ids: batch.map((item) => item.id) },
        });
        anyDraft ||= result.draft;
        removed += result.draft ? batch.length : result.deleted;
      }

      const summary = anyDraft
        ? `Saved to Publish: ${added} new, ${updated} updated, ${removed} removals, ${selectedMedia.length} media files.`
        : `Applied: ${added} new, ${updated} updated, ${removed} removed, ${selectedMedia.length} media files.`;
      setApplied(summary);
      toast.success(anyDraft ? "Update saved as drafts — open Publish to make it live" : "QBank update applied");
      onChanged();
    } catch (error) {
      toast.error(`Update stopped: ${(error as Error).message}. Review the partial results before retrying.`);
    } finally {
      setBusy(null);
    }
  };

  const previewRows = plan
    ? [
        ...plan.additions.map((entry) => ({ ...entry, label: "New" })),
        ...plan.updates.map((entry) => ({ ...entry, label: "Changed" })),
        ...plan.removals.map((item) => ({
          item: { ...item, originalId: item.id } satisfies PackageQuestion,
          label: "Old / absent",
          matchedBy: "id" as const,
        })), 
      ]
    : [];
  const hasWork = Boolean(
    plan &&
      ((includeAdditions && plan.additions.length) ||
        (includeUpdates && plan.updates.length) ||
        (includeRemovals && plan.removals.length) ||
        selectedMedia.length),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <PackageOpen className="h-5 w-5" /> Automatic QBank package update
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1">
          <p className="font-medium flex items-center gap-2"><ShieldCheck className="h-4 w-4" /> Review first, change second</p>
          <p className="text-muted-foreground">
            Reads Amboss, UWorld and compatible SQLite packages, decrypts supported v2 text and legacy media,
            then matches by question number and wording. Nothing is written during analysis.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor={`package-source-${qbankId}`}>Source to update</Label>
            <Input
              id={`package-source-${qbankId}`}
              list={`package-sources-${qbankId}`}
              value={source}
              onChange={(event) => setSource(event.target.value)}
              placeholder="AMB_main, UWorld, NBME29…"
              disabled={busy !== null}
            />
            <datalist id={`package-sources-${qbankId}`}>
              {(sourcesQ.data?.rows ?? []).map((row) => <option key={row.source} value={row.source}>{row.count} questions</option>)}
            </datalist>
            <p className="text-xs text-muted-foreground">Choose the existing tag to replace that set, or a new tag to add a set.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`package-offset-${qbankId}`}>Question number offset</Label>
            <Input
              id={`package-offset-${qbankId}`}
              type="number"
              min={0}
              step={1}
              value={idOffset}
              onChange={(event) => setIdOffset(Number(event.target.value))}
              disabled={busy !== null}
            />
            <p className="text-xs text-muted-foreground">Amboss Main uses 9,000,000. Existing UWorld/NBME sets usually use 0.</p>
          </div>
          <div className="space-y-2">
            <Label>Package files</Label>
            <div className="flex flex-wrap gap-2">
              <input
                ref={dbRef}
                type="file"
                accept=".db,.sqlite,.sqlite3,application/octet-stream"
                className="hidden"
                onChange={(event) => { chooseDb(event.target.files?.[0] ?? null); event.target.value = ""; }}
              />
              <Button type="button" variant="outline" onClick={() => dbRef.current?.click()} disabled={busy !== null}>
                <Database className="h-4 w-4 mr-1" /> Choose .db
              </Button>
              <input
                ref={mediaRef}
                type="file"
                multiple
                accept="image/*,audio/*,video/*,.jpg,.jpeg,.png,.gif,.webp,.mp3,.mp4"
                className="hidden"
                onChange={(event) => { setMediaFiles([...(event.target.files ?? [])]); event.target.value = ""; }}
              />
              <Button type="button" variant="outline" onClick={() => mediaRef.current?.click()} disabled={busy !== null}>
                <FileImage className="h-4 w-4 mr-1" /> Add media
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {dbFile ? `${dbFile.name} (${(dbFile.size / 1024 / 1024).toFixed(1)} MB)` : "No database chosen"}
              {mediaFiles.length ? ` · ${mediaFiles.length} media selected` : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <Button onClick={analyze} disabled={!dbFile || busy !== null}>
            {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />}
            Analyze and decrypt
          </Button>
          {busy && <span className="text-sm text-muted-foreground">{busy}</span>}
        </div>

        {parsed && plan && (
          <div className="space-y-4 border-t pt-4">
            <div>
              <p className="text-sm font-medium">{parsed.format}</p>
              <p className="text-xs text-muted-foreground">
                {parsed.questions.length} package questions · {parsed.encryptedCells} encrypted fields decrypted · {parsed.mediaNames.length} media references
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
              <Summary label="New" value={plan.additions.length} />
              <Summary label="Changed" value={plan.updates.length} />
              <Summary label="Unchanged" value={plan.unchanged.length} />
              <Summary label="Old / absent" value={plan.removals.length} danger={plan.removals.length > 0} />
              <Summary label="Missing media" value={unresolvedMissing.length} danger={unresolvedMissing.length > 0} />
            </div>

            {plan.updates.some((entry) => entry.matchedBy === "wording") && (
              <p className="text-sm text-muted-foreground">
                {plan.updates.filter((entry) => entry.matchedBy === "wording").length} changed questions were matched by wording and will keep their existing IDs and student history.
              </p>
            )}

            {plan.conflicts.length > 0 && (
              <div className="rounded-md border border-destructive/40 p-3 space-y-1 text-sm">
                <p className="font-medium text-destructive flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> Matching needs attention</p>
                {plan.conflicts.slice(0, 20).map((conflict) => <p key={conflict}>{conflict}</p>)}
              </div>
            )}

            {storageMissing.length > 0 && (
              <div className={`rounded-md border p-3 space-y-2 ${unresolvedMissing.length ? "border-destructive/40" : ""}`}>
                <p className="text-sm font-medium">
                  {unresolvedMissing.length
                    ? `${unresolvedMissing.length} required media files are not in storage or your selection`
                    : "Every previously missing media file is covered by your selection"}
                </p>
                <div className="max-h-32 overflow-auto text-xs font-mono bg-muted/40 rounded p-2">
                  {storageMissing.slice(0, 100).map((name) => (
                    <div key={name} className={mediaFileFor(name) ? "text-muted-foreground line-through" : ""}>{name}</div>
                  ))}
                </div>
                {unresolvedMissing.length > 0 && <p className="text-xs text-muted-foreground">Select the original files with Add media. Applying is blocked until none are missing.</p>}
              </div>
            )}

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={includeAdditions} onCheckedChange={(value) => setIncludeAdditions(value === true)} />
                Add {plan.additions.length} new questions
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={includeUpdates} onCheckedChange={(value) => setIncludeUpdates(value === true)} />
                Update {plan.updates.length} changed questions
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={includeRemovals} onCheckedChange={(value) => setIncludeRemovals(value === true)} />
                <span className="flex items-center gap-1"><Trash2 className="h-4 w-4 text-destructive" /> Remove {plan.removals.length} old questions absent from this package (off by default)</span>
              </label>
            </div>

            {previewRows.length > 0 && (
              <details className="rounded-md border">
                <summary className="cursor-pointer p-3 text-sm font-medium">Preview changed, new and absent questions ({previewRows.length})</summary>
                <div className="divide-y max-h-80 overflow-y-auto">
                  {previewRows.slice(0, 300).map((entry, index) => (
                    <div key={`${entry.label}-${entry.item.id}-${index}`} className="p-3 text-sm flex gap-3">
                      <span className="w-24 shrink-0 text-xs font-medium">{entry.label}</span>
                      <span className="font-mono text-xs">#{entry.item.id}</span>
                      <span className="text-muted-foreground">{shortText(entry.item.question)}</span>
                    </div>
                  ))}
                  {previewRows.length > 300 && <p className="p-3 text-xs text-muted-foreground">Showing the first 300.</p>}
                </div>
              </details>
            )}

            <Button onClick={apply} disabled={busy !== null || !hasWork || plan.conflicts.length > 0 || unresolvedMissing.length > 0}>
              {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
              Apply reviewed update
            </Button>
            <p className="text-xs text-muted-foreground">On the test site, this creates drafts. Open Admin → Publish to make the approved update live.</p>
          </div>
        )}

        {applied && <div className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm">{applied}</div>}
      </CardContent>
    </Card>
  );
}

function Summary({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="rounded-md border p-3">
      <div className={`text-2xl font-bold ${danger && value ? "text-destructive" : ""}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}
