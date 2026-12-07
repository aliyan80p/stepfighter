import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { getDashboardStats } from "@/lib/qbank.functions";
import {
  getPerformanceGraphs,
  getFullProgressForClaude,
  getWeaknessDrills,
  createWeaknessDrillTest,
  type WeaknessDrillType,
} from "@/lib/performance.functions";
import { QBANKS, useActiveQbankId } from "@/lib/active-qbank";
import {
  CheckCircle2, XCircle, MinusCircle, HelpCircle, User, ArrowRightLeft,
  RefreshCw, Repeat, FilePlus2, FileCheck2, PauseCircle, ClipboardList,
  BarChart3, PlusCircle, Clock, AlertTriangle, Sparkles, Zap, Target, Play, Tag,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { buildFullProgressMarkdown, buildWeaknessProfileMarkdown, copyText, openClaudeTarget } from "@/lib/ai-study-export";

export const Route = createFileRoute("/_authenticated/performance/overall")({
  component: OverallPerformance,
});

// ---- QBank option catalogue (mirrors new-test.tsx) ----
type Opt = { key: string; label: string; qbankId: number; sources?: string[] };

const STEP1_NBMES = [25, 26, 27, 28, 29, 30, 31, 32, 33, 34];
const STEP2_NBMES = [9, 10, 11, 12, 13, 14, 15, 16, 17];
const AMB_HY_SOURCES = ["AMB_HY_200", "AMB_HY_ETHICS", "AMB_HY_RISK", "AMB_HY_TABLES", "AMB_HY_SCREEN", "AMB_HY_NUTRITION", "AMB_HY_SAFETY"];
const STEP2_CMS: Array<{ specialty: string; tag: string; forms: number[] }> = [
  { specialty: "Emergency Medicine", tag: "EM",   forms: [1, 2, 3, 4] },
  { specialty: "Family Medicine",    tag: "FM",   forms: [2, 3, 4, 5, 6, 7] },
  { specialty: "Internal Medicine",  tag: "IM",   forms: [5, 6, 7, 8, 9, 10] },
  { specialty: "Neurology",          tag: "NEU",  forms: [5, 6, 7, 8, 9, 10, 11] },
  { specialty: "Ob/Gyn",             tag: "OBG",  forms: [5, 6, 7, 8, 9, 10, 11, 12] },
  { specialty: "Pediatrics",         tag: "PEDS", forms: [5, 6, 7, 8, 9] },
  { specialty: "Psychiatry",         tag: "PSY",  forms: [5, 6, 7, 8] },
  { specialty: "Surgery",            tag: "SUR",  forms: [5, 6, 7, 8, 9] },
];

const qbId = (slug: string) => QBANKS.find((q) => q.slug === slug)?.id ?? 1;

function buildOptions(): Opt[] {
  const out: Opt[] = [];

  const s1 = qbId("step1");
  out.push({ key: "step1-uw", label: "UWorld Step 1", qbankId: s1, sources: ["main"] });
  out.push({ key: "step1-amb-main", label: "AMBOSS Step 1", qbankId: s1, sources: ["AMB_main"] });
  out.push({ key: "step1-amb-hy", label: "AMBOSS Step 1 High-Yield", qbankId: s1, sources: AMB_HY_SOURCES });
  for (const n of [1, 2, 3]) out.push({ key: `step1-sa${n}`, label: `Step 1 Self Assessment ${n}`, qbankId: s1, sources: [`SA${n}`] });
  for (const n of STEP1_NBMES) out.push({ key: `step1-nbme${n}`, label: `Step 1 NBME ${n}`, qbankId: s1, sources: [`NBME${n}`] });

  const s2 = qbId("step2");
  out.push({ key: "step2-uw", label: "UWorld Step 2 CK", qbankId: s2, sources: ["main"] });
  out.push({ key: "step2-amb-main", label: "AMBOSS Step 2 CK", qbankId: s2, sources: ["AMB_main"] });
  out.push({ key: "step2-amb-hy", label: "AMBOSS High-Yield", qbankId: s2, sources: AMB_HY_SOURCES });
  for (const n of [1, 2, 3]) out.push({ key: `step2-sa${n}`, label: `Step 2 CK Self Assessment ${n}`, qbankId: s2, sources: [`SA${n}`] });
  for (const n of STEP2_NBMES) out.push({ key: `step2-nbme${n}`, label: `Step 2 CK NBME ${n}`, qbankId: s2, sources: [`NBME${n}`] });
  for (const cms of STEP2_CMS) {
    const forms = cms.forms;
    const label = `CMS ${cms.specialty} Forms (${forms.join(",")})`;
    out.push({ key: `step2-cms-${cms.tag}`, label, qbankId: s2, sources: forms.map((n) => `CMS_${cms.tag}${n}`) });
  }

  const s3 = qbId("step3");
  out.push({ key: "step3-uw", label: "UWorld Step 3", qbankId: s3, sources: ["main"] });
  out.push({ key: "step3-amb-main", label: "AMBOSS Step 3", qbankId: s3, sources: ["AMB_main"] });
  for (const n of [1, 2]) out.push({ key: `step3-sa${n}`, label: `Step 3 Self Assessment ${n}`, qbankId: s3, sources: [`SA${n}`] });

  return out;
}

const OPTIONS = buildOptions();

function OverallPerformance() {
  const navigate = useNavigate();
  const fn = useServerFn(getDashboardStats);
  const graphsFn = useServerFn(getPerformanceGraphs);
  const fullProgressFn = useServerFn(getFullProgressForClaude);
  const weaknessFn = useServerFn(getWeaknessDrills);
  const createDrillFn = useServerFn(createWeaknessDrillTest);
  const [launchingDrill, setLaunchingDrill] = useState<WeaknessDrillType | null>(null);
  const [cooldownDays, setCooldownDays] = useState<number>(() => {
    if (typeof window === "undefined") return 3;
    try {
      const saved = window.localStorage.getItem("sf:incorrect-cooldown-days");
      if (saved != null) {
        const n = Number(saved);
        if (Number.isInteger(n) && n >= 0 && n <= 365) return n;
      }
    } catch {}
    return 3;
  });
  const updateCooldown = (d: number) => {
    setCooldownDays(d);
    try { window.localStorage.setItem("sf:incorrect-cooldown-days", String(d)); } catch {}
  };
  const activeQbankId = useActiveQbankId();
  const activeQbank = QBANKS.find((q) => q.id === activeQbankId) ?? QBANKS[0];
  const activeSlug = activeQbank.slug ?? "step2";
  const filteredOptions = useMemo(
    () => OPTIONS.filter((o) => o.key.startsWith(`${activeSlug}-`)),
    [activeSlug],
  );
  const [tab, setTab] = useState<"overall" | "analysis">("overall");
  const [optKey, setOptKey] = useState<string>(`${activeSlug}-uw`);
  useEffect(() => {
    if (!filteredOptions.some((o) => o.key === optKey)) {
      setOptKey(filteredOptions[0]?.key ?? `${activeSlug}-uw`);
    }
  }, [activeSlug, filteredOptions, optKey]);
  const opt = useMemo(() => filteredOptions.find((o) => o.key === optKey) ?? filteredOptions[0], [filteredOptions, optKey]);

  const { data, isLoading } = useQuery({
    queryKey: ["perf-overall", opt.qbankId, opt.sources?.join(",") ?? "all"],
    queryFn: () => fn({ data: { qbankId: opt.qbankId, sources: opt.sources } }),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });

  const { data: analysis, isLoading: analysisLoading } = useQuery({
    queryKey: ["perf-overall-analysis", opt.qbankId, opt.sources?.join(",") ?? "all"],
    queryFn: () => graphsFn({ data: { qbankId: opt.qbankId, sources: opt.sources, days: 365 } }),
    enabled: tab === "analysis",
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });

  const { data: fullProgress } = useQuery({
    queryKey: ["full-progress-claude", opt.qbankId, opt.sources?.join(",") ?? "all"],
    queryFn: () => fullProgressFn({ data: { qbankId: opt.qbankId, sources: opt.sources } }),
    staleTime: 2 * 60_000,
  });

  const { data: drills } = useQuery({
    queryKey: ["weakness-drills", opt.qbankId, opt.sources?.join(",") ?? "all", cooldownDays],
    queryFn: () => weaknessFn({ data: { qbankId: opt.qbankId, sources: opt.sources, cooldownDays } }),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });

  const launchDrill = async (drillType: WeaknessDrillType, available: number) => {
    if (available <= 0 || launchingDrill) return;
    setLaunchingDrill(drillType);
    try {
      const res = await createDrillFn({
        data: {
          qbankId: opt.qbankId,
          drillType,
          sources: opt.sources,
          cooldownDays,
          count: Math.min(20, available),
          mode: "practice",
          timed: false,
        },
      });
      navigate({ to: "/test/$id", params: { id: String(res.id) } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not launch drill");
    } finally {
      setLaunchingDrill(null);
    }
  };

  return (
    <div className="min-h-screen bg-muted/20">
      <div className="sf-fluid-page space-y-5">
        {/* Clinical Studio Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1 border-b border-border">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Overall Performance</h1>
              <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                {activeQbank.name}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Accuracy, QBank completion, answer changes, and subject/system breakdowns
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!data && !fullProgress}
              onClick={() => {
                const content = fullProgress
                  ? buildFullProgressMarkdown(fullProgress, activeQbank.name, opt.sources ? opt.label : undefined, { drills })
                  : data
                    ? buildWeaknessProfileMarkdown(data, activeQbank.name, opt.label).content
                    : "";
                if (!content) return;
                void copyText(content);
                openClaudeTarget();
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-primary/40 bg-primary/10 text-xs font-semibold text-primary hover:bg-primary/15 transition-colors disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Send Full Progress → Claude
            </button>
            <Link
              to="/performance/graphs"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-card text-xs font-medium text-foreground hover:bg-muted/60 transition-colors"
            >
              <BarChart3 className="h-3.5 w-3.5 text-muted-foreground" />
              Graphs
            </Link>
            <Link
              to="/new-test"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              New Quiz
            </Link>
          </div>
        </div>

        {/* Control Bar: Tabs + QBank Filter */}
        <div className="rounded-xl bg-card border border-border p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg bg-muted/60 p-1">
            {(["overall", "analysis"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={cn(
                  "px-4 py-1.5 text-xs font-semibold rounded-md transition-colors capitalize",
                  tab === t
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t === "overall" ? "Overview" : "Subject & System Analysis"}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <label className="text-xs font-medium text-muted-foreground shrink-0">QBank</label>
            <select
              value={optKey}
              onChange={(e) => setOptKey(e.target.value)}
              className="h-9 min-w-0 flex-1 sm:flex-none sm:min-w-[260px] max-w-full rounded-lg border border-border bg-background px-3 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              {activeSlug === "step2" ? (
                <>
                  <optgroup label="USMLE Step 2 CK">
                    {filteredOptions.filter((o) => !o.key.startsWith("step2-cms")).map((o) => (
                      <option key={o.key} value={o.key}>{o.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="CMS Clinical Shelf Forms">
                    {filteredOptions.filter((o) => o.key.startsWith("step2-cms")).map((o) => (
                      <option key={o.key} value={o.key}>{o.label}</option>
                    ))}
                  </optgroup>
                </>
              ) : (
                <optgroup label={activeQbank.name}>
                  {filteredOptions.map((o) => (
                    <option key={o.key} value={o.key}>{o.label}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        </div>

        {tab === "analysis" ? (
          analysisLoading || !analysis ? (
            <div className="grid gap-4 md:grid-cols-2">
              {[0, 1].map((i) => <div key={i} className="h-64 rounded-xl border border-border animate-pulse bg-card" />)}
            </div>
          ) : analysis.totalAttempts === 0 ? (
            <div className="rounded-xl bg-card border border-border p-10 text-center text-sm text-muted-foreground">
              No attempts recorded in this filter yet. Answer a few questions to unlock subject &amp; system analysis.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <KpiCard icon={ClipboardList} tone="blue" label="Attempts (365d)" value={analysis.totalAttempts.toLocaleString()} />
                <KpiCard icon={Clock} tone="violet" label="Avg Time / Question" value={`${analysis.avgTimeSec}s`} />
                <KpiCard
                  icon={AlertTriangle}
                  tone="amber"
                  label="Weakest Subject"
                  value={[...analysis.subjectBreakdown].sort((a, b) => a.pct - b.pct)[0]?.name ?? "—"}
                  compactValue
                />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                {[
                  { title: "By Subject", rows: analysis.subjectBreakdown },
                  { title: "By System", rows: analysis.systemBreakdown },
                ].map(({ title, rows }) => (
                  <div key={title} className="rounded-xl bg-card border border-border overflow-hidden">
                    <div className="px-4 py-3 border-b border-border bg-muted/30 flex items-center justify-between">
                      <span className="font-semibold text-sm">{title}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">{rows.length} categories</span>
                    </div>
                    {rows.length === 0 ? (
                      <div className="p-6 text-xs text-muted-foreground text-center">No data yet.</div>
                    ) : (
                      <div className="p-4 space-y-3 max-h-[460px] overflow-y-auto">
                        {rows.map((r) => (
                          <div key={r.id} className="space-y-1">
                            <div className="flex items-center justify-between text-xs gap-2">
                              <span className="font-medium truncate">{r.name}</span>
                              <span className="text-muted-foreground shrink-0 tabular-nums">
                                {r.correct}/{r.total} · <span className="font-semibold text-foreground">{r.pct}%</span>
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${r.pct}%`,
                                  background: r.pct >= 70 ? "hsl(142 71% 45%)" : r.pct >= 50 ? "hsl(38 92% 50%)" : "hsl(0 84% 60%)",
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )
        ) : (
          <>
            {/* Top KPI Strip */}
            {isLoading || !data ? (
              <div className="grid gap-3 sm:grid-cols-3">
                {[0, 1, 2].map((i) => <div key={i} className="h-20 rounded-xl border border-border animate-pulse bg-card" />)}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3">
                <KpiCard icon={ClipboardList} tone="blue" label="Total Tests" value={data.testCount.created.toLocaleString()} />
                <KpiCard icon={FileCheck2} tone="green" label="Tests Completed" value={data.testCount.completed.toLocaleString()} />
                <KpiCard icon={PauseCircle} tone="amber" label="Tests Suspended" value={data.testCount.suspended.toLocaleString()} />
              </div>
            )}

            {data && (
                <div className="grid gap-4 md:grid-cols-2">
                  {/* QBank Usage */}
                  <div className="rounded-xl bg-card border border-border p-5">
                    <div className="font-semibold text-sm">QBank Usage</div>
                    <div className="text-xs text-muted-foreground mb-4">Unique question IDs attempted at least once</div>
                    <div className="flex flex-col sm:flex-row items-center gap-5">
                      <Donut
                        size={156}
                        segments={[
                          { value: data.answered, color: "hsl(217 91% 60%)" },
                          { value: Math.max(data.unused, 0), color: "hsl(var(--muted))" },
                        ]}
                        center={<div className="text-center"><div className="text-2xl font-bold tabular-nums">{data.usedPct}%</div><div className="text-[10px] text-muted-foreground uppercase tracking-wide">Used</div></div>}
                      />
                      <div className="flex-1 min-w-0 w-full space-y-2.5">
                        <Row icon={HelpCircle} tone="blue" label="Total Questions" value={data.totalQuestions} />
                        <Row icon={User} tone="violet" label="Used Questions" value={data.answered} />
                        <Row icon={MinusCircle} tone="sky" label="Unused Questions" value={Math.max(data.unused, 0)} />
                      </div>
                    </div>
                  </div>

                  {/* Your Score */}
                  <div className="rounded-xl bg-card border border-border p-5">
                    <div className="font-semibold text-sm">Your Score</div>
                    <div className="text-xs text-muted-foreground mb-4">All attempts (omitted counted as wrong, UWorld-style)</div>
                    <div className="flex flex-col sm:flex-row items-center gap-5">
                      <Donut
                        size={156}
                        segments={[
                          { value: data.correctAttempts, color: "hsl(142 71% 45%)" },
                          { value: data.incorrectAttempts, color: "hsl(0 84% 60%)" },
                          { value: data.omittedAttempts, color: "hsl(220 15% 55%)" },
                        ]}
                        center={<div className="text-center"><div className="text-2xl font-bold tabular-nums">{data.correctPct}%</div><div className="text-[10px] text-muted-foreground uppercase tracking-wide">Correct</div></div>}
                      />
                      <div className="flex-1 min-w-0 w-full space-y-2.5">
                        <Row icon={CheckCircle2} tone="green" label="Total Correct" value={data.correctAttempts} />
                        <Row icon={XCircle} tone="rose" label="Total Incorrect" value={data.incorrectAttempts} />
                        <Row icon={MinusCircle} tone="sky" label="Total Omitted" value={data.omittedAttempts} />
                      </div>
                    </div>
                  </div>
                </div>
            )}

            {data && (
              <div className="grid gap-4 md:grid-cols-2">
                {/* Answer Changes */}
                <div className="rounded-xl bg-card border border-border p-5">
                  <div className="font-semibold text-sm">Answer Changes</div>
                  <div className="text-xs text-muted-foreground mb-4">How changing answers impacted your score</div>
                  <div className="space-y-2.5">
                    <Row icon={CheckCircle2} tone="green" label="Correct to Correct" value={data.answerChanges.correctToCorrect ?? 0} />
                    <Row icon={ArrowRightLeft} tone="rose" label="Correct to Incorrect" value={data.answerChanges.correctToIncorrect} />
                    <Row icon={RefreshCw} tone="sky" label="Incorrect to Correct" value={data.answerChanges.incorrectToCorrect} />
                    <Row icon={Repeat} tone="violet" label="Incorrect to Incorrect" value={data.answerChanges.incorrectToIncorrect} />
                  </div>
                </div>

                {/* Test Count */}
                <div className="rounded-xl bg-card border border-border p-5">
                  <div className="font-semibold text-sm">Test Activity</div>
                  <div className="text-xs text-muted-foreground mb-4">Your test sessions for this selection</div>
                  <div className="space-y-2.5">
                    <Row icon={FilePlus2} tone="blue" label="Tests Created" value={data.testCount.created} />
                    <Row icon={FileCheck2} tone="green" label="Tests Completed" value={data.testCount.completed} />
                    <Row icon={PauseCircle} tone="amber" label="Suspended Tests" value={data.testCount.suspended} />
                  </div>
                </div>
              </div>
            )}

            {/* Smart Weakness Drills + Mistake-Reason Breakdown */}
            {drills && (
              <div className="grid gap-4 lg:grid-cols-12">
                {/* Smart "Fix My Weaknesses" Drills */}
                <div className="lg:col-span-7 rounded-xl bg-card border border-border p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary grid place-items-center shrink-0">
                        <Target className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-sm">Smart Weakness Drills</div>
                        <div className="text-xs text-muted-foreground">
                          1-click targeted Tutor quizzes (up to 20 Qs) built from your mistakes in {opt.label}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[11px] text-muted-foreground mr-1">Skip recent:</span>
                      {(
                        [
                          { d: 0, label: "Off" },
                          { d: 2, label: "2d" },
                          { d: 3, label: "3d" },
                          { d: 7, label: "7d" },
                        ] as const
                      ).map((c) => (
                        <button
                          key={c.d}
                          type="button"
                          onClick={() => updateCooldown(c.d)}
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold border transition-colors cursor-pointer",
                            cooldownDays === c.d
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background border-border text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {c.label}
                        </button>
                      ))}
                      <div className="inline-flex items-center gap-1 ml-0.5">
                        <input
                          type="number"
                          min={0}
                          max={365}
                          value={cooldownDays}
                          onChange={(e) => {
                            const v = Math.max(0, Math.min(365, Math.floor(Number(e.target.value) || 0)));
                            updateCooldown(v);
                          }}
                          aria-label="Custom cooldown days"
                          className="h-6 w-12 rounded border border-border bg-background px-1.5 text-[11px] font-semibold tabular-nums text-center focus:outline-none focus:ring-2 focus:ring-primary/30"
                        />
                        <span className="text-[11px] text-muted-foreground">d</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {(
                      [
                        {
                          type: "repeat_misses" as WeaknessDrillType,
                          icon: Repeat,
                          tone: "rose" as const,
                          title: "Repeat Misses (2+× Wrong)",
                          desc: "Questions you missed more than once — highest priority to fix",
                          count: drills.repeatMissesCount,
                        },
                        {
                          type: "high_yield_missed" as WeaknessDrillType,
                          icon: Zap,
                          tone: "amber" as const,
                          title: "High-Yield Missed (≥ 65% Peers Right)",
                          desc: "Easier / high-yield questions you missed — fastest score boost",
                          count: drills.highYieldMissedCount,
                        },
                        {
                          type: "time_traps" as WeaknessDrillType,
                          icon: Clock,
                          tone: "violet" as const,
                          title: "Time-Trap Misses (≥ 90s & Wrong)",
                          desc: "Questions where you spent over 90 seconds and still missed",
                          count: drills.timeTrapsCount,
                        },
                      ]
                    ).map((d) => {
                      const t = TONES[d.tone];
                      const Icon = d.icon;
                      const busy = launchingDrill === d.type;
                      return (
                        <div
                          key={d.type}
                          className="rounded-lg border border-border bg-muted/20 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className={cn("h-8 w-8 rounded-lg grid place-items-center shrink-0", t.bg, t.text)}>
                              <Icon className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs sm:text-sm font-semibold leading-snug">{d.title}</div>
                              <div className="text-[11px] text-muted-foreground leading-snug">{d.desc}</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={cn("px-2 py-0.5 rounded-md text-xs font-bold tabular-nums", t.pill)}>
                              {d.count} Q{d.count === 1 ? "" : "s"}
                            </span>
                            <button
                              type="button"
                              disabled={d.count === 0 || launchingDrill !== null}
                              onClick={() => launchDrill(d.type, d.count)}
                              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-40 transition-colors cursor-pointer"
                            >
                              <Play className="h-3 w-3" />
                              {busy ? "Starting…" : "Drill"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Mistake-Reason Breakdown */}
                <div className="lg:col-span-5 rounded-xl bg-card border border-border p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="h-8 w-8 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 grid place-items-center shrink-0">
                        <Tag className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-sm">Why You Missed Questions</div>
                        <div className="text-xs text-muted-foreground">
                          {drills.mistakeBreakdown.totalTagged > 0
                            ? `${drills.mistakeBreakdown.totalTagged} tagged mistakes in ${opt.label}`
                            : "Tag wrong answers during Tutor or Review mode"}
                        </div>
                      </div>
                    </div>
                  </div>

                  {drills.mistakeBreakdown.totalTagged === 0 ? (
                    <div className="rounded-lg border border-dashed border-border bg-muted/20 p-4 text-xs text-muted-foreground leading-relaxed">
                      Whenever you miss a question in <strong>Tutor</strong> or <strong>Review</strong> mode, click one of the{" "}
                      <strong>Why did you miss this?</strong> tags (<em>Knowledge Gap</em>, <em>Misread Question</em>,{" "}
                      <em>Second-Guessed</em>, <em>Time Pressure</em>). Your breakdown and 1-click drills will appear here automatically.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {(
                        [
                          { key: "knowledge_gap", drill: "mistake_knowledge_gap" as WeaknessDrillType, label: "Knowledge Gap", bar: "bg-rose-500" },
                          { key: "misread", drill: "mistake_misread" as WeaknessDrillType, label: "Misread Question", bar: "bg-amber-500" },
                          { key: "second_guessed", drill: "mistake_second_guessed" as WeaknessDrillType, label: "Second-Guessed", bar: "bg-violet-500" },
                          { key: "time_pressure", drill: "mistake_time_pressure" as WeaknessDrillType, label: "Time Pressure", bar: "bg-blue-500" },
                        ] as const
                      ).map((m) => {
                        const cnt = drills.mistakeBreakdown.counts[m.key] ?? 0;
                        const uniq = drills.mistakeBreakdown.uniqueCounts[m.key] ?? 0;
                        const pct = drills.mistakeBreakdown.totalTagged
                          ? Math.round((cnt / drills.mistakeBreakdown.totalTagged) * 100)
                          : 0;
                        return (
                          <div key={m.key} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium">{m.label}</span>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-muted-foreground tabular-nums">
                                  {cnt} ({pct}%)
                                </span>
                                {uniq > 0 && (
                                  <button
                                    type="button"
                                    disabled={launchingDrill !== null}
                                    onClick={() => launchDrill(m.drill, uniq)}
                                    className="px-2 py-0.5 rounded border border-border bg-background hover:bg-primary hover:text-primary-foreground hover:border-primary text-[11px] font-semibold transition-colors cursor-pointer"
                                  >
                                    {launchingDrill === m.drill ? "…" : "Drill"}
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                              <div
                                className={cn("h-full rounded-full transition-all", m.bar)}
                                style={{ width: `${cnt > 0 ? Math.max(4, pct) : 0}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const TONES: Record<string, { bg: string; text: string; pill: string }> = {
  blue:   { bg: "bg-blue-500/12",    text: "text-blue-600 dark:text-blue-400",       pill: "bg-blue-500/12 text-blue-700 dark:text-blue-300" },
  green:  { bg: "bg-emerald-500/12", text: "text-emerald-600 dark:text-emerald-400", pill: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  amber:  { bg: "bg-amber-500/12",   text: "text-amber-600 dark:text-amber-400",     pill: "bg-amber-500/12 text-amber-700 dark:text-amber-300" },
  violet: { bg: "bg-violet-500/12",  text: "text-violet-600 dark:text-violet-400",   pill: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
  rose:   { bg: "bg-rose-500/12",    text: "text-rose-600 dark:text-rose-400",       pill: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  sky:    { bg: "bg-sky-500/12",     text: "text-sky-600 dark:text-sky-400",         pill: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
};

function KpiCard({ icon: Icon, tone, label, value, compactValue }: { icon: any; tone: keyof typeof TONES; label: string; value: string; compactValue?: boolean }) {
  const t = TONES[tone];
  return (
    <div className="rounded-xl bg-card border border-border p-4 flex items-center gap-3.5">
      <div className={cn("h-10 w-10 rounded-lg grid place-items-center shrink-0", t.bg, t.text)}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className={cn("font-bold tabular-nums leading-tight mt-0.5 truncate", compactValue ? "text-base" : "text-2xl")}>
          {value}
        </div>
      </div>
    </div>
  );
}

function Row({ icon: Icon, label, sub, value, tone }: { icon: any; label: string; sub?: string; value: number; tone: keyof typeof TONES }) {
  const t = TONES[tone];
  return (
    <div className="flex items-center gap-3">
      <div className={cn("h-8 w-8 rounded-lg grid place-items-center shrink-0", t.bg, t.text)}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-xs sm:text-sm font-medium truncate">{label}</div>
        {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
      </div>
      <div className={cn("px-2.5 py-0.5 rounded-md text-xs font-semibold tabular-nums", t.pill)}>
        {value.toLocaleString()}
      </div>
    </div>
  );
}

function Donut({ size, segments, center }: { size: number; segments: { value: number; color: string }[]; center?: React.ReactNode }) {
  const stroke = 14;
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  let acc = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth={stroke} />
        {segments.map((s, i) => {
          const len = (s.value / total) * circ;
          const el = (
            <circle
              key={i}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={stroke}
              strokeDasharray={`${len} ${circ - len}`}
              strokeDashoffset={-acc}
              strokeLinecap="butt"
            />
          );
          acc += len;
          return el;
        })}
      </svg>
      <div className="absolute inset-0 grid place-items-center">{center}</div>
    </div>
  );
}
