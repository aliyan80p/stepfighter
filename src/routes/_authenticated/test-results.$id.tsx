import { createFileRoute, Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { getTest } from "@/lib/qbank.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Activity, ListOrdered, StickyNote, CheckCircle2, ChevronRight, XCircle,
  TrendingUp, TrendingDown, Minus, ArrowUpDown, Filter, Settings2, X, Copy, Check,
  ArrowRightLeft, RefreshCw, Repeat, Target, AlertTriangle, Search, Eye, Sparkles, Download,
} from "lucide-react";
import { Loader } from "@/components/loader";
import { TestAnalysisPane } from "./performance.ai-test-analysis";
import { buildBlockMarkdown, copyText, getClaudeProjectUrl, openClaudeTarget, setClaudeProjectUrl } from "@/lib/ai-study-export";


export const Route = createFileRoute("/_authenticated/test-results/$id")({
  component: TestResults,
});

type Status = "correct" | "wrong" | "omitted";
type SortKey = "id" | "subject" | "system" | "topic" | "others" | "time" | "status";

function TestResults() {
  const { id } = Route.useParams();
  const fn = useServerFn(getTest);
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({
    queryKey: ["test-results", id],
    queryFn: () => fn({ data: { id: Number(id) } }),
    staleTime: 60_000,
    refetchOnMount: "always",
    retry: false,
  });

  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const [tab, setTab] = useState<"results" | "analysis">(() => {
    if (typeof window === "undefined") return "results";
    return new URLSearchParams(window.location.search).get("tab") === "analysis" ? "analysis" : "results";
  });
  useEffect(() => {
    const next = new URLSearchParams(searchStr).get("tab") === "analysis" ? "analysis" : "results";
    setTab(next);
  }, [id, searchStr]);
  const [pageSize, setPageSize] = useState(40);
  const [statusFilter, setStatusFilter] = useState<"all" | Status>("all");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("id");
  const [sortAsc, setSortAsc] = useState(true);
  const [showQList, setShowQList] = useState(false);

  const rows = useMemo(() => {
    if (!data) return [];
    return data.questions.map((q, idx) => {
      const a = data.attemptsByQ[q.id];
      const status: Status = !a || a.selected_answer == null ? "omitted" : a.is_correct ? "correct" : "wrong";
      const rawReason = String((a as any)?.mistake_reason ?? "");
      const isOvertime = rawReason === "overtime_solved" || rawReason.startsWith("overtime_solved:");
      // Real peer accuracy from Supabase `questions.corr_taken / ppl_taken`
      // (skip NBME/CMS placeholder rows where ppl_taken=100 and corr_taken<=1)
      const ppl = Number((q as any).ppl_taken ?? 0);
      const corr = Number((q as any).corr_taken ?? 0);
      const isPlaceholder = ppl === 100 && corr <= 1;
      const others = !isPlaceholder && ppl > 0 ? Math.round((corr / ppl) * 1000) / 10 : null;
      const time = (a as any)?.time_seconds ?? 0;
      const qDashMatch = (q.title ?? "").trim().match(/^Question\s*-\s*(\d+)$/i);
      const displayId = qDashMatch ? Number(qDashMatch[1]) : q.id;
      const topic = qDashMatch ? "—" : (q.title?.trim() || "—");
      return {
        index: idx + 1,
        id: q.id,
        displayId,
        subject: (q.subject_id != null && data.subjectMap[q.subject_id]) || "—",
        system: (q.system_id != null && data.systemMap[q.system_id]) || "—",
        topic,
        status,
        isOvertime,
        others,
        time,
      };
    });
  }, [data]);

  const totals = useMemo(() => {
    const correct = rows.filter((r) => r.status === "correct").length;
    const wrong = rows.filter((r) => r.status === "wrong").length;
    const omitted = rows.filter((r) => r.status === "omitted").length;
    const overtimeRows = rows.filter((r) => r.isOvertime && r.status !== "omitted");
    const overtimeSolved = overtimeRows.length;
    const overtimeRight = overtimeRows.filter((r) => r.status === "correct").length;
    const timedCorrect = rows.filter((r) => r.status === "correct" && !r.isOvertime).length;
    const timedWrong = rows.filter((r) => r.status === "wrong" && !r.isOvertime).length;
    const timedOmitted = Math.max(0, rows.length - timedCorrect - timedWrong);
    const timedScore = rows.length ? (timedCorrect / rows.length) * 100 : 0;
    const score = rows.length ? (correct / rows.length) * 100 : 0;
    const peerRows = rows.filter((r): r is typeof r & { others: number } => r.others != null);
    const peer = peerRows.length ? peerRows.reduce((s, r) => s + r.others, 0) / peerRows.length : null;
    // Best/worst subject by accuracy (fall back to system if subject is missing)
    const bySub: Record<string, { c: number; t: number; o: number }> = {};
    for (const r of rows) {
      const label = r.subject !== "—" ? r.subject : r.system !== "—" ? r.system : null;
      if (!label) continue;
      bySub[label] ??= { c: 0, t: 0, o: 0 };
      bySub[label].t += 1;
      if (r.status === "correct") bySub[label].c += 1;
      if (r.status === "omitted") bySub[label].o += 1;
    }
    const subjectStats = Object.entries(bySub).map(([name, v]) => ({
      name, accuracy: v.t ? (v.c / v.t) * 100 : 0, total: v.t, omitted: v.o,
    }));
    const sorted = [...subjectStats].sort((a, b) => b.accuracy - a.accuracy);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    const mostOmitted = [...subjectStats].sort((a, b) => b.omitted - a.omitted)[0];
    return {
      correct, wrong, omitted, score, peer, best, worst, mostOmitted,
      overtimeSolved, overtimeRight, timedCorrect, timedWrong, timedOmitted, timedScore,
    };
  }, [rows]);

  const filtered = useMemo(() => {
    let out = rows;
    if (statusFilter !== "all") out = out.filter((r) => r.status === statusFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      out = out.filter(
        (r) =>
          String(r.displayId).includes(q) ||
          String(r.id).includes(q) ||
          r.subject.toLowerCase().includes(q) ||
          r.system.toLowerCase().includes(q) ||
          r.topic.toLowerCase().includes(q),
      );
    }
    out = [...out].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "id": cmp = a.index - b.index; break;
        case "subject": cmp = a.subject.localeCompare(b.subject); break;
        case "system": cmp = a.system.localeCompare(b.system); break;
        case "topic": cmp = a.topic.localeCompare(b.topic); break;
        case "others": cmp = (a.others ?? -1) - (b.others ?? -1); break;
        case "time": cmp = a.time - b.time; break;
        case "status": cmp = a.status.localeCompare(b.status); break;
      }
      return sortAsc ? cmp : -cmp;
    });
    return out.slice(0, pageSize);
  }, [rows, statusFilter, search, sortKey, sortAsc, pageSize]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setSortAsc((v) => !v);
    else { setSortKey(k); setSortAsc(true); }
  };

  if (error) {
    return <Navigate to="/tests" replace />;
  }
  if (isLoading || !data) {
    return (
      <div className="min-h-[75vh] w-full flex items-center justify-center p-8">
        <Loader label="Loading results" />
      </div>
    );
  }

  const saMatch = /^(SA\d+|NBME\d+)\s+Block\s+#\d+$/i.exec(data.test.name ?? "");
  const qbankSlug = data.qbankId === 2 ? "step1" : data.qbankId === 3 ? "step3" : "step2";
  let isLockedFullBlock = false;
  if (saMatch && typeof window !== "undefined") {
    try {
      isLockedFullBlock =
        window.localStorage.getItem(`sf:sa:locked-full:${qbankSlug}:${saMatch[1].toUpperCase()}`) === "1";
    } catch {}
  }

  if (isLockedFullBlock) {
    return (
      <div className="sf-fluid-page">
        <div className="rounded-2xl border border-primary/25 bg-card p-8 sm:p-10 text-center space-y-3 max-w-lg mx-auto mt-10">
          <div className="font-semibold text-base text-foreground">Full Report Mode Active</div>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Individual block results for <strong>{data.test.name}</strong> stay hidden until all blocks of this assessment are completed.
          </p>
          <div className="pt-1">
            <Link
              to="/self-assessments/assessments"
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
            >
              Return to Assessment Blocks
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const mode = data.test.mode;
  const created = new Date(data.test.created_at);
  const belowPeer = totals.peer != null && totals.score < totals.peer;

  return (
    <div className="sf-fluid-page space-y-6">
      {/* Top tabs + name */}
      <div className="rounded-2xl border border-border bg-card p-4 md:p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex gap-2">
          <TabBtn active={tab === "results"} onClick={() => setTab("results")}>Test Results</TabBtn>
          <TabBtn active={tab === "analysis"} onClick={() => setTab("analysis")}>Test Analysis</TabBtn>
        </div>
        <div className="flex items-center gap-6 text-sm">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Test Name</div>
            <div className="font-medium">{(data.test as any).name || `Custom Quiz ${created.toLocaleDateString("en-GB")}, ${created.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">ID</div>
            <div className="font-bold">{data.test.id}</div>
          </div>
        </div>
      </div>

      {tab === "analysis" ? (
        <TestAnalysisPane testId={Number(id)} embedded />
      ) : (
      <>
      {/* Workspace toolbar */}


      <div className="rounded-2xl border border-border bg-card p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Workspace</div>
          <div className="font-medium">Quiz tools and shortcuts</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowQList(true)}><ListOrdered className="h-4 w-4 mr-1.5" /> Questions List</Button>
          {totals.wrong + totals.omitted > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const { content } = buildBlockMarkdown(data, "missed");
                void copyText(content);
                openClaudeTarget();
              }}
              className="border-primary/40 text-primary hover:bg-primary/10"
            >
              <Sparkles className="h-4 w-4 mr-1.5" /> Missed → Claude
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            title="Full block with full details on missed questions and compact summaries on correct ones (~55% fewer tokens)"
            onClick={() => {
              const { content } = buildBlockMarkdown(data, "smart");
              void copyText(content);
              openClaudeTarget();
            }}
            className="border-primary/40 text-primary hover:bg-primary/10"
          >
            <Sparkles className="h-4 w-4 mr-1.5" /> Smart Block → Claude
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const { content } = buildBlockMarkdown(data, "all");
              void copyText(content);
              openClaudeTarget();
            }}
            className="border-primary/40 text-primary hover:bg-primary/10"
          >
            <Copy className="h-4 w-4 mr-1.5" /> Full Block → Claude
          </Button>
          <Button
            variant="ghost"
            size="sm"
            title="Set your Claude Project URL"
            onClick={() => {
              const current = getClaudeProjectUrl();
              const next = window.prompt(
                "Paste your Claude Project URL (e.g. https://claude.ai/project/...). Leave blank to use claude.ai/new:",
                current,
              );
              if (next !== null) setClaudeProjectUrl(next);
            }}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Link Project
          </Button>
          {totals.omitted > 0 && (
            <Button
              size="sm"
              onClick={() =>
                navigate({
                  to: "/test/$id",
                  params: { id },
                  search: { omittedOnly: "1" } as any,
                })
              }
              className="bg-amber-500 hover:bg-amber-600 text-white"
            >
              Solve {totals.omitted} Omitted (Untimed)
            </Button>
          )}
          <Button size="sm" onClick={() => navigate({ to: "/test/$id", params: { id } })}>
            <CheckCircle2 className="h-4 w-4 mr-1.5" /> Review
          </Button>
        </div>
      </div>


      {/* Performance Overview — clean, theme-native medical score report */}
      <div className="sf-stagger grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Main Score Card */}
        <div className="lg:col-span-7 relative overflow-hidden rounded-2xl border border-border bg-card p-4 sm:p-6 shadow-sm flex flex-col justify-between gap-5 sm:gap-6">
          {/* Subtle theme-native accent top bar & soft glow */}
          <div className="absolute inset-x-0 top-0 h-1 bg-primary" />
          <div
            aria-hidden
            className="pointer-events-none absolute -top-20 -right-20 h-56 w-56 rounded-full opacity-[0.09] blur-3xl"
            style={{ background: "var(--primary)" }}
          />

          <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="space-y-3 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-primary bg-primary/10 rounded-full px-3 py-1">
                  <Activity className="h-3.5 w-3.5" />
                  Performance Overview
                </span>
                {totals.peer != null && (
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold rounded-full px-2.5 py-1 ${
                      belowPeer
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {belowPeer ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Needs Focus
                      </>
                    ) : (
                      <>
                        <Target className="h-3.5 w-3.5" />
                        Above Peer Avg
                      </>
                    )}
                  </span>
                )}
              </div>

              <div>
                <div className="text-xs uppercase tracking-wider text-muted-foreground font-medium">
                  {totals.overtimeSolved > 0 ? "Adjusted Score (With Omitted Solved)" : "Overall Score"}
                </div>
                <div className="flex items-baseline gap-3 mt-0.5">
                  <span className="text-5xl font-extrabold tracking-tight text-foreground tabular-nums">
                    {totals.score.toFixed(1)}
                    <span className="text-2xl font-bold text-muted-foreground ml-0.5">%</span>
                  </span>
                  <span className="text-xs text-muted-foreground font-medium">
                    {totals.correct} / {rows.length} correct
                  </span>
                </div>
                {totals.overtimeSolved > 0 && (
                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-md">
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                        Official Timed Score
                      </div>
                      <div className="text-base font-bold tabular-nums text-amber-700 dark:text-amber-300 mt-0.5">
                        {totals.timedScore.toFixed(1)}%{" "}
                        <span className="text-[11px] font-medium opacity-80">
                          ({totals.timedCorrect}/{rows.length}, {totals.timedOmitted} omitted)
                        </span>
                      </div>
                    </div>
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                        From Omitted Solved
                      </div>
                      <div className="text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-300 mt-0.5">
                        +{totals.overtimeRight}/{totals.overtimeSolved}{" "}
                        <span className="text-[11px] font-medium opacity-80">
                          (+{(totals.score - totals.timedScore).toFixed(1)}%)
                        </span>
                      </div>
                    </div>
                  </div>
                )}
                <p className="text-sm text-muted-foreground mt-2 max-w-md leading-relaxed">
                  {totals.peer == null
                    ? "Review your missed and omitted questions below to lock in key concepts."
                    : belowPeer
                      ? `You are ${(totals.peer - totals.score).toFixed(1)}% below the peer average (${totals.peer.toFixed(1)}%). Focus on weaker subjects first.`
                      : `You are ${(totals.score - totals.peer).toFixed(1)}% above the peer average (${totals.peer.toFixed(1)}%). Strong work.`}
                </p>
              </div>
            </div>

            <Donut value={totals.score} peer={totals.peer ?? 0} />
          </div>

          {/* Score vs Peer comparison bar */}
          <div className="relative space-y-3 pt-4 border-t border-border">
            <BarLine label="Your Score" value={totals.score} tone="mine" />
            {totals.peer != null && <BarLine label="Peer Average" value={totals.peer} tone="peer" />}
          </div>

          {/* Clean Breakdown Counters */}
          <div className="relative grid grid-cols-3 gap-2.5">
            <MiniStat
              icon={<CheckCircle2 className="h-4 w-4 text-emerald-500" />}
              label="Correct"
              value={String(totals.correct)}
            />
            <MiniStat
              icon={<XCircle className="h-4 w-4 text-rose-500" />}
              label="Incorrect"
              value={String(totals.wrong)}
            />
            <MiniStat
              icon={<Minus className="h-4 w-4 text-muted-foreground" />}
              label="Omitted"
              value={String(totals.omitted)}
            />
          </div>
        </div>

        {/* Clinical Subject Insights */}
        <div className="lg:col-span-5 flex flex-col justify-between gap-3">
          <InsightCard
            tone="success"
            icon={<TrendingUp className="h-4 w-4" />}
            label="Strongest Subject"
            tag={totals.best ? `${totals.best.accuracy.toFixed(0)}%` : "Strength"}
            value={totals.best?.name ?? "—"}
            desc="Highest accuracy in this block."
          />
          <InsightCard
            tone="danger"
            icon={<TrendingDown className="h-4 w-4" />}
            label="Needs Review"
            tag={totals.worst ? `${totals.worst.accuracy.toFixed(0)}%` : "Focus"}
            value={totals.worst?.name ?? "—"}
            desc="Top priority for score improvement."
          />
          <InsightCard
            tone="info"
            icon={<Minus className="h-4 w-4" />}
            label="Most Omitted"
            tag={totals.mostOmitted && totals.mostOmitted.omitted > 0 ? `${totals.mostOmitted.omitted} skipped` : "Clean"}
            value={totals.mostOmitted && totals.mostOmitted.omitted > 0 ? totals.mostOmitted.name : "No omissions"}
            desc={totals.mostOmitted && totals.mostOmitted.omitted > 0 ? "Skipped questions clustered here." : "Every question was attempted."}
          />
        </div>
      </div>

      {/* Answer Changes on retake */}
      {(() => {
        const ac = data.answerChanges;
        const totalChanges = ac.correctToIncorrect + ac.incorrectToCorrect + ac.incorrectToIncorrect;
        return (
          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex items-center justify-between mb-1">
              <div className="font-semibold">Answer Changes</div>
              <span className="text-xs text-muted-foreground">Compared to your previous attempts on these questions</span>
            </div>
            {totalChanges === 0 ? (
              <div className="text-sm text-muted-foreground mt-3">No prior attempts on these questions — this is your first pass.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
                <ChangeStat icon={ArrowRightLeft} tone="rose" label="Correct → Incorrect" value={ac.correctToIncorrect} hint="Second-guessed a right answer" />
                <ChangeStat icon={RefreshCw} tone="green" label="Incorrect → Correct" value={ac.incorrectToCorrect} hint="Learned from a past miss" />
                <ChangeStat icon={Repeat} tone="amber" label="Incorrect → Incorrect" value={ac.incorrectToIncorrect} hint="Missed again — review needed" />
              </div>
            )}
          </div>
        );
      })()}

      {/* Compact Clinical Studio Table Controls */}
      <div className="rounded-xl border border-border bg-card p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all", label: `All (${rows.length})` },
              { id: "correct", label: `Correct (${totals.correct})` },
              { id: "wrong", label: `Incorrect (${totals.wrong})` },
              { id: "omitted", label: `Omitted (${totals.omitted})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                statusFilter === f.id
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background border-border text-muted-foreground hover:text-foreground hover:bg-accent/50"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 sm:w-56 sm:flex-initial">
            <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, subject, topic…"
              className="pl-8 h-8 text-xs"
            />
          </div>
          <Select value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
            <SelectTrigger className="w-[82px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{[10, 20, 40, 100, 500].map((n) => <SelectItem key={n} value={String(n)}>{n} rows</SelectItem>)}</SelectContent>
          </Select>
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs font-medium capitalize text-muted-foreground">
            <Settings2 className="h-3.5 w-3.5 text-primary" />
            {mode === "practice" || mode === "tutor" ? "Tutor" : "Exam"}
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card overflow-hidden shadow-sm">
        <div className="bg-muted/40 border-b border-border hidden md:grid grid-cols-[64px_1fr_1.3fr_1.3fr_1.7fr_0.95fr_0.85fr_92px] gap-3 px-4 py-2.5 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground">
          <div>Status</div>
          <SortH label="ID" k="id" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <SortH label="Subjects" k="subject" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <SortH label="Systems" k="system" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <SortH label="Topics" k="topic" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <SortH label="% Others" k="others" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <SortH label="Time" k="time" sortKey={sortKey} sortAsc={sortAsc} onSort={toggleSort} />
          <div className="text-right">Review</div>
        </div>
        <div className="divide-y divide-border">
          {filtered.length === 0 && <div className="p-8 text-center text-sm text-muted-foreground">No questions match this filter.</div>}
          {filtered.map((r) => (
            <div key={r.id} className="px-3.5 sm:px-4 py-3 hover:bg-muted/25 transition-colors">
              {/* Compact iPhone/iPad Portrait Card */}
              <div className="md:hidden space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <StatusDot status={r.status} />
                    <span className="text-[11px] text-muted-foreground bg-muted rounded px-1.5 py-0.5 tabular-nums">#{r.index}</span>
                    <span className="font-semibold text-sm tabular-nums">{r.displayId}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] tabular-nums">
                      {r.others != null ? `${r.others.toFixed(0)}%` : "—"}
                    </span>
                    <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] tabular-nums">
                      {r.time}s
                    </span>
                    <Link
                      to="/test/$id"
                      params={{ id }}
                      search={{ q: r.index - 1 } as any}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-background hover:bg-primary hover:text-primary-foreground hover:border-primary px-2.5 py-1.5 text-xs font-medium transition-colors"
                    >
                      <Eye className="h-3.5 w-3.5" /> Open
                    </Link>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground leading-snug">
                  {r.subject !== "—" && <span className="text-foreground font-medium">{r.subject}</span>}
                  {r.subject !== "—" && r.system !== "—" && <span> · </span>}
                  {r.system !== "—" && (
                    <span className={r.subject === "—" ? "text-foreground font-medium" : undefined}>{r.system}</span>
                  )}
                </div>
                {r.topic && r.topic !== "—" && <div className="text-xs text-primary font-medium leading-snug">{r.topic}</div>}
              </div>

              {/* Desktop / iPad Landscape Table Row */}
              <div className="hidden md:grid md:grid-cols-[64px_1fr_1.3fr_1.3fr_1.7fr_0.95fr_0.85fr_92px] md:gap-3 md:items-center">
                <div className="flex items-center gap-2">
                  <StatusDot status={r.status} />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground bg-muted rounded px-1.5 py-0.5 tabular-nums">#{r.index}</span>
                  <span className="font-semibold text-sm tabular-nums">{r.displayId}</span>
                  {r.isOvertime && (
                    <span className="text-[10px] font-semibold rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1.5 py-0.5">
                      Overtime
                    </span>
                  )}
                </div>
                <div className="text-sm truncate" title={r.subject}>{r.subject}</div>
                <div className="text-sm truncate" title={r.system}>{r.system}</div>
                <div className={`text-sm truncate ${r.topic === "—" ? "text-muted-foreground" : "text-primary font-medium"}`} title={r.topic}>{r.topic}</div>
                <div><span className="inline-block rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs tabular-nums">{r.others != null ? `${r.others.toFixed(1)}%` : "—"}</span></div>
                <div><span className="inline-block rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs tabular-nums">{r.time}s</span></div>
                <div className="text-right">
                  <Link
                    to="/test/$id"
                    params={{ id }}
                    search={{ q: r.index - 1 } as any}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-background hover:bg-primary hover:text-primary-foreground hover:border-primary px-2.5 py-1 text-xs font-medium transition-colors"
                  >
                    <Eye className="h-3.5 w-3.5" /> Open
                  </Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {showQList && (
        <QuestionsListModal
          onClose={() => setShowQList(false)}
          allIds={rows.map((r) => r.displayId)}
          wrongIds={rows.filter((r) => r.status === "wrong").map((r) => r.displayId)}
          omittedIds={rows.filter((r) => r.status === "omitted").map((r) => r.displayId)}
        />
      )}
      </>
      )}
    </div>

  );
}

function ChangeStat({ icon: Icon, tone, label, value, hint }: { icon: any; tone: "rose" | "green" | "amber"; label: string; value: number; hint: string }) {
  const cls = tone === "rose"
    ? { bg: "bg-rose-500/10", text: "text-rose-500", pill: "bg-rose-500 text-white" }
    : tone === "green"
    ? { bg: "bg-emerald-500/10", text: "text-emerald-500", pill: "bg-emerald-500 text-white" }
    : { bg: "bg-amber-500/10", text: "text-amber-500", pill: "bg-amber-500 text-white" };
  return (
    <div className="rounded-xl border border-border p-4 flex items-center gap-3">
      <div className={`h-10 w-10 rounded-lg ${cls.bg} ${cls.text} grid place-items-center shrink-0`}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-[11px] text-muted-foreground">{hint}</div>
      </div>
      <span className={`px-3 py-1 rounded-full text-sm font-semibold ${cls.pill}`}>{value}</span>
    </div>
  );
}

function QuestionsListModal({

  onClose, allIds, wrongIds, omittedIds,
}: { onClose: () => void; allIds: number[]; wrongIds: number[]; omittedIds: number[] }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 md:p-8 overflow-y-auto" onClick={onClose}>
      <div className="w-full max-w-2xl rounded-2xl bg-card border border-border shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div className="text-lg font-semibold">Questions</div>
          <button onClick={onClose} className="h-8 w-8 rounded-full hover:bg-muted flex items-center justify-center"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <IdSection title="All Question IDs" ids={allIds} tone="neutral" />
          <IdSection title="Wrong Answer IDs" ids={wrongIds} tone="danger" emptyText="No wrong answers in this quiz." />
          <IdSection title="Omitted IDs" ids={omittedIds} tone="info" emptyText="No omitted questions in this quiz." />
        </div>
      </div>
    </div>
  );
}

