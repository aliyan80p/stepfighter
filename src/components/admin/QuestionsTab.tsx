import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Pencil, Search, Plus, Trash2, ImagePlus, Check, Eye, Code2 } from "lucide-react";
import {
  listQbanks, searchQuestions, getQuestionFull, updateQuestionFull, deleteQuestion, uploadQuestionMedia,
  type AdminQuestionFull,
} from "@/lib/admin-content.functions";
import { ImportExportPanel } from "./ImportExportPanel";
import { AdminStatusBanner, getAdminSourceFilters, type AdminStatus } from "./AdminStatusBanner";
import { useActiveQbankId } from "@/lib/active-qbank";
import { useMediaToken } from "@/lib/use-media-token";
import { withMediaToken } from "@/lib/media";

type Choice = { id?: number; answer_index: number; answer_text: string };

export function QuestionsTab({
  initialQbankId,
  initialQuestionId,
  onConsumedDeepLink,
}: {
  initialQbankId?: number;
  initialQuestionId?: number;
  onConsumedDeepLink?: () => void;
}) {
  const qbanksFn = useServerFn(listQbanks);
  const searchFn = useServerFn(searchQuestions);
  const getFn = useServerFn(getQuestionFull);

  const activeAppQbankId = useActiveQbankId();
  const qbanksQ = useQuery({ queryKey: ["admin-qbanks"], queryFn: () => qbanksFn() });
  const [qbankId, setQbankId] = useState<number | null>(initialQbankId ?? activeAppQbankId ?? null);
  const [source, setSource] = useState<string>("");
  const [term, setTerm] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [selected, setSelected] = useState<AdminQuestionFull | null>(null);
  const [status, setStatus] = useState<AdminStatus>(null);

  useEffect(() => {
    if (qbankId === null && qbanksQ.data?.rows.length) setQbankId(qbanksQ.data.rows[0].id);
  }, [qbanksQ.data, qbankId]);

  useEffect(() => {
    if (initialQbankId && initialQuestionId) {
      setQbankId(initialQbankId);
      getFn({ data: { qbank_id: initialQbankId, id: initialQuestionId } })
        .then((q) => {
          if (q) setSelected(q);
          else setStatus({ kind: "err", text: `Question #${initialQuestionId} not found.` });
        })
        .catch((e) => setStatus({ kind: "err", text: (e as Error).message }))
        .finally(() => onConsumedDeepLink?.());
    }
  }, [initialQbankId, initialQuestionId]);

  const listQ = useQuery({
    queryKey: ["admin-questions", qbankId, source, submitted],
    queryFn: () => searchFn({ data: { qbank_id: qbankId!, source, search: submitted, limit: 40 } }),
    enabled: qbankId !== null,
  });

  const open = async (id: number) => {
    setStatus(null);
    try {
      const q = await getFn({ data: { qbank_id: qbankId!, id } });
      if (!q) {
        setStatus({ kind: "err", text: "Question not found." });
        return;
      }
      setSelected(q);
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    }
  };

  if (selected) {
    return (
      <QuestionEditor
        question={selected}
        onClose={() => setSelected(null)}
        onSaved={(msg) => {
          setSelected(null);
          setStatus({ kind: "ok", text: msg });
          listQ.refetch();
        }}
      />
    );
  }

  const currentQbank = (qbanksQ.data?.rows ?? []).find((q) => q.id === qbankId);
  const sourceFilters = getAdminSourceFilters(qbankId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-2.5">
        <div className="text-sm font-medium">
          Active Course Scope: <span className="text-primary font-semibold">{currentQbank?.name ?? "Select course"}</span>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">Course</Label>
          <select
            value={qbankId ?? ""}
            onChange={(e) => { setQbankId(Number(e.target.value)); setSource(""); }}
            className="border rounded h-8 px-2 text-sm bg-background"
          >
            {(qbanksQ.data?.rows ?? []).map((q) => (
              <option key={q.id} value={q.id}>{q.name}</option>
            ))}
          </select>
        </div>
      </div>
      {qbankId !== null && (
        <ImportExportPanel
          key={qbankId}
          qbankId={qbankId}
          qbankName={currentQbank?.name ?? "questions"}
          onChanged={() => listQ.refetch()}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Pencil className="h-5 w-5" /> Question bank</CardTitle>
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
                onChange={(e) => { setQbankId(Number(e.target.value)); setSource(""); }}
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
                {sourceFilters.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
            <div className="relative flex-1 min-w-[220px]">
              <Label className="text-xs">Search</Label>
              <Search className="absolute left-3 bottom-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="Question number or any words…"
                className="pl-9"
              />
            </div>
            <Button type="submit" variant="secondary">Search</Button>
          </form>

          {listQ.isLoading ? (
            <div className="text-sm text-muted-foreground py-8 text-center">Loading…</div>
          ) : (
            <div className="divide-y border rounded-md">
              {(listQ.data?.rows ?? []).map((q) => (
                <button
                  key={q.id}
                  onClick={() => open(q.id)}
                  className="w-full text-left p-3 hover:bg-muted/40 transition-colors"
                >
                  <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
                    <span className="font-mono font-semibold text-foreground">#{q.id}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{q.source}</span>
                  </div>
                  <div className="text-sm line-clamp-2">
                    {q.title?.trim() || stripTags(q.question).slice(0, 180)}
                  </div>
                </button>
              ))}
              {!listQ.data?.rows.length && (
                <div className="p-8 text-center text-sm text-muted-foreground">No questions found.</div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function stripTags(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function QuestionEditor({
  question, onClose, onSaved,
}: { question: AdminQuestionFull; onClose: () => void; onSaved: (msg: string) => void }) {
  const saveFn = useServerFn(updateQuestionFull);
  const delFn = useServerFn(deleteQuestion);
  const uploadFn = useServerFn(uploadQuestionMedia);

  const [title, setTitle] = useState(question.title ?? "");
  const [stem, setStem] = useState(question.question);
  const [explanation, setExplanation] = useState(question.explanation ?? "");
  const [correct, setCorrect] = useState<number | null>(question.correct_answer);
  const [mediaName, setMediaName] = useState(question.media_name ?? "");
  const [others, setOthers] = useState<string[]>(
    (question.other_medias ?? "").split(/[;,|\n\r\t]+/).map((s) => s.trim()).filter(Boolean),
  );
  const [choices, setChoices] = useState<Choice[]>(
    question.answers.map((a) => ({ id: a.id, answer_index: a.answer_index, answer_text: a.answer_text })),
  );
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState<AdminStatus>(null);
  const mainFileRef = useRef<HTMLInputElement>(null);
  const extraFileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File, target: "main" | "extra") => {
    setUploading(true);
    setStatus(null);
    try {
      const buf = await file.arrayBuffer();
      let binary = "";
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const res = await uploadFn({
        data: { qbank_id: question.qbank_id, filename: file.name, contentBase64: btoa(binary) },
      });
      if (target === "main") setMediaName(res.name);
      else setOthers((prev) => (prev.includes(res.name) ? prev : [...prev, res.name]));
      setStatus({ kind: "ok", text: `Uploaded ${res.name}` });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const res = await saveFn({
        data: {
          qbank_id: question.qbank_id,
          id: question.id,
          title: title.trim() || null,
          question: stem,
          explanation: explanation.trim() || null,
          correct_answer: correct,
          media_name: mediaName.trim() || null,
          other_medias: others.length ? others.join(",") : null,
          answers: choices.map((c, i) => ({ id: c.id, answer_index: i, answer_text: c.answer_text })),
        },
      });
      onSaved(res.draft ? `Question #${question.id} saved as draft (publish to make live).` : `Question #${question.id} saved.`);
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const removeQuestion = async () => {
    if (!confirm(`Permanently delete Question #${question.id}? This cannot be undone.`)) return;
    setDeleting(true);
    setStatus(null);
    try {
      await delFn({ data: { qbank_id: question.qbank_id, id: question.id } });
      onSaved(`Question #${question.id} permanently deleted.`);
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setDeleting(false);
    }
  };

  const mediaToken = useMediaToken(question.qbank_id);
  const mediaPrefix = question.qbank_id === 2 ? "step1/" : question.qbank_id === 3 ? "step3/" : "";
  const mediaSrc = (name: string) =>
    name.startsWith("http") ? name : withMediaToken(`/api/media/${mediaPrefix}${encodeURIComponent(name)}`, mediaToken);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 gap-2 flex-wrap">
        <CardTitle className="flex items-center gap-2 text-base">
          <Pencil className="h-4 w-4" /> Editing question #{question.id}
          <span className="rounded bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">{question.source}</span>
        </CardTitle>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setPreview((p) => !p)}>
            {preview ? <><Code2 className="h-3.5 w-3.5 mr-1.5" /> Edit HTML</> : <><Eye className="h-3.5 w-3.5 mr-1.5" /> Live Preview</>}
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>Back to list</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />

        {preview ? (
          <div className="space-y-5 rounded-lg border p-4 bg-muted/20">
            {title && <h3 className="text-base font-semibold">{title}</h3>}
            <div className="prose prose-sm dark:prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: stem }} />
            <div className="space-y-1.5">
              {choices.map((c, i) => (
                <div
                  key={c.id ?? i}
                  className={`rounded-md border px-3 py-2 text-sm flex items-start gap-2 ${
                    correct === i
                      ? "border-emerald-500/50 bg-emerald-500/10 font-medium"
                      : "bg-background"
                  }`}
                >
                  <span className="font-mono font-semibold">{String.fromCharCode(65 + i)}.</span>
                  <div className="prose prose-sm dark:prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: c.answer_text }} />
                </div>
              ))}
            </div>
            {explanation && (
              <div className="border-t pt-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Explanation</div>
                <div className="prose prose-sm dark:prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: explanation }} />
              </div>
            )}
          </div>
        ) : (
          <>
            <div>
              <Label>Title / Topic</Label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Acute Coronary Syndrome" />
            </div>

            <div>
              <Label>Question</Label>
              <Textarea value={stem} onChange={(e) => setStem(e.target.value)} rows={10} className="font-mono text-xs" />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Answer choices</Label>
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => setChoices([...choices, { answer_index: choices.length, answer_text: "" }])}
                >
                  <Plus className="h-3 w-3 mr-1" /> Add choice
                </Button>
              </div>
              <div className="space-y-2">
                {choices.map((c, i) => (
                  <div key={c.id ?? `new-${i}`} className="flex items-start gap-2">
                    <Button
                      type="button" size="sm"
                      variant={correct === i ? "default" : "outline"}
                      className="mt-0.5 shrink-0"
                      onClick={() => setCorrect(i)}
                      title="Mark as the correct answer"
                    >
                      {correct === i ? <Check className="h-3 w-3" /> : String.fromCharCode(65 + i)}
                    </Button>
                    <Textarea
                      value={c.answer_text}
                      rows={2}
                      onChange={(e) => {
                        const next = [...choices];
                        next[i] = { ...c, answer_text: e.target.value };
                        setChoices(next);
                      }}
                    />
                    <Button
                      type="button" size="sm" variant="ghost" className="mt-0.5 shrink-0"
                      onClick={() => {
                        setChoices(choices.filter((_, idx) => idx !== i));
                        if (correct === i) setCorrect(null);
                      }}
                    >
                      <Trash2 className="h-3 w-3 text-destructive" />
                    </Button>
                  </div>
                ))}
                {!choices.length && (
                  <p className="text-xs text-muted-foreground">No choices yet — add one.</p>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                The highlighted letter is the correct answer.
              </p>
            </div>

            <div>
              <Label>Explanation</Label>
              <Textarea
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
                rows={12}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-3 border-t pt-4">
              <Label>Images</Label>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[220px]">
                  <Label className="text-xs">Main image file name</Label>
                  <Input value={mediaName} onChange={(e) => setMediaName(e.target.value)} placeholder="none" />
                </div>
                <input
                  ref={mainFileRef} type="file" accept="image/*,video/mp4" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, "main"); e.target.value = ""; }}
                />
                <Button type="button" variant="outline" disabled={uploading} onClick={() => mainFileRef.current?.click()}>
                  <ImagePlus className="h-4 w-4 mr-1" /> {uploading ? "Uploading…" : "Upload"}
                </Button>
              </div>
              {mediaName.trim() && (
                <div className="rounded border p-2 inline-flex items-center gap-3 bg-muted/20">
                  <img
                    src={mediaSrc(mediaName.trim())}
                    alt={mediaName}
                    className="h-16 w-16 rounded object-cover border bg-background"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                  />
                  <span className="text-xs font-mono text-muted-foreground">{mediaName}</span>
                </div>
              )}

              <div>
                <Label className="text-xs">Extra images</Label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {others.map((n) => (
                    <div key={n} className="inline-flex items-center gap-2 text-xs border rounded p-1.5 bg-muted/20">
                      <img
                        src={mediaSrc(n)}
                        alt={n}
                        className="h-10 w-10 rounded object-cover border bg-background"
                        onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                      />
                      <span className="font-mono">{n}</span>
                      <button
                        type="button"
                        onClick={() => setOthers(others.filter((x) => x !== n))}
                        className="text-destructive px-1 font-bold"
                      >×</button>
                    </div>
                  ))}
                  {!others.length && <span className="text-xs text-muted-foreground">None</span>}
                </div>
                <input
                  ref={extraFileRef} type="file" accept="image/*,video/mp4" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, "extra"); e.target.value = ""; }}
                />
                <Button
                  type="button" size="sm" variant="outline" className="mt-2"
                  disabled={uploading} onClick={() => extraFileRef.current?.click()}
                >
                  <ImagePlus className="h-4 w-4 mr-1" /> Add image
                </Button>
              </div>
            </div>
          </>
        )}

        <div className="flex gap-2 border-t pt-4">
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant="ghost"
            className="ml-auto text-destructive"
            disabled={deleting}
            onClick={removeQuestion}
          >
            <Trash2 className="h-4 w-4 mr-1" /> {deleting ? "Deleting…" : "Delete question"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
