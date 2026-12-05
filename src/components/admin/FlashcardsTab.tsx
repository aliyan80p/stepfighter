import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Layers, Upload, Trash2, Image as ImageIcon, CheckCircle2 } from "lucide-react";
import {
  listQbanks,
  compareMediaBatch,
  createMediaSignedUploadBatch,
  registerUploadedMediaBatch,
} from "@/lib/admin-content.functions";
import {
  listPrebuiltDecks,
  importPrebuiltFlashcardsChunk,
  deletePrebuiltDeck,
  clearPrebuiltFlashcards,
} from "@/lib/prebuilt-flashcards.functions";
import { parseFlashcardFile, type ParsedFlashcardDeckResult } from "@/lib/flashcard-reader";
import { useActiveQbankId } from "@/lib/active-qbank";
import { AdminStatusBanner, type AdminStatus } from "./AdminStatusBanner";

export function FlashcardsTab() {
  const qc = useQueryClient();
  const activeAppQbankId = useActiveQbankId();
  const [qbankId, setQbankId] = useState<number>(activeAppQbankId || 1);
  const [parsed, setParsed] = useState<{ fileName: string; result: ParsedFlashcardDeckResult } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<AdminStatus>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const mediaFolderRef = useRef<HTMLInputElement>(null);

  const qbanksFn = useServerFn(listQbanks);
  const listDecksFn = useServerFn(listPrebuiltDecks);
  const importChunkFn = useServerFn(importPrebuiltFlashcardsChunk);
  const deleteDeckFn = useServerFn(deletePrebuiltDeck);
  const clearAllFn = useServerFn(clearPrebuiltFlashcards);
  const compareMediaFn = useServerFn(compareMediaBatch);
  const signedBatchFn = useServerFn(createMediaSignedUploadBatch);
  const registerBatchFn = useServerFn(registerUploadedMediaBatch);

  const qbanksQ = useQuery({ queryKey: ["admin-qbanks"], queryFn: () => qbanksFn() });
  const decksQ = useQuery({
    queryKey: ["admin-prebuilt-fc-decks", qbankId],
    queryFn: () => listDecksFn({ data: { qbankId } }),
  });

  const currentQbank = (qbanksQ.data?.rows ?? []).find((q) => q.id === qbankId);
  const storagePrefix = qbankId === 2 ? "step1/" : qbankId === 3 ? "step3/" : "root";

  const handleSelectFile = async (file: File) => {
    setBusy(`Parsing ${file.name}…`);
    setStatus(null);
    try {
      const result = await parseFlashcardFile(file);
      if (!result.cards.length) {
        setStatus({ kind: "err", text: `No flashcards found in ${file.name}.` });
        setParsed(null);
      } else {
        setParsed({ fileName: file.name, result });
        setStatus({
          kind: "ok",
          text: `Parsed ${result.cards.length.toLocaleString()} flashcards across ${result.decks.length} deck(s) (${result.mediaNames.length} media refs).`,
        });
      }
    } catch (e) {
      setStatus({ kind: "err", text: `Could not parse ${file.name}: ${(e as Error).message}` });
      setParsed(null);
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async () => {
    if (!parsed) return;
    const cards = parsed.result.cards;
    const CHUNK = 150;
    setBusy(`Importing 0 / ${cards.length.toLocaleString()}…`);
    setStatus(null);
    try {
      for (let i = 0; i < cards.length; i += CHUNK) {
        const slice = cards.slice(i, i + CHUNK);
        const isLast = i + CHUNK >= cards.length;
        await importChunkFn({
          data: {
            qbank_id: qbankId,
            cards: slice,
            finalize: isLast,
          },
        });
        setBusy(`Importing ${Math.min(i + CHUNK, cards.length).toLocaleString()} / ${cards.length.toLocaleString()}…`);
      }
      setStatus({
        kind: "ok",
        text: `Imported ${cards.length.toLocaleString()} flashcards into ${currentQbank?.name ?? `Course #${qbankId}`}.`,
      });
      setParsed(null);
      qc.invalidateQueries({ queryKey: ["admin-prebuilt-fc-decks", qbankId] });
      qc.invalidateQueries({ queryKey: ["prebuilt-decks", qbankId] });
    } catch (e) {
      setStatus({ kind: "err", text: `Import failed: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const handleUploadMediaFolder = async (fileList: FileList) => {
    const rawFiles = Array.from(fileList).filter((f) => /\.(png|jpe?g|gif|webp|svg|bmp|mp4|mp3|wav)$/i.test(f.name));
    if (!rawFiles.length) {
      setStatus({ kind: "err", text: "No image/media files found in that folder." });
      return;
    }
    // Deduplicate by sanitized filename (keep largest)
    const fileMap = new Map<string, File>();
    for (const f of rawFiles) {
      const safe = f.name.replace(/[^\w.\-]/g, "_");
      const prev = fileMap.get(safe);
      if (!prev || f.size > prev.size) fileMap.set(safe, f);
    }
    const uniqueFiles = Array.from(fileMap.entries()).map(([name, file]) => ({ name, file }));

    setBusy(`Checking ${uniqueFiles.length.toLocaleString()} media files against ${storagePrefix}…`);
    setStatus(null);
    try {
      const toUpload: { name: string; file: File }[] = [];
      for (let i = 0; i < uniqueFiles.length; i += 200) {
        const chunk = uniqueFiles.slice(i, i + 200);
        const res = await compareMediaFn({
          data: { qbank_id: qbankId, files: chunk.map((c) => ({ name: c.name, size_bytes: c.file.size })) },
        });
        const byName = new Map(chunk.map((c) => [c.name, c.file]));
        for (const r of res.rows) {
          if (r.status === "new" || r.status === "larger") {
            const f = byName.get(r.name);
            if (f) toUpload.push({ name: r.name, file: f });
          }
        }
      }

      if (!toUpload.length) {
        setStatus({ kind: "ok", text: `All ${uniqueFiles.length.toLocaleString()} media files are already up to date in Supabase.` });
        return;
      }

      const succeeded: { name: string; size_bytes: number }[] = [];
      let failedCount = 0;
      const SIGN_BATCH = 20;
      for (let i = 0; i < toUpload.length; i += SIGN_BATCH) {
        const batch = toUpload.slice(i, i + SIGN_BATCH);
        setBusy(`Uploading ${succeeded.length.toLocaleString()} / ${toUpload.length.toLocaleString()} media files…`);
        const res = await signedBatchFn({ data: { qbank_id: qbankId, filenames: batch.map((b) => b.name) } });
        const urlMap = new Map((res?.items ?? []).map((x) => [x.name, x.signedUrl]));
        await Promise.all(
          batch.map(async (b) => {
            const url = urlMap.get(b.name);
            if (!url) {
              failedCount++;
              return;
            }
            try {
              const resp = await fetch(url, {
                method: "PUT",
                headers: { "content-type": b.file.type || "application/octet-stream", "x-upsert": "true" },
                body: b.file,
              });
              if (resp.ok) succeeded.push({ name: b.name, size_bytes: b.file.size });
              else failedCount++;
            } catch {
              failedCount++;
            }
          }),
        );
      }

      if (succeeded.length) {
        setBusy(`Registering ${succeeded.length.toLocaleString()} uploaded files…`);
        for (let i = 0; i < succeeded.length; i += 400) {
          await registerBatchFn({ data: { qbank_id: qbankId, files: succeeded.slice(i, i + 400) } });
        }
      }

      setStatus({
        kind: failedCount ? "err" : "ok",
        text: failedCount
          ? `Uploaded ${succeeded.length}/${toUpload.length} media files (${failedCount} failed).`
          : `Uploaded ${succeeded.length.toLocaleString()} flashcard media files to ${storagePrefix}.`,
      });
    } catch (e) {
      setStatus({ kind: "err", text: `Media upload failed: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteDeck = async (deckId: number, name: string) => {
    if (!window.confirm(`Delete prebuilt deck "${name}" and all its cards?`)) return;
    setBusy(`Deleting ${name}…`);
    try {
      await deleteDeckFn({ data: { qbank_id: qbankId, deck_id: deckId } });
      setStatus({ kind: "ok", text: `Deleted deck "${name}".` });
      qc.invalidateQueries({ queryKey: ["admin-prebuilt-fc-decks", qbankId] });
      qc.invalidateQueries({ queryKey: ["prebuilt-decks", qbankId] });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm(`Delete ALL prebuilt flashcard decks for ${currentQbank?.name ?? `Course #${qbankId}`}?`)) return;
    setBusy("Clearing prebuilt decks…");
    try {
      await clearAllFn({ data: { qbank_id: qbankId } });
      setStatus({ kind: "ok", text: `Cleared all prebuilt flashcard decks for ${currentQbank?.name}.` });
      qc.invalidateQueries({ queryKey: ["admin-prebuilt-fc-decks", qbankId] });
      qc.invalidateQueries({ queryKey: ["prebuilt-decks", qbankId] });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const decks = decksQ.data?.decks ?? [];
  const totalCards = decksQ.data?.totalCards ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-2.5">
        <div className="text-sm font-medium">
          Prebuilt Flashcards Scope: <span className="text-primary font-semibold">{currentQbank?.name ?? "Select course"}</span>
          <span className="ml-2 text-xs text-muted-foreground font-mono">media: {storagePrefix}</span>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">Course</Label>
          <select
            value={qbankId}
            onChange={(e) => { setQbankId(Number(e.target.value)); setParsed(null); setStatus(null); }}
            className="border rounded h-8 px-2 text-sm bg-background"
          >
            {(qbanksQ.data?.rows ?? []).map((q) => (
              <option key={q.id} value={q.id}>{q.name}</option>
            ))}
          </select>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Layers className="h-4 w-4" /> Import Prebuilt Flashcard Decks (.db / .json / .csv)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".db,.sqlite,.sqlite3,.json,.csv,.tsv"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleSelectFile(f); e.target.value = ""; }}
            />
            <Button size="sm" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              <Upload className="h-4 w-4 mr-1.5" /> Select Flashcard File (.db / .json / .csv)
            </Button>

            <input
              ref={mediaFolderRef}
              type="file"
              multiple
              {...({ webkitdirectory: "", directory: "" } as any)}
              className="hidden"
              onChange={(e) => { if (e.target.files?.length) handleUploadMediaFolder(e.target.files); e.target.value = ""; }}
            />
            <Button size="sm" variant="secondary" onClick={() => mediaFolderRef.current?.click()} disabled={busy !== null}>
              <ImageIcon className="h-4 w-4 mr-1.5" /> Upload Flashcard Media Folder
            </Button>

            {busy && <span className="text-xs text-muted-foreground font-medium ml-2">{busy}</span>}
          </div>

          {parsed && (
            <div className="rounded-lg border bg-muted/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">{parsed.fileName}</div>
                  <div className="text-xs text-muted-foreground">
                    {parsed.result.cards.length.toLocaleString()} cards · {parsed.result.decks.length} decks · {parsed.result.mediaNames.length} media refs
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => setParsed(null)} disabled={busy !== null}>Cancel</Button>
                  <Button size="sm" onClick={handleImport} disabled={busy !== null}>
                    <CheckCircle2 className="h-4 w-4 mr-1.5" /> Import {parsed.result.cards.length.toLocaleString()} Cards to Supabase
                  </Button>
                </div>
              </div>

              <div className="max-h-44 overflow-auto rounded border bg-background p-2 text-xs grid grid-cols-2 md:grid-cols-3 gap-1.5">
                {parsed.result.decks.map((d) => (
                  <div key={d.name} className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-muted/40">
                    <span className="truncate font-medium">{d.name}</span>
                    <span className="tabular-nums text-muted-foreground">{d.count}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base">
            Live Prebuilt Decks in Supabase ({decks.length} decks · {totalCards.toLocaleString()} cards)
          </CardTitle>
          {decks.length > 0 && (
            <Button size="sm" variant="destructive" onClick={handleClearAll} disabled={busy !== null}>
              <Trash2 className="h-3.5 w-3.5 mr-1" /> Clear All
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {decksQ.isLoading ? (
            <div className="text-sm text-muted-foreground">Loading decks…</div>
          ) : decks.length === 0 ? (
            <div className="text-sm text-muted-foreground">
              No prebuilt flashcard decks imported for {currentQbank?.name ?? "this course"} yet. Select a `.db`, `.json`, or `.csv` file above to import.
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {decks.map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{d.name}</div>
                    {d.category && <div className="text-xs text-muted-foreground truncate">{d.category}</div>}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-semibold tabular-nums text-muted-foreground">
                      {d.card_count.toLocaleString()} cards
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-destructive hover:text-destructive"
                      onClick={() => handleDeleteDeck(d.id, d.name)}
                      disabled={busy !== null}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
