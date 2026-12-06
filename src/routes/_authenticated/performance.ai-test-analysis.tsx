import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { listTests, getTest } from "@/lib/qbank.functions";
import { QBANKS, useActiveQbankId } from "@/lib/active-qbank";
import {
  FileText, ChevronRight, ArrowUpDown, Search, CheckCircle2, XCircle,
  Clock, Target, TrendingUp, TrendingDown, AlertTriangle, ArrowRightLeft,
  RefreshCw, Repeat, ExternalLink, BarChart3, Layers, Zap, Eye,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/performance/ai-test-analysis")({
  component: AiTestAnalysisPage,
});

function AiTestAnalysisPage() {
  const listFn = useServerFn(listTests);
  const qbankId = useActiveQbankId();
  const activeQbank = QBANKS.find((q) => q.id === qbankId) ?? QBANKS[0];
  const { data: tests, isLoading } = useQuery({
    queryKey: ["tests", qbankId],
    queryFn: () => listFn({ data: { qbankId } }),
  });
  const [selected, setSelected] = useState<number | null>(null);
  const [search, setSearch] = useState("");

  const completed = useMemo(
    () => ((tests as any)?.tests ?? tests ?? []).filter((t: any) => t.done),
    [tests],
  );

  // Auto-select the most recent completed test when available
  useEffect(() => {
    if (completed.length > 0 && (selected == null || !completed.some((t: any) => t.id === selected))) {
      setSelected(completed[0].id);
    }
  }, [completed, selected]);

  const filteredCompleted = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return completed;
    return completed.filter((t: any) =>
      String(t.id).includes(q) || (t.name ?? "").toLowerCase().includes(q),
    );
  }, [completed, search]);

  return (
    <div className="min-h-screen bg-muted/20">
      <div className="sf-fluid-page space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1 border-b border-border">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Test Analysis</h1>
              <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                {activeQbank.name}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Clear breakdown of your score, weak areas, difficulty, and pacing for any completed test
            </p>
          </div>
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {completed.length} completed {completed.length === 1 ? "test" : "tests"}
          </span>
        </div>

        <div className="grid gap-5 lg:grid-cols-[290px_1fr]">
          {/* Left test selector */}
          <div className="rounded-xl bg-card border border-border overflow-hidden flex flex-col max-h-[78vh]">
            <div className="p-3 border-b border-border bg-muted/30">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter completed tests…"
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
            </div>

            <div className="p-2 overflow-y-auto flex-1">
              {isLoading ? (
                <div className="p-4 text-xs text-muted-foreground">Loading tests…</div>
              ) : !filteredCompleted.length ? (
                <div className="p-6 text-xs text-muted-foreground text-center">No completed tests found.</div>
              ) : (
                <div className="space-y-1">
                  {filteredCompleted.map((t: any) => {
                    const pct = t.total ? Math.round((t.right_count / t.total) * 100) : 0;
                    const active = selected === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelected(t.id)}
                        className={cn(
                          "w-full text-left rounded-lg px-3 py-2.5 border transition-colors",
                          active
                            ? "bg-primary/8 border-primary/50"
                            : "bg-transparent border-transparent hover:bg-muted/60",
                        )}
                      >
                        <div className="text-xs font-semibold truncate">{t.name || `Test #${t.id}`}</div>
                        <div className="text-[11px] text-muted-foreground flex items-center gap-2 mt-1 tabular-nums">
                          <span>{t.right_count}/{t.total}</span>
                          <span className={cn(
                            "px-1.5 py-0.5 rounded font-semibold",
                            pct >= 70
                              ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                              : pct >= 50
                                ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                                : "bg-rose-500/12 text-rose-600 dark:text-rose-400",
                          )}>
                            {pct}%
                          </span>
                          <span className="ml-auto">{new Date(t.created_at).toLocaleDateString()}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right analysis pane */}
          <div className="min-h-[400px]">
            {!selected ? (
              <div className="rounded-xl bg-card border border-border p-10 h-full flex flex-col items-center justify-center text-center text-muted-foreground">
                <FileText className="h-9 w-9 mb-2 opacity-40" />
                <div className="text-sm font-medium">Select a completed test</div>
              </div>
            ) : (
              <TestAnalysisPane testId={selected} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type GroupRow = {
  key: string;
  name: string;
  total: number;
  correct: number;
  incorrect: number;
  omitted: number;
  accuracy: number;
  children: {
    key: string;
    name: string;
    total: number;
    correct: number;
    incorrect: number;
    omitted: number;
    accuracy: number;
  }[];
};

function formatSeconds(sec: number): string {
  if (!sec || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m === 0) return `${s}s`;
  return `${m}m ${s}s`;
}

function accBadgeClass(pct: number): string {
  if (pct >= 70) return "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400";
  if (pct >= 50) return "bg-amber-500/12 text-amber-600 dark:text-amber-400";
  return "bg-rose-500/12 text-rose-600 dark:text-rose-400";
}

function accBarClass(pct: number): string {
  if (pct >= 70) return "bg-emerald-500";
  if (pct >= 50) return "bg-amber-500";
  return "bg-rose-500";
}

function buildGrouped(
  questions: any[],
  attemptsByQ: Record<number, any>,
  subjectMap: Record<number, string>,
  systemMap: Record<number, string>,
  mode: "system" | "subject",
): GroupRow[] {
  const primaryField = mode === "subject" ? "subject_id" : "system_id";
  const primaryMap = mode === "subject" ? subjectMap : systemMap;
  const childField = mode === "subject" ? "system_id" : "subject_id";
  const childMap = mode === "subject" ? systemMap : subjectMap;

  const buckets = new Map<string, { name: string; qs: any[]; children: Map<string, { name: string; qs: any[] }> }>();

  for (const q of questions) {
    const pId = q[primaryField];
    const cId = q[childField];
    const hasPrimary = pId != null && Boolean(primaryMap[pId]);
    const hasChild = cId != null && Boolean(childMap[cId]);

    // If primary label is missing (e.g. AMBOSS question with no subject), fall back to whichever is available
    const pKey = hasPrimary ? `p:${pId}` : hasChild ? `fb:${cId}` : "__unassigned__";
    const pName = hasPrimary ? primaryMap[pId] : hasChild ? childMap[cId] : "Other";

    let b = buckets.get(pKey);
    if (!b) {
      b = { name: pName, qs: [], children: new Map() };
      buckets.set(pKey, b);
    }
    b.qs.push(q);

    // Only add a child row when BOTH primary and child are genuinely present (never show "Unassigned" child rows)
    if (hasPrimary && hasChild) {
      const cKey = String(cId);
      let cb = b.children.get(cKey);
      if (!cb) {
        cb = { name: childMap[cId], qs: [] };
        b.children.set(cKey, cb);
      }
      cb.qs.push(q);
    }
  }

  const calc = (qs: any[]) => {
    let correct = 0, incorrect = 0, omitted = 0;
    for (const q of qs) {
      const a = attemptsByQ[q.id];
      if (!a || a.selected_answer == null) omitted++;
      else if (a.is_correct) correct++;
      else incorrect++;
    }
    const total = qs.length;
    const accuracy = total ? Math.round((correct / total) * 100) : 0;
    return { total, correct, incorrect, omitted, accuracy };
  };

  return Array.from(buckets.entries()).map(([key, b]) => ({
    key,
    name: b.name,
    ...calc(b.qs),
    children: Array.from(b.children.entries())
      .map(([ckey, cb]) => ({ key: ckey, name: cb.name, ...calc(cb.qs) }))
      .sort((x, y) => x.accuracy - y.accuracy || x.name.localeCompare(y.name)),
  }));
}

function cleanTopicOf(q: any): string | null {
  const raw = String(q?.title ?? "").trim();
  if (!raw || /^Question\s*-\s*\d+$/i.test(raw)) return null;
  return raw;
}

function buildTopicGrouped(
  questions: any[],
  attemptsByQ: Record<number, any>,
  subjectMap: Record<number, string>,
  systemMap: Record<number, string>,
): GroupRow[] {
  const buckets = new Map<string, { name: string; qs: any[]; children: Map<string, { name: string; qs: any[] }> }>();

  for (const q of questions) {
    const topic = cleanTopicOf(q);
    const sysName = q.system_id != null ? systemMap[q.system_id] : undefined;
    const subName = q.subject_id != null ? subjectMap[q.subject_id] : undefined;
    const pName = topic ?? sysName ?? subName ?? "Other";
    const pKey = topic ? `t:${topic.toLowerCase()}` : sysName ? `fb:${q.system_id}` : "__unassigned__";

    let b = buckets.get(pKey);
    if (!b) {
      b = { name: pName, qs: [], children: new Map() };
      buckets.set(pKey, b);
    }
    b.qs.push(q);

    const detail = [sysName, subName].filter(Boolean).join(" · ");
    if (topic && detail) {
      const cKey = detail.toLowerCase();
      let cb = b.children.get(cKey);
      if (!cb) {
        cb = { name: detail, qs: [] };
        b.children.set(cKey, cb);
      }
      cb.qs.push(q);
    }
  }

  const calc = (qs: any[]) => {
    let correct = 0, incorrect = 0, omitted = 0;
    for (const q of qs) {
      const a = attemptsByQ[q.id];
      if (!a || a.selected_answer == null) omitted++;
      else if (a.is_correct) correct++;
      else incorrect++;
    }
    const total = qs.length;
    const accuracy = total ? Math.round((correct / total) * 100) : 0;
    return { total, correct, incorrect, omitted, accuracy };
  };

  return Array.from(buckets.entries()).map(([key, b]) => ({
    key,
    name: b.name,
    ...calc(b.qs),
    children: Array.from(b.children.entries())
      .map(([ckey, cb]) => ({ key: ckey, name: cb.name, ...calc(cb.qs) }))
      .sort((x, y) => x.accuracy - y.accuracy || x.name.localeCompare(y.name)),
  }));
}

export function TestAnalysisPane({ testId, embedded = false }: { testId: number; embedded?: boolean }) {
  const [breakdownView, setBreakdownView] = useState<"subject" | "system" | "topic">("subject");
  const [sortBy, setSortBy] = useState<"weakest" | "strongest" | "most" | "name">("weakest");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const getFn = useServerFn(getTest);
  const { data, isLoading } = useQuery({
    queryKey: ["test-analysis", testId],
    queryFn: () => getFn({ data: { id: testId } }),
  });

  // Reset expanded rows when switching test or breakdown mode
  useEffect(() => {
    setExpanded(new Set());
  }, [testId, breakdownView]);

  const computed = useMemo(() => {
    if (!data) return null;
    const questions = (data.questions ?? []) as any[];
    const attemptsByQ = (data.attemptsByQ ?? {}) as Record<number, any>;
    const subjectMap = (data.subjectMap ?? {}) as Record<number, string>;
    const systemMap = (data.systemMap ?? {}) as Record<number, string>;
    const ac = (data.answerChanges ?? {}) as any;

    let correct = 0, incorrect = 0, omitted = 0;
    let totalTime = 0, timedCount = 0;
    let correctTime = 0, correctTimed = 0;
    let wrongTime = 0, wrongTimed = 0;
    let peerSum = 0, peerCount = 0;
    let hasTopics = false;

    type MissedDetail = {
      qIndex: number;
      qId: number;
      displayId: number;
      label: string;
      subLabel: string;
      peerPct: number | null;
      timeSec: number;
      status: "wrong" | "omitted";
    };
    const highYieldMissed: MissedDetail[] = [];
    const slowestMissed: MissedDetail[] = [];

    const diffBuckets = {
      easy: { label: "Easy", range: "≥ 75% peers right", total: 0, correct: 0, incorrect: 0, omitted: 0 },
      medium: { label: "Medium", range: "50–74% peers right", total: 0, correct: 0, incorrect: 0, omitted: 0 },
      hard: { label: "Hard", range: "< 50% peers right", total: 0, correct: 0, incorrect: 0, omitted: 0 },
    };

    for (let idx = 0; idx < questions.length; idx++) {
      const q = questions[idx];
      const a = attemptsByQ[q.id];
      const isOmitted = !a || a.selected_answer == null;
      const isCorrect = !isOmitted && Boolean(a.is_correct);
      if (isOmitted) omitted++;
      else if (isCorrect) correct++;
      else incorrect++;

      const topic = cleanTopicOf(q);
      if (topic) hasTopics = true;
      const qDash = String(q.title ?? "").trim().match(/^Question\s*-\s*(\d+)$/i);
      const displayId = qDash ? Number(qDash[1]) : q.id;
      const sysName = q.system_id != null ? systemMap[q.system_id] : undefined;
      const subName = q.subject_id != null ? subjectMap[q.subject_id] : undefined;

      const t = Number(a?.time_seconds ?? 0);
      if (t > 0) {
        totalTime += t;
        timedCount++;
        if (isCorrect) { correctTime += t; correctTimed++; }
        else if (!isOmitted) { wrongTime += t; wrongTimed++; }
      }

      const ppl = Number(q.ppl_taken ?? 0);
      const corr = Number(q.corr_taken ?? 0);
      const isPlaceholder = ppl === 100 && corr <= 1;
      let peerPct: number | null = null;
      if (!isPlaceholder && ppl > 0) {
        const pct = (corr / ppl) * 100;
        peerPct = Math.round(pct);
        peerSum += pct;
        peerCount++;
        const bucket = pct >= 75 ? diffBuckets.easy : pct >= 50 ? diffBuckets.medium : diffBuckets.hard;
        bucket.total++;
        if (isOmitted) bucket.omitted++;
        else if (isCorrect) bucket.correct++;
        else bucket.incorrect++;
      }

      if (!isCorrect) {
        const detail: MissedDetail = {
          qIndex: idx,
          qId: q.id,
          displayId,
          label: topic ?? sysName ?? subName ?? `Question #${idx + 1}`,
          subLabel: topic ? [sysName, subName].filter(Boolean).join(" · ") : (subName ?? ""),
          peerPct,
          timeSec: t,
          status: isOmitted ? "omitted" : "wrong",
        };
        if (peerPct != null && peerPct >= 65) {
          highYieldMissed.push(detail);
        }
        if (t > 0) {
          slowestMissed.push(detail);
        }
      }
    }

    highYieldMissed.sort((a, b) => (b.peerPct ?? 0) - (a.peerPct ?? 0));
    slowestMissed.sort((a, b) => b.timeSec - a.timeSec);

    const total = questions.length;
    const scorePct = total ? Math.round((correct / total) * 1000) / 10 : 0;
    const peerAvg = peerCount > 0 ? Math.round((peerSum / peerCount) * 10) / 10 : null;
    const avgTime = timedCount > 0 ? Math.round(totalTime / timedCount) : 0;
    const avgCorrectTime = correctTimed > 0 ? Math.round(correctTime / correctTimed) : 0;
    const avgWrongTime = wrongTimed > 0 ? Math.round(wrongTime / wrongTimed) : 0;

    const bySystem = buildGrouped(questions, attemptsByQ, subjectMap, systemMap, "system");
    const bySubject = buildGrouped(questions, attemptsByQ, subjectMap, systemMap, "subject");
    const byTopic = hasTopics ? buildTopicGrouped(questions, attemptsByQ, subjectMap, systemMap) : [];

    const weakSystems = [...bySystem]
      .filter((r) => r.key !== "__unassigned__" && r.accuracy < 65 && (r.incorrect + r.omitted) > 0)
      .sort((a, b) => a.accuracy - b.accuracy || (b.incorrect + b.omitted) - (a.incorrect + a.omitted))
      .slice(0, 4);

    const strongSystems = [...bySystem]
      .filter((r) => r.key !== "__unassigned__" && r.accuracy >= 70 && r.correct > 0)
      .sort((a, b) => b.accuracy - a.accuracy || b.total - a.total)
      .slice(0, 4);

    const ci = Number(ac.correctToIncorrect ?? 0);
    const ic = Number(ac.incorrectToCorrect ?? 0);
    const ii = Number(ac.incorrectToIncorrect ?? 0);
    const totalRetakeChanges = ci + ic + ii;

    return {
      total, correct, incorrect, omitted, scorePct, peerAvg,
      totalTime, avgTime, avgCorrectTime, avgWrongTime, timedCount,
      diffBuckets: [diffBuckets.easy, diffBuckets.medium, diffBuckets.hard],
      hasPeerData: peerCount > 0,
      hasTopics,
      highYieldMissed: highYieldMissed.slice(0, 6),
      highYieldMissedTotal: highYieldMissed.length,
      slowestMissed: slowestMissed.slice(0, 4),
      bySystem, bySubject, byTopic, weakSystems, strongSystems,
      retake: { ci, ic, ii, total: totalRetakeChanges },
    };
  }, [data]);

  // If switching to a test without topics while on "topic", fall back to "subject"
  useEffect(() => {
    if (computed && !computed.hasTopics && breakdownView === "topic") {
      setBreakdownView("subject");
    }
  }, [computed, breakdownView]);

  if (isLoading || !data || !computed) {
    return (
      <div className="rounded-xl bg-card border border-border p-10 text-center text-xs text-muted-foreground">
        Loading analysis…
      </div>
    );
  }

  const test = data.test as any;
  const activeRows =
    breakdownView === "topic" && computed.hasTopics
      ? computed.byTopic
      : breakdownView === "subject"
        ? computed.bySubject
        : computed.bySystem;
  const sortedRows = [...activeRows].sort((a, b) => {
    if (a.key === "__unassigned__" && b.key !== "__unassigned__") return 1;
    if (b.key === "__unassigned__" && a.key !== "__unassigned__") return -1;
    if (sortBy === "weakest") return a.accuracy - b.accuracy || (b.incorrect + b.omitted) - (a.incorrect + a.omitted);
    if (sortBy === "strongest") return b.accuracy - a.accuracy || b.correct - a.correct;
    if (sortBy === "most") return b.total - a.total || a.accuracy - b.accuracy;
    return a.name.localeCompare(b.name);
  });

  const peerDiff = computed.peerAvg != null ? Math.round((computed.scorePct - computed.peerAvg) * 10) / 10 : null;
  const topFocus = computed.weakSystems[0];

  return (
    <div className="space-y-4">
      {/* Standalone header (hidden when already embedded inside /test-results/$id) */}
      {!embedded && (
        <div className="rounded-xl bg-card border border-border px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm sm:text-base font-semibold truncate">
                {test.name || `Test #${test.id}`}
              </h2>
              <span className="font-mono text-[11px] bg-muted px-2 py-0.5 rounded text-muted-foreground">
                #{test.id}
              </span>
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {new Date(test.created_at).toLocaleString()} · {computed.total} questions
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/test-results/$id"
              params={{ id: String(test.id) }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Full Results
            </Link>
            <Link
              to="/test/$id"
              params={{ id: String(test.id) }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground hover:opacity-90 text-xs font-semibold transition-opacity"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Review Test
            </Link>
          </div>
        </div>
      )}

      {/* 1. Compact At-a-Glance Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          icon={<Target className="h-4 w-4 text-primary" />}
          label="Your Score"
          value={`${computed.scorePct}%`}
          sub={`${computed.correct} right · ${computed.incorrect} wrong${computed.omitted ? ` · ${computed.omitted} omitted` : ""}`}
        />
        <KpiCard
          icon={<BarChart3 className="h-4 w-4 text-blue-500" />}
          label="vs Peer Average"
          value={computed.peerAvg != null ? `${computed.peerAvg}%` : "—"}
          sub={
            peerDiff == null
              ? "No peer data for this source"
              : peerDiff >= 0
                ? `+${peerDiff}% above peers`
                : `${Math.abs(peerDiff)}% below peers`
          }
          subTone={peerDiff == null ? "muted" : peerDiff >= 0 ? "good" : "warn"}
        />
        <KpiCard
          icon={<Clock className="h-4 w-4 text-amber-500" />}
          label="Avg Time / Question"
          value={computed.avgTime > 0 ? formatSeconds(computed.avgTime) : "—"}
          sub={computed.totalTime > 0 ? `Total: ${formatSeconds(computed.totalTime)}` : "No timing recorded"}
        />
        <KpiCard
          icon={topFocus ? <AlertTriangle className="h-4 w-4 text-rose-500" /> : <TrendingUp className="h-4 w-4 text-emerald-500" />}
          label={topFocus ? "Top Focus Area" : "Overall Standing"}
          value={topFocus ? `${topFocus.accuracy}%` : "Solid"}
          sub={topFocus ? `${topFocus.name} (${topFocus.correct}/${topFocus.total})` : "No weak systems below 65%"}
          subTone={topFocus ? "bad" : "good"}
        />
      </div>

      {/* 2. Clear Takeaway: Weakest vs Strongest Systems */}
      {(computed.weakSystems.length > 0 || computed.strongSystems.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl bg-card border border-border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-7 w-7 rounded-lg bg-rose-500/12 text-rose-600 dark:text-rose-400 grid place-items-center">
                  <TrendingDown className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold">Needs Review First</div>
                  <div className="text-[11px] text-muted-foreground">Systems under 65% in this block</div>
                </div>
              </div>
            </div>
            {computed.weakSystems.length === 0 ? (
              <div className="text-xs text-muted-foreground py-2">
                Great job — no systems scored under 65% in this test.
              </div>
            ) : (
              <div className="space-y-2">
                {computed.weakSystems.map((s) => (
                  <div key={s.key} className="flex items-center gap-3 text-xs">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium leading-snug">{s.name}</div>
                      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden mt-1">
                        <div className="h-full rounded-full bg-rose-500" style={{ width: `${Math.max(4, s.accuracy)}%` }} />
                      </div>
                    </div>
                    <span className="text-muted-foreground tabular-nums shrink-0">{s.correct}/{s.total}</span>
                    <span className={cn("px-2 py-0.5 rounded font-semibold tabular-nums shrink-0", accBadgeClass(s.accuracy))}>
                      {s.accuracy}%
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-card border border-border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-7 w-7 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 grid place-items-center">
                  <TrendingUp className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold">Strongest Areas</div>
                  <div className="text-[11px] text-muted-foreground">Systems at 70% or higher</div>
                </div>
              </div>
            </div>
            {computed.strongSystems.length === 0 ? (
              <div className="text-xs text-muted-foreground py-2">
                No systems reached 70% yet in this block.
              </div>
            ) : (
              <div className="space-y-2">
                {computed.strongSystems.map((s) => (
                  <div key={s.key} className="flex items-center gap-3 text-xs">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium leading-snug">{s.name}</div>
                      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden mt-1">
                        <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(4, s.accuracy)}%` }} />
                      </div>
                    </div>
                    <span className="text-muted-foreground tabular-nums shrink-0">{s.correct}/{s.total}</span>
                    <span className={cn("px-2 py-0.5 rounded font-semibold tabular-nums shrink-0", accBadgeClass(s.accuracy))}>
                      {s.accuracy}%
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. High-Yield Missed & Time Pacing Insights */}
      {(computed.hasPeerData || computed.timedCount > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {computed.hasPeerData && (
            <div className="rounded-xl bg-card border border-border p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="h-7 w-7 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 grid place-items-center shrink-0">
                    <Zap className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold">High-Yield Missed Questions</div>
                    <div className="text-[11px] text-muted-foreground">
                      Missed questions that ≥ 65% of peers answered correctly
                    </div>
                  </div>
                </div>
                {computed.highYieldMissedTotal > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                    {computed.highYieldMissedTotal}
                  </span>
                )}
              </div>

              {computed.highYieldMissed.length === 0 ? (
                <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium py-2">
                  Clean block — you didn&apos;t miss any easy/high-yield questions (≥ 65% peer accuracy).
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {computed.highYieldMissed.map((m) => (
                    <div key={m.qId} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded text-muted-foreground">
                            Q#{m.qIndex + 1}
                          </span>
                          <span className="font-medium leading-snug">{m.label}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                          <span className="text-amber-600 dark:text-amber-400 font-medium tabular-nums">
                            {m.peerPct}% peers right
                          </span>
                          {m.subLabel && <span>· {m.subLabel}</span>}
                          {m.timeSec > 0 && <span className="tabular-nums">· {formatSeconds(m.timeSec)}</span>}
                        </div>
                      </div>
                      <Link
                        to="/test/$id"
                        params={{ id: String(test.id) }}
                        search={{ q: m.qIndex } as any}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background hover:bg-primary hover:text-primary-foreground hover:border-primary px-2 py-1 text-[11px] font-medium transition-colors shrink-0"
                      >
                        <Eye className="h-3 w-3" /> Review
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {computed.timedCount > 0 && (
            <div className="rounded-xl bg-card border border-border p-4 space-y-3">
              <div className="flex items-center gap-2">
                <div className="h-7 w-7 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 grid place-items-center shrink-0">
                  <Clock className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold">Time Pacing Insights</div>
                  <div className="text-[11px] text-muted-foreground">
                    Compare how long you spent on right vs wrong answers
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-border bg-muted/20 p-2.5">
                  <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Avg on Correct</div>
                  <div className="text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                    {formatSeconds(computed.avgCorrectTime)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/20 p-2.5">
                  <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Avg on Incorrect</div>
                  <div className="text-lg font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
                    {formatSeconds(computed.avgWrongTime)}
                  </div>
                </div>
              </div>

              {computed.slowestMissed.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                    Slowest Missed Questions
                  </div>
                  <div className="divide-y divide-border/60">
                    {computed.slowestMissed.map((m) => (
                      <div key={m.qId} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 flex-1 flex items-center gap-1.5">
                          <span className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded text-muted-foreground shrink-0">
                            Q#{m.qIndex + 1}
                          </span>
                          <span className="font-medium leading-snug">{m.label}</span>
                        </div>
                        <span className="text-[11px] font-semibold text-rose-500 tabular-nums shrink-0">
                          {formatSeconds(m.timeSec)}
                        </span>
                        <Link
                          to="/test/$id"
                          params={{ id: String(test.id) }}
                          search={{ q: m.qIndex } as any}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background hover:bg-primary hover:text-primary-foreground hover:border-primary px-2 py-0.5 text-[11px] font-medium transition-colors shrink-0"
                        >
                          <Eye className="h-3 w-3" />
                        </Link>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Question Difficulty Breakdown (only shown when peer data exists) */}
      {computed.hasPeerData && (
        <div className="rounded-xl bg-card border border-border p-4 space-y-3">
          <div>
            <div className="text-sm font-semibold">Performance by Question Difficulty</div>
            <div className="text-[11px] text-muted-foreground">
              Based on how often other students answer each question correctly — helps spot missed easy/high-yield questions
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {computed.diffBuckets.map((b) => {
              const pct = b.total ? Math.round((b.correct / b.total) * 100) : 0;
              return (
                <div key={b.label} className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold">{b.label}</div>
                      <div className="text-[10px] text-muted-foreground">{b.range}</div>
                    </div>
                    <span className={cn(
                      "px-2 py-0.5 rounded text-xs font-bold tabular-nums",
                      b.total ? accBadgeClass(pct) : "bg-muted text-muted-foreground",
                    )}>
                      {b.total ? `${pct}%` : "—"}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className={cn("h-full rounded-full transition-all", b.total ? accBarClass(pct) : "bg-transparent")}
                      style={{ width: `${b.total ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                    <span>{b.correct}/{b.total} correct</span>
                    {b.incorrect > 0 && <span className="text-rose-500 font-medium">{b.incorrect} missed</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. Unified Performance Breakdown (System / Subject switch + expandable cross-view) */}
      <div className="rounded-xl bg-card border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border bg-muted/30 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-primary shrink-0" />
            <div>
              <div className="text-sm font-semibold">
                Breakdown by {breakdownView === "topic" ? "Topic" : breakdownView === "subject" ? "Subject" : "System"}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {breakdownView === "topic"
                  ? "Click any topic to see its system & subject"
                  : `Click any row to see its ${breakdownView === "system" ? "subjects" : "systems"} inside`}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Subject / System / Topic toggle */}
            <div className="inline-flex bg-background border border-border rounded-lg p-0.5">
              {(
                [
                  { id: "subject", label: "By Subject" },
                  { id: "system", label: "By System" },
                  ...(computed.hasTopics ? [{ id: "topic", label: "By Topic" }] : []),
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setBreakdownView(mode.id as any)}
                  className={cn(
                    "px-3 py-1 text-xs font-semibold rounded-md transition-colors",
                    breakdownView === mode.id
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            {/* Sort control */}
            <div className="inline-flex items-center gap-1 text-xs">
              <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="h-7 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              >
                <option value="weakest">Weakest first</option>
                <option value="strongest">Strongest first</option>
                <option value="most">Most questions</option>
                <option value="name">A → Z</option>
              </select>
            </div>
          </div>
        </div>

        <div className="divide-y divide-border">
          {sortedRows.length === 0 ? (
            <div className="text-center text-muted-foreground py-8 text-xs">No questions in this test.</div>
          ) : (
            sortedRows.map((r) => {
              const isOpen = expanded.has(r.key);
              const hasChildren = r.children.length > 0;
              return (
                <div key={r.key}>
                  <button
                    type="button"
                    onClick={() => {
                      if (!hasChildren) return;
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(r.key)) next.delete(r.key);
                        else next.add(r.key);
                        return next;
                      });
                    }}
                    className="w-full px-4 py-3 hover:bg-muted/30 transition-colors text-left flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
                  >
                    <div className="flex items-center gap-2 min-w-0 sm:w-[320px] shrink-0">
                      <ChevronRight
                        className={cn(
                          "h-3.5 w-3.5 text-muted-foreground transition-transform shrink-0",
                          isOpen && "rotate-90",
                          !hasChildren && "opacity-0",
                        )}
                      />
                      <span className={cn(
                        "text-xs sm:text-sm font-medium leading-snug",
                        r.key === "__unassigned__" && "italic text-muted-foreground",
                      )}>
                        {r.name}
                      </span>
                    </div>

                    {/* Visual accuracy bar */}
                    <div className="flex-1 flex items-center gap-3 pl-5 sm:pl-0">
                      <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                        <div
                          className={cn("h-full rounded-full transition-all", accBarClass(r.accuracy))}
                          style={{ width: `${Math.max(r.accuracy > 0 ? 4 : 0, r.accuracy)}%` }}
                        />
                      </div>

                      <div className="flex items-center gap-2 text-xs tabular-nums shrink-0">
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold" title="Correct">
                          {r.correct}✓
                        </span>
                        <span className="text-rose-600 dark:text-rose-400 font-semibold" title="Incorrect">
                          {r.incorrect}✕
                        </span>
                        {r.omitted > 0 && (
                          <span className="text-muted-foreground" title="Omitted">
                            {r.omitted}–
                          </span>
                        )}
                        <span className="text-muted-foreground text-[11px] w-10 text-right">
                          ({r.total}Q)
                        </span>
                        <span className={cn(
                          "inline-flex justify-center w-12 rounded-md px-2 py-0.5 text-[11px] font-bold",
                          accBadgeClass(r.accuracy),
                        )}>
                          {r.accuracy}%
                        </span>
                      </div>
                    </div>
                  </button>

                  {isOpen && hasChildren && (
                    <div className="bg-muted/20 border-t border-border/60 divide-y divide-border/50">
                      {r.children.map((c) => (
                        <div
                          key={c.key}
                          className="px-4 py-2 pl-10 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-4 text-xs"
                        >
                          <div className={cn(
                            "sm:w-[296px] shrink-0 leading-snug text-muted-foreground",
                            c.key === "__unassigned__" && "italic",
                          )}>
                            {c.name}
                          </div>
                          <div className="flex-1 flex items-center gap-3">
                            <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                              <div
                                className={cn("h-full rounded-full opacity-80", accBarClass(c.accuracy))}
                                style={{ width: `${Math.max(c.accuracy > 0 ? 4 : 0, c.accuracy)}%` }}
                              />
                            </div>
                            <div className="flex items-center gap-2 tabular-nums shrink-0 text-muted-foreground">
                              <span className="text-emerald-600 dark:text-emerald-400">{c.correct}✓</span>
                              <span className="text-rose-600 dark:text-rose-400">{c.incorrect}✕</span>
                              {c.omitted > 0 && <span>{c.omitted}–</span>}
                              <span className="text-[11px] w-10 text-right">({c.total}Q)</span>
                              <span className="w-12 text-right font-semibold text-foreground">{c.accuracy}%</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 5. Retake Answer Changes (only shown when the user has prior attempts on these questions) */}
      {computed.retake.total > 0 && (
        <div className="rounded-xl bg-card border border-border p-4 space-y-3">
          <div>
            <div className="text-sm font-semibold">Retake Answer Changes</div>
            <div className="text-[11px] text-muted-foreground">
              How your answers on repeated questions changed compared to your previous attempt
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <RetakeStat
              icon={<ArrowRightLeft className="h-4 w-4" />}
              tone="rose"
              label="Correct → Incorrect"
              value={computed.retake.ci}
              hint="Second-guessed a previously right answer"
            />
            <RetakeStat
              icon={<RefreshCw className="h-4 w-4" />}
              tone="emerald"
              label="Incorrect → Correct"
              value={computed.retake.ic}
              hint="Improved from a past mistake"
            />
            <RetakeStat
              icon={<Repeat className="h-4 w-4" />}
              tone="amber"
              label="Incorrect → Incorrect"
              value={computed.retake.ii}
              hint="Missed again — high priority to review"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  sub,
  subTone = "muted",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  subTone?: "muted" | "good" | "warn" | "bad";
}) {
  return (
    <div className="rounded-xl bg-card border border-border p-3.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
        {icon}
      </div>
      <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums">{value}</div>
      <div className={cn(
        "text-[11px] leading-snug",
        subTone === "good" && "text-emerald-600 dark:text-emerald-400 font-medium",
        subTone === "warn" && "text-amber-600 dark:text-amber-400 font-medium",
        subTone === "bad" && "text-rose-600 dark:text-rose-400 font-medium",
        subTone === "muted" && "text-muted-foreground",
      )}>
        {sub}
      </div>
    </div>
  );
}

function RetakeStat({
  icon,
  tone,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  tone: "emerald" | "rose" | "amber";
  label: string;
  value: number;
  hint: string;
}) {
  const toneClass =
    tone === "emerald"
      ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
      : tone === "rose"
        ? "bg-rose-500/12 text-rose-600 dark:text-rose-400"
        : "bg-amber-500/12 text-amber-600 dark:text-amber-400";
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3 flex items-start gap-3">
      <div className={cn("h-8 w-8 rounded-lg grid place-items-center shrink-0", toneClass)}>{icon}</div>
      <div className="min-w-0">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div className="text-lg font-bold tabular-nums leading-tight mt-0.5">{value}</div>
        <div className="text-[11px] text-muted-foreground mt-0.5">{hint}</div>
      </div>
    </div>
  );
}

// keep unused XCircle icon referenced cleanly if needed
void XCircle;
