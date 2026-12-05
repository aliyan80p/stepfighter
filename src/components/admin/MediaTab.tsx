import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Image as ImageIcon, Search, Trash2, Upload, AlertTriangle, Copy, Check, LayoutGrid, List } from "lucide-react";
import {
  listQbanks, listMedia, deleteMedia, findMissingMedia, uploadQuestionMedia,
} from "@/lib/admin-content.functions";
import { AdminStatusBanner, getAdminSourceFilters, type AdminStatus } from "./AdminStatusBanner";
import { useActiveQbankId } from "@/lib/active-qbank";
import { useMediaToken } from "@/lib/use-media-token";
import { withMediaToken } from "@/lib/media";

export function MediaTab() {
  const qbanksFn = useServerFn(listQbanks);
  const listFn = useServerFn(listMedia);
  const delFn = useServerFn(deleteMedia);
  const missingFn = useServerFn(findMissingMedia);
  const uploadFn = useServerFn(uploadQuestionMedia);

  const activeAppQbankId = useActiveQbankId();
  const qbanksQ = useQuery({ queryKey: ["admin-qbanks"], queryFn: () => qbanksFn() });
  const [qbankId, setQbankId] = useState<number | null>(activeAppQbankId ?? null);
  const mediaToken = useMediaToken(qbankId);
  const [source, setSource] = useState<string>("");
  const [term, setTerm] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [copiedName, setCopiedName] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ question_id: number; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<AdminStatus>(null);

  useEffect(() => {
    if (qbankId === null && qbanksQ.data?.rows.length) setQbankId(qbanksQ.data.rows[0].id);
  }, [qbanksQ.data, qbankId]);

  const mediaQ = useQuery({
    queryKey: ["admin-media", qbankId, source, submitted],
    queryFn: () => listFn({ data: { qbank_id: qbankId!, source, search: submitted, limit: 100 } }),
    enabled: qbankId !== null,
  });

  const copyName = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name);
      setCopiedName(name);
      setTimeout(() => setCopiedName((cur) => (cur === name ? null : cur)), 1500);
    } catch {
      setStatus({ kind: "err", text: "Could not copy to clipboard." });
    }
  };

  const upload = async (file: File) => {
    if (qbankId === null) return;
    setBusy(true);
    setStatus(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 8192) {
        bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      }
      await uploadFn({
        data: { qbank_id: qbankId, filename: file.name, contentBase64: btoa(bin) },
      });
      setStatus({ kind: "ok", text: `Uploaded ${file.name}.` });
      mediaQ.refetch();
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    }
    setBusy(false);
  };

  const remove = async (name: string) => {
    if (qbankId === null) return;
    if (!window.confirm(`Delete ${name}?`)) return;
    setStatus(null);
    try {
      await delFn({ data: { qbank_id: qbankId, name } });
      setStatus({ kind: "ok", text: `Deleted ${name}.` });
      mediaQ.refetch();
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    }
  };

  const checkMissing = async () => {
    if (qbankId === null) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await missingFn({ data: { qbank_id: qbankId } });
      setMissing(res.rows);
      setStatus({
        kind: res.rows.length ? "err" : "ok",
        text: res.rows.length
          ? `${res.rows.length} images are referenced in questions but not stored.`
          : "Every referenced image is present.",
      });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    }
    setBusy(false);
  };

  const isImage = (name: string) => /\.(png|jpe?g|gif|webp|svg)$/i.test(name);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="flex items-center gap-2">
            <ImageIcon className="h-5 w-5" /> Media library
            {qbankId !== null && (
              <span className="text-xs font-normal rounded-full border bg-muted/50 px-2.5 py-0.5 text-muted-foreground font-mono">
                {qbankId === 2 ? "step1/" : qbankId === 3 ? "step3/" : "root"}
              </span>
            )}
          </CardTitle>
          <div className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 ${viewMode === "grid" ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 ${viewMode === "list" ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`}
            >
              <List className="h-3.5 w-3.5" /> List
            </button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />
          <form
            onSubmit={(e) => { e.preventDefault(); setSubmitted(term); }}
            className="flex flex-wrap gap-2 items-end"
          >
            <div>
              <Label className="text-xs">Course</Label>
              <select
                value={qbankId ?? ""}
                onChange={(e) => { setQbankId(Number(e.target.value)); setSource(""); setMissing(null); }}
                className="border rounded h-9 px-2 text-sm block bg-background"
              >
                {(qbanksQ.data?.rows ?? []).map((q) => (
                  <option key={q.id} value={q.id}>{q.name}</option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Source</Label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className="border rounded h-9 px-2 text-sm block bg-background"
              >
                {getAdminSourceFilters(qbankId).map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
            <div className="relative flex-1 min-w-[220px]">
              <Label className="text-xs">Search file names</Label>
              <Search className="absolute left-3 bottom-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={term} onChange={(e) => setTerm(e.target.value)} className="pl-9" placeholder="e.g. big_ or l75496" />
            </div>
            <Button type="submit" variant="secondary">Search</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={checkMissing}>
              <AlertTriangle className="h-4 w-4 mr-1" /> Check missing
            </Button>
            <label className="inline-flex">
              <input
                type="file"
                accept="image/*,video/*"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }}
              />
              <span className="inline-flex items-center h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm cursor-pointer">
                <Upload className="h-4 w-4 mr-1" /> Upload
              </span>
            </label>
          </form>

          <div className="text-xs text-muted-foreground">
            {mediaQ.data ? `${mediaQ.data.total.toLocaleString()} files in this course (showing up to 100)` : ""}
          </div>

          {mediaQ.isLoading ? (
            <div className="p-6 text-sm text-muted-foreground text-center border rounded-md">Loading…</div>
          ) : !mediaQ.data?.rows.length ? (
            <div className="p-6 text-sm text-muted-foreground text-center border rounded-md">No files found.</div>
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 max-h-[60vh] overflow-y-auto p-1">
              {mediaQ.data.rows.map((m) => (
                <div key={m.name} className="border rounded-lg overflow-hidden bg-card flex flex-col">
                  <div className="h-28 bg-muted/40 flex items-center justify-center overflow-hidden p-1">
                    {isImage(m.name) ? (
                      <img
                        src={withMediaToken(`/api/media/${qbankId === 2 ? "step1/" : qbankId === 3 ? "step3/" : ""}${encodeURIComponent(m.name)}`, mediaToken)}
                        alt={m.name}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <ImageIcon className="h-8 w-8 text-muted-foreground/50" />
                    )}
                  </div>
                  <div className="p-2 border-t space-y-1.5">
                    <div className="text-[11px] font-mono truncate" title={m.name}>{m.name}</div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-muted-foreground">
                        {m.size_bytes ? `${Math.round(m.size_bytes / 1024)} KB` : "—"}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => copyName(m.name)} title="Copy filename">
                          {copiedName === m.name ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-destructive" onClick={() => remove(m.name)} title="Delete">
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="divide-y border rounded-md max-h-[55vh] overflow-y-auto">
              {mediaQ.data.rows.map((m) => (
                <div key={m.name} className="flex items-center gap-2 p-2">
                  {isImage(m.name) && (
                    <img
                      src={withMediaToken(`/api/media/${qbankId === 2 ? "step1/" : qbankId === 3 ? "step3/" : ""}${encodeURIComponent(m.name)}`, mediaToken)}
                      alt={m.name}
                      loading="lazy"
                      className="h-9 w-9 rounded object-cover border shrink-0 bg-muted/30"
                    />
                  )}
                  <span className="flex-1 text-sm font-mono truncate">{m.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {m.size_bytes ? `${Math.round(m.size_bytes / 1024)} KB` : ""}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => copyName(m.name)} title="Copy filename">
                    {copiedName === m.name ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove(m.name)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {missing && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Referenced but not stored ({missing.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {missing.length === 0 ? (
              <p className="text-sm text-muted-foreground">Every image used by a question is present.</p>
            ) : (
              <div className="text-sm font-mono max-h-60 overflow-y-auto space-y-1">
                {missing.map((m) => (
                  <div key={`${m.question_id}-${m.name}`}>
                    Q{m.question_id} → {m.name}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
