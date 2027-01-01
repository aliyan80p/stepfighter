import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, useEffect } from "react";
import {
  ClipboardCheck, Play, BarChart2, FileText, RotateCcw, Lock,
  CheckCircle2, PauseCircle, Layers, HelpCircle,
} from "lucide-react";
import { listAssessmentBlocks, startAssessmentBlock, resetAssessment } from "@/lib/qbank.functions";
import { QBANKS, useActiveQbankId } from "@/lib/active-qbank";
import { getMyEntitlement, QBANK_ID_TO_SLUG } from "@/lib/entitlements.functions";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useConfirm } from "@/components/confirm-dialog";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/self-assessments/assessments")({
  component: AssessmentsPage,
});

type Assessment = { id: string; label: string; source: string; qbankId: number; total: number };

const NBME_COUNTS: Record<string, number> = {
  NBME25: 200, NBME26: 200, NBME27: 198, NBME28: 200, NBME29: 199,
  NBME30: 200, NBME31: 200, NBME32: 200, NBME33: 199, NBME34: 200,
  NBME9: 200, NBME10: 200, NBME11: 200, NBME12: 200,
  NBME13: 200, NBME14: 200, NBME15: 200, NBME16: 200, NBME17: 200,
};

const ASSESSMENTS: Assessment[] = [
  { id: "step1:SA1", label: "UWorld Self Assessment 1", source: "SA1", qbankId: 2, total: 160 },
  { id: "step1:SA2", label: "UWorld Self Assessment 2", source: "SA2", qbankId: 2, total: 160 },
  { id: "step1:SA3", label: "UWorld Self Assessment 3", source: "SA3", qbankId: 2, total: 160 },
  ...[25, 26, 27, 28, 29, 30, 31, 32, 33, 34].map((n) => ({
    id: `step1:NBME${n}`, label: `NBME ${n}`, source: `NBME${n}`, qbankId: 2, total: NBME_COUNTS[`NBME${n}`],
  })),

  { id: "step2:SA1", label: "UWorld Self Assessment 1", source: "SA1", qbankId: 1, total: 160 },
  { id: "step2:SA2", label: "UWorld Self Assessment 2", source: "SA2", qbankId: 1, total: 160 },
  { id: "step2:SA3", label: "UWorld Self Assessment 3", source: "SA3", qbankId: 1, total: 160 },
  ...[9, 10, 11, 12, 13, 14, 15, 16, 17].map((n) => ({
    id: `step2:NBME${n}`, label: `NBME ${n}`, source: `NBME${n}`, qbankId: 1, total: NBME_COUNTS[`NBME${n}`],
  })),
  { id: "step3:SA1", label: "UWorld Self Assessment 1", source: "SA1", qbankId: 3, total: 160 },
  { id: "step3:SA2", label: "UWorld Self Assessment 2", source: "SA2", qbankId: 3, total: 160 },
];