function IdSection({ title, ids, tone, emptyText }: { title: string; ids: number[]; tone: "neutral" | "danger" | "info"; emptyText?: string }) {
  const [copied, setCopied] = useState(false);
  const toneCls = tone === "danger"
    ? { border: "border-red-200 dark:border-red-900/40", bg: "bg-red-50/50 dark:bg-red-950/20", title: "text-red-600 dark:text-red-400", text: "text-red-600 dark:text-red-400", btn: "border-red-300 text-red-600 hover:bg-red-100 dark:hover:bg-red-950/40" }
    : tone === "info"
    ? { border: "border-blue-200 dark:border-blue-900/40", bg: "bg-blue-50/50 dark:bg-blue-950/20", title: "text-blue-600 dark:text-blue-400", text: "text-foreground", btn: "border-blue-300 text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-950/40" }
    : { border: "border-border", bg: "bg-muted/30", title: "text-foreground", text: "text-foreground", btn: "border-border hover:bg-muted" };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ids.join(", "));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };
  return (
    <div className={`rounded-xl border ${toneCls.border} ${toneCls.bg} p-4`}>
      <div className="flex items-center justify-between mb-2">
        <div className={`font-semibold ${toneCls.title}`}>{title}</div>
        <span className="text-xs font-medium text-muted-foreground bg-background border border-border rounded-full px-2.5 py-0.5">{ids.length}</span>
      </div>
      {ids.length === 0 ? (
        <div className="text-sm text-muted-foreground bg-background/60 border border-dashed border-border rounded-lg px-3 py-2">
          {emptyText ?? "No items."}
        </div>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className={`text-sm leading-relaxed break-words ${toneCls.text}`}>{ids.join(", ")}</div>
          <button onClick={copy} className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${toneCls.btn}`}>
            {copied ? <><Check className="h-3.5 w-3.5" /> Copied</> : <><Copy className="h-3.5 w-3.5" /> Copy</>}
          </button>
        </div>
      )}
    </div>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
      {children}
    </button>
  );
}

function Donut({ value, peer }: { value: number; peer: number }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  const off = c - (Math.min(100, Math.max(0, value)) / 100) * c;
  const peerOff = c - (Math.min(100, Math.max(0, peer)) / 100) * c;
  return (
    <div className="relative h-32 w-32 shrink-0 self-center">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r={r} stroke="var(--muted)" strokeWidth="8" fill="none" />
        <circle
          cx="50"
          cy="50"
          r={r}
          stroke="var(--border)"
          strokeWidth="8"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={peerOff}
          opacity="0.7"
        />
        <circle
          cx="50"
          cy="50"
          r={r}
          stroke="var(--primary)"
          strokeWidth="8"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={off}
          className="transition-all duration-700 ease-out"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Score</div>
        <div className="text-xl font-bold text-foreground tabular-nums">{value.toFixed(0)}%</div>
      </div>
    </div>
  );
}

function BarLine({ label, value, tone }: { label: string; value: number; tone: "mine" | "peer" }) {
  return (
    <div>
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span className="font-semibold text-foreground tabular-nums">{value.toFixed(1)}%</span>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full rounded-full transition-[width] duration-700 ease-out ${
            tone === "mine" ? "bg-primary" : "bg-muted-foreground/45"
          }`}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
    </div>
  );
}

function MiniStat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-muted/35 px-3 py-2.5 flex items-center gap-2.5">
      <div className="shrink-0">{icon}</div>
      <div className="min-w-0">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
        <div className="text-base font-bold text-foreground tabular-nums">{value}</div>
      </div>
    </div>
  );
}

function InsightCard({
  tone,
  icon,
  label,
  tag,
  value,
  desc,
}: {
  tone: "success" | "danger" | "info";
  icon: React.ReactNode;
  label: string;
  tag: string;
  value: string;
  desc: string;
}) {
  const iconBg =
    tone === "success"
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : tone === "danger"
        ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
        : "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  const tagCls =
    tone === "success"
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : tone === "danger"
        ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
        : "bg-muted text-muted-foreground";
  return (
    <div className="sf-card-interactive flex-1 rounded-2xl border border-border bg-card p-4 shadow-sm flex items-center justify-between gap-3">
      <div className="flex items-start gap-3 min-w-0">
        <div className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${iconBg}`}>{icon}</div>
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">{label}</div>
          <div className="font-semibold text-foreground truncate">{value}</div>
          <div className="text-xs text-muted-foreground mt-0.5">{desc}</div>
        </div>
      </div>
      <span className={`text-[11px] font-semibold rounded-full px-2.5 py-1 shrink-0 tabular-nums ${tagCls}`}>
        {tag}
      </span>
    </div>
  );
}

function SortH({ label, k, sortKey, sortAsc, onSort }: { label: string; k: SortKey; sortKey: SortKey; sortAsc: boolean; onSort: (k: SortKey) => void }) {
  const active = sortKey === k;
  return (
    <button onClick={() => onSort(k)} className={`flex items-center gap-1 text-left uppercase tracking-wider text-[11px] ${active ? "text-foreground" : ""}`}>
      {label}
      <ArrowUpDown className={`h-3 w-3 ${active ? "opacity-100" : "opacity-40"} ${active && !sortAsc ? "rotate-180" : ""}`} />
    </button>
  );
}

function StatusDot({ status }: { status: Status }) {
  if (status === "correct") return <span className="inline-flex h-7 w-7 rounded-full bg-emerald-500/15 text-emerald-500 items-center justify-center">✓</span>;
  if (status === "wrong") return <span className="inline-flex h-7 w-7 rounded-full bg-rose-500/15 text-rose-500 items-center justify-center">✕</span>;
  return <span className="inline-flex h-7 w-7 rounded-full bg-muted text-muted-foreground items-center justify-center">–</span>;
}