function AssessmentsPage() {
  const nav = useNavigate();
  const listFn = useServerFn(listAssessmentBlocks);
  const startFn = useServerFn(startAssessmentBlock);
  const resetFn = useServerFn(resetAssessment);
  const qc = useQueryClient();

  const activeQbankId = useActiveQbankId();
  const activeQbank = QBANKS.find((q) => q.id === activeQbankId) ?? QBANKS[0];
  const entFn = useServerFn(getMyEntitlement);
  const entQ = useQuery({ queryKey: ["my-entitlement"], queryFn: () => entFn(), staleTime: 60_000 });
  const entitledSlugs = entQ.data?.effective_access ?? [];
  const availableCourses = useMemo(
    () => QBANKS.filter((q) => q.id === activeQbankId && (!entitledSlugs.length || entitledSlugs.includes(QBANK_ID_TO_SLUG[q.id]))),
    [entitledSlugs, activeQbankId],
  );

  const [courseId, setCourseId] = useState<number>(activeQbankId);
  useEffect(() => {
    if (!availableCourses.find((c) => c.id === courseId) && availableCourses[0]) {
      setCourseId(availableCourses[0].id);
    }
  }, [availableCourses, courseId]);

  const assessmentsForCourse = useMemo(() => ASSESSMENTS.filter((a) => a.qbankId === courseId), [courseId]);
  const [assessmentId, setAssessmentId] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(`sf:lastAssessment:${courseId}`);
      if (saved && assessmentsForCourse.some((a) => a.id === saved)) return saved;
    }
    return assessmentsForCourse[0]?.id ?? "";
  });
  useEffect(() => {
    if (!assessmentsForCourse.find((a) => a.id === assessmentId)) {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(`sf:lastAssessment:${courseId}`) : null;
      if (saved && assessmentsForCourse.some((a) => a.id === saved)) {
        setAssessmentId(saved);
      } else {
        setAssessmentId(assessmentsForCourse[0]?.id ?? "");
      }
    }
  }, [assessmentsForCourse, assessmentId, courseId]);
  useEffect(() => {
    if (typeof window !== "undefined" && assessmentId) {
      window.localStorage.setItem(`sf:lastAssessment:${courseId}`, assessmentId);
    }
  }, [assessmentId, courseId]);

  const [status, setStatus] = useState<"all" | "not_started" | "suspended" | "completed">("all");
  const [scoreDisplayMode, setScoreDisplayMode] = useState<"individual" | "full_after_all">(() => {
    if (typeof window === "undefined") return "individual";
    const saved = window.localStorage.getItem("sf:sa:score-mode:v1");
    return saved === "full_after_all" ? "full_after_all" : "individual";
  });
  const [lockedFullMap, setLockedFullMap] = useState<Record<string, boolean>>({});
  const lockKeyFor = (id: string) => `sf:sa:locked-full:${id}`;
  const isAssessmentLockedFull = (id: string) => {
    if (!id) return false;
    if (lockedFullMap[id]) return true;
    if (typeof window === "undefined") return false;
    try { return window.localStorage.getItem(lockKeyFor(id)) === "1"; } catch { return false; }
  };
  const lockAssessmentFull = (id: string) => {
    if (!id) return;
    setLockedFullMap((m) => ({ ...m, [id]: true }));
    try { window.localStorage.setItem(lockKeyFor(id), "1"); } catch {}
  };
  const unlockAssessmentFull = (id: string) => {
    if (!id) return;
    setLockedFullMap((m) => { const n = { ...m }; delete n[id]; return n; });
    try { window.localStorage.removeItem(lockKeyFor(id)); } catch {}
  };
  const setScoreMode = (m: "individual" | "full_after_all") => {
    setScoreDisplayMode(m);
    try { window.localStorage.setItem("sf:sa:score-mode:v1", m); } catch {}
  };

  const current = assessmentsForCourse.find((a) => a.id === assessmentId) ?? assessmentsForCourse[0];

  const { data: blocks = [], isLoading } = useQuery({
    queryKey: ["assessment-blocks", current?.qbankId, current?.source],
    queryFn: () => listFn({ data: { qbankId: current!.qbankId, source: current!.source } }),
    enabled: !!current,
    refetchOnMount: "always",
  });

  const filteredBlocks = useMemo(() => {
    return blocks.filter((b) => {
      const st = !b.test ? "not_started" : b.test.done ? "completed" : "suspended";
      return status === "all" ? true : st === status;
    });
  }, [blocks, status]);

  const completedBlocks = useMemo(
    () => new Set(blocks.filter((b) => b.test?.done).map((b) => b.blockIndex)),
    [blocks],
  );
  const suspendedCount = useMemo(
    () => blocks.filter((b) => b.test && !b.test.done).length,
    [blocks],
  );
  const maxBlockIndex = useMemo(
    () => blocks.reduce((m, b) => Math.max(m, b.blockIndex), 0),
    [blocks],
  );
  const isBlockLocked = (blockIndex: number) => {
    for (let i = 1; i < blockIndex; i++) {
      if (i > maxBlockIndex) break;
      if (!completedBlocks.has(i)) return true;
    }
    return false;
  };

  const hasStartedAnyBlock = useMemo(() => blocks.some((b) => Boolean(b.test)), [blocks]);
  const allAssessmentBlocksDone = blocks.length > 0 && completedBlocks.size === blocks.length;
  const fullModeLocked =
    Boolean(assessmentId) &&
    !allAssessmentBlocksDone &&
    (isAssessmentLockedFull(assessmentId) || (scoreDisplayMode === "full_after_all" && hasStartedAnyBlock));
  const effectiveScoreMode: "individual" | "full_after_all" = fullModeLocked ? "full_after_all" : scoreDisplayMode;

  useEffect(() => {
    if (allAssessmentBlocksDone && assessmentId && isAssessmentLockedFull(assessmentId)) {
      unlockAssessmentFull(assessmentId);
    }
  }, [allAssessmentBlocksDone, assessmentId]);

  useEffect(() => {
    if (fullModeLocked && scoreDisplayMode !== "full_after_all") {
      setScoreMode("full_after_all");
    }
  }, [fullModeLocked, scoreDisplayMode]);

  const handleStart = async (blockIndex: number) => {
    if (!current) return;
    if (isBlockLocked(blockIndex)) {
      toast.error("Complete the previous block before starting this one.");
      return;
    }
    if (effectiveScoreMode === "full_after_all" && assessmentId) {
      lockAssessmentFull(assessmentId);
    }
    try {
      const r = await startFn({ data: { qbankId: current.qbankId, source: current.source, blockIndex } });
      nav({ to: "/test/$id", params: { id: String(r.id) } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to start block");
    }
  };

  const handleResults = (testId: number) => nav({ to: "/test-results/$id", params: { id: String(testId) } });
  const handleAnalysis = (testId: number) => nav({ to: "/test-results/$id", params: { id: String(testId) }, search: { tab: "analysis" } as any });

  const { confirm, dialog: confirmDialog } = useConfirm();

  const handleReset = async () => {
    if (!current) return;
    const ok = await confirm({
      title: `Reset ${current.label}?`,
      description: "All of your attempts and block results for this assessment will be permanently deleted. This cannot be undone.",
      confirmLabel: "Reset Assessment",
      tone: "danger",
    });
    if (!ok) return;
    try {
      const res = await resetFn({ data: { qbankId: current.qbankId, source: current.source } });
      if (typeof window !== "undefined") {
        const idsToClear = new Set<number>([
          ...blocks.flatMap((b) => b.questionIds ?? []),
          ...((res as any)?.questionIds ?? []),
        ]);
        for (const qid of idsToClear) {
          try { window.localStorage.removeItem(`qbank-hl-${qid}`); } catch {}
        }
        // Truncate any stale Forward history pointing at the just-deleted assessment blocks
        try {
          window.history.pushState(window.history.state, "", window.location.href);
        } catch {}
      }
      if (assessmentId) unlockAssessmentFull(assessmentId);
      toast.success("Assessment reset");
      qc.invalidateQueries({ queryKey: ["assessment-blocks", current.qbankId, current.source] });
      qc.invalidateQueries({ queryKey: ["tests"] });
      qc.invalidateQueries({ queryKey: ["assessment-report"] });
      qc.invalidateQueries({ queryKey: ["assessment-report-blocks"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reset failed");
    }
  };

  return (
    <div className="min-h-screen bg-muted/20">
      <div className="sf-fluid-page space-y-5">
        {/* Clinical Studio Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1 border-b border-border">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Self-Assessments</h1>
              <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                {activeQbank.name}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Simulated NBME &amp; UWorld self-assessment blocks in timed exam mode
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/self-assessments/report"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-card text-xs font-medium text-foreground hover:bg-muted/60 transition-colors"
            >
              <BarChart2 className="h-3.5 w-3.5 text-muted-foreground" />
              Assessment Report
            </Link>
            <Button
              variant="outline"
              size="sm"
              onClick={handleReset}
              disabled={!current}
              className="h-9 text-xs text-rose-600 dark:text-rose-400 border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-700"
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              Reset
            </Button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
          <KpiCard icon={Layers} tone="blue" label="Total Blocks" value={String(blocks.length)} />
          <KpiCard icon={CheckCircle2} tone="green" label="Completed" value={String(completedBlocks.size)} />
          <KpiCard icon={PauseCircle} tone="amber" label="In Progress" value={String(suspendedCount)} />
          <KpiCard icon={HelpCircle} tone="violet" label="Total Questions" value={current ? String(current.total) : "—"} />
        </div>

        {/* Selector + Status Filter Bar */}
        <div className="rounded-xl bg-card border border-border p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <label className="text-xs font-medium text-muted-foreground shrink-0">Assessment</label>
            <select
              value={assessmentId}
              onChange={(e) => setAssessmentId(e.target.value)}
              disabled={!assessmentsForCourse.length}
              className="h-9 min-w-0 flex-1 sm:flex-none sm:min-w-[240px] rounded-lg border border-border bg-background px-3 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            >
              {assessmentsForCourse.length === 0 && <option>No assessments available</option>}
              {assessmentsForCourse.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Score Display Mode Toggle */}
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                disabled={fullModeLocked}
                title={fullModeLocked ? "Locked in Full Report Mode until all blocks are finished" : undefined}
                onClick={() => {
                  if (fullModeLocked) return;
                  setScoreMode("individual");
                }}
                className={cn(
                  "inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap",
                  effectiveScoreMode === "individual"
                    ? "bg-card text-foreground shadow-xs"
                    : fullModeLocked
                      ? "text-muted-foreground/50 cursor-not-allowed"
                      : "text-muted-foreground hover:text-foreground",
                )}
              >
                {fullModeLocked && <Lock className="h-3 w-3" />}
                Block Score Mode
              </button>
              <button
                type="button"
                onClick={() => setScoreMode("full_after_all")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap",
                  effectiveScoreMode === "full_after_all"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Full Report Mode
              </button>
            </div>

            <div className="inline-flex rounded-lg bg-muted/60 p-1 gap-0.5 overflow-x-auto max-w-full">
              {([
                { id: "all", label: "All" },
                { id: "not_started", label: "Not Started" },
                { id: "suspended", label: "Suspended" },
                { id: "completed", label: "Completed" },
              ] as const).map((s) => (
                <button
                  key={s.id}
                  onClick={() => setStatus(s.id)}
                  className={cn(
                    "px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap",
                    status === s.id
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Full Assessment Report Banner (shown when all blocks are solved OR info banner in Full Report Only mode) */}
        {current && blocks.length > 0 && (() => {
          const allDone = completedBlocks.size === blocks.length;
          const totalRight = blocks.reduce((s, b) => s + (b.test?.done ? (b.test.right ?? 0) : 0), 0);
          const totalOvertimeSolved = blocks.reduce((s, b) => s + (b.test?.done ? (b.test.overtimeSolved ?? 0) : 0), 0);
          const totalOvertimeRight = blocks.reduce((s, b) => s + (b.test?.done ? (b.test.overtimeRight ?? 0) : 0), 0);
          const totalAdjustedRight = totalRight + totalOvertimeRight;
          const totalQs = blocks.reduce((s, b) => s + b.questionIds.length, 0);
          const overallPct = totalQs > 0 ? Math.round((totalRight / totalQs) * 1000) / 10 : 0;
          const adjustedPct = totalQs > 0 ? Math.round((totalAdjustedRight / totalQs) * 1000) / 10 : 0;
          const reportKey = `${activeQbank.slug}-${current.source.toLowerCase()}`;

          if (allDone) {
            return (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>
                      All {blocks.length} Blocks Completed — Timed Score: {overallPct}% ({totalRight} / {totalQs})
                    </span>
                    {totalOvertimeSolved > 0 && (
                      <span className="rounded-md bg-primary/15 text-primary px-2 py-0.5 text-xs font-semibold">
                        With Omitted Solved: {adjustedPct}% ({totalAdjustedRight} / {totalQs})
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {blocks.map((b) => {
                      const pct = b.questionIds.length ? Math.round(((b.test?.right ?? 0) / b.questionIds.length) * 100) : 0;
                      return (
                        <span key={b.blockIndex} className="rounded bg-background/80 border border-emerald-500/20 px-2 py-0.5 font-medium tabular-nums">
                          B{b.blockIndex}: {pct}% ({b.test?.right ?? 0}/{b.questionIds.length})
                        </span>
                      );
                    })}
                  </div>
                </div>
                <Link
                  to="/self-assessments/report"
                  search={{ key: reportKey } as any}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors shrink-0"
                >
                  <BarChart2 className="h-3.5 w-3.5" /> View Full Report
                </Link>
              </div>
            );
          }

          if (effectiveScoreMode === "full_after_all") {
            return (
              <div className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  <strong className="text-foreground">Full Report Mode {fullModeLocked ? "locked" : "active"}:</strong> Individual block scores &amp; results stay hidden until all{" "}
                  <strong>{blocks.length}</strong> blocks are completed ({completedBlocks.size} / {blocks.length} done).
                </span>
              </div>
            );
          }

          return (
            <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                <strong className="text-foreground">Block Score Mode active:</strong> Individual block scores &amp; results are shown right after each block, plus your Full Assessment Report once all{" "}
                <strong>{blocks.length}</strong> blocks are completed ({completedBlocks.size} / {blocks.length} done).
              </span>
            </div>
          );
        })()}

        {/* Blocks Table */}
        <div className="rounded-xl bg-card border border-border overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-primary" />
              <span className="font-semibold text-sm">{current?.label ?? "Assessment Blocks"}</span>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              {filteredBlocks.length} {filteredBlocks.length === 1 ? "block" : "blocks"}
            </span>
          </div>

          {isLoading ? (
            <div className="p-8 text-center text-xs text-muted-foreground">Loading blocks…</div>
          ) : !current ? (
            <div className="p-8 text-center text-xs text-muted-foreground">No assessment available for your active course.</div>
          ) : filteredBlocks.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">No blocks match the selected filter.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm">
                <thead>
                  <tr className="bg-muted/40 border-b border-border text-muted-foreground">
                    <Th>Block</Th>
                    <Th>Started</Th>
                    <Th>Mode</Th>
                    <Th>Status</Th>
                    <Th>Score</Th>
                    <Th className="text-right">Actions</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredBlocks.map((b) => {
                    const t = b.test;
                    const locked = !t && isBlockLocked(b.blockIndex);
                    const st = locked ? "Locked" : !t ? "Not Started" : t.done ? "Completed" : "Suspended";
                    const stBadge = locked
                      ? "bg-muted text-muted-foreground"
                      : !t
                        ? "bg-muted text-muted-foreground"
                        : t.done
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/12 text-amber-600 dark:text-amber-400";
                    const dateStr = t
                      ? new Date(t.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
                      : "—";
                    const allBlocksDone = blocks.length > 0 && completedBlocks.size === blocks.length;
                    const canShowScore = Boolean(t?.done) && (effectiveScoreMode === "individual" || allBlocksDone);
                    const blockPct =
                      t?.done && b.questionIds.length > 0
                        ? Math.round(((t.right ?? 0) / b.questionIds.length) * 100)
                        : null;
                    const overtimeSolved = t?.overtimeSolved ?? 0;
                    const overtimeRight = t?.overtimeRight ?? 0;
                    const remainingOmitted = t?.remainingOmitted ?? 0;
                    const adjustedRight = (t?.right ?? 0) + overtimeRight;
                    const adjustedPct =
                      t?.done && b.questionIds.length > 0 && overtimeSolved > 0
                        ? Math.round((adjustedRight / b.questionIds.length) * 100)
                        : null;
                    return (
                      <tr key={b.blockIndex} className="hover:bg-muted/30 transition-colors">
                        <Td>
                          <span className="inline-flex items-center rounded-md bg-primary/10 px-2.5 py-1 text-primary text-xs font-semibold tabular-nums">
                            Block #{b.blockIndex}
                          </span>
                        </Td>
                        <Td className="text-muted-foreground tabular-nums">{dateStr}</Td>
                        <Td>
                          <span className="inline-flex rounded-md bg-violet-500/12 text-violet-600 dark:text-violet-400 px-2 py-0.5 text-[11px] font-semibold">
                            NBME Exam
                          </span>
                        </Td>
                        <Td>
                          <div className="flex flex-wrap items-center gap-1">
                            <span className={cn("inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold", stBadge)}>
                              {st}
                            </span>
                            {t?.done && remainingOmitted > 0 && (
                              <span className="inline-flex rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold">
                                {remainingOmitted} omitted
                              </span>
                            )}
                          </div>
                        </Td>
                        <Td className="tabular-nums">
                          {canShowScore && blockPct !== null ? (
                            <div className="flex flex-col gap-1 items-start">
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-xs font-semibold">
                                {adjustedPct !== null ? "Timed: " : ""}{blockPct}% <span className="text-[11px] opacity-75">({t!.right}/{b.questionIds.length})</span>
                              </span>
                              {adjustedPct !== null && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-primary/12 text-primary px-2 py-0.5 text-[11px] font-semibold">
                                  +Omitted: {adjustedPct}% <span className="opacity-75">({adjustedRight}/{b.questionIds.length})</span>
                                </span>
                              )}
                            </div>
                          ) : t?.done ? (
                            <span className="text-[11px] text-muted-foreground italic">Hidden until all done</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </Td>
                        <Td className="text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {t?.done && remainingOmitted > 0 && (
                              <button
                                onClick={() =>
                                  nav({
                                    to: "/test/$id",
                                    params: { id: String(t.id) },
                                    search: { omittedOnly: "1" } as any,
                                  })
                                }
                                title="Solve omitted questions untimed without seeing any answers"
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-amber-500 text-white hover:bg-amber-600 text-xs font-semibold transition-colors"
                              >
                                <Play className="h-3 w-3" /> Solve {remainingOmitted} Omitted
                              </button>
                            )}
                            <button
                              onClick={() => handleStart(b.blockIndex)}
                              disabled={locked || (Boolean(t?.done) && !canShowScore)}
                              title={
                                locked
                                  ? "Complete the previous block to unlock"
                                  : t?.done && !canShowScore
                                    ? "Complete all blocks to unlock review & scores"
                                    : undefined
                              }
                              className={cn(
                                "inline-flex items-center gap-1 h-7 px-3 rounded-md text-xs font-semibold transition-colors",
                                locked || (Boolean(t?.done) && !canShowScore)
                                  ? "bg-muted text-muted-foreground cursor-not-allowed opacity-60"
                                  : "bg-primary text-primary-foreground hover:bg-primary/90",
                              )}
                            >
                              {locked || (Boolean(t?.done) && !canShowScore) ? <Lock className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                              {locked ? "Locked" : t ? (t.done ? "Review" : "Resume") : "Start"}
                            </button>
                            <button
                              onClick={() => t && handleResults(t.id)}
                              disabled={!canShowScore}
                              title={!canShowScore && t?.done ? "Complete all blocks to unlock results" : undefined}
                              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-border bg-background hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium transition-colors"
                            >
                              <FileText className="h-3 w-3" /> Results
                            </button>
                            <button
                              onClick={() => t && handleAnalysis(t.id)}
                              disabled={!canShowScore}
                              title={!canShowScore && t?.done ? "Complete all blocks to unlock analysis" : undefined}
                              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold transition-colors"
                            >
                              <BarChart2 className="h-3 w-3" /> Analysis
                            </button>
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}

const KPI_TONES = {
  blue:   "bg-blue-500/12 text-blue-600 dark:text-blue-400",
  green:  "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  amber:  "bg-amber-500/12 text-amber-600 dark:text-amber-400",
  violet: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
};

function KpiCard({ icon: Icon, tone, label, value }: { icon: any; tone: keyof typeof KPI_TONES; label: string; value: string }) {
  return (
    <div className="rounded-xl bg-card border border-border p-4 flex items-center gap-3">
      <div className={cn("h-10 w-10 rounded-lg grid place-items-center shrink-0", KPI_TONES[tone])}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-xl font-bold leading-tight tabular-nums mt-0.5">{value}</div>
      </div>
    </div>
  );
}

function Th({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <th className={cn("px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide", className)}>{children}</th>;
}
function Td({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <td className={cn("px-4 py-3 align-middle", className)}>{children}</td>;
}
