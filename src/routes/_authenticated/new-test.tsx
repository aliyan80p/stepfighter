import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, useEffect } from "react";
import { getFilters, createTest, getPoolCount, createCustomTest, getTestQuestionIds, getQbankSourceCounts } from "@/lib/qbank.functions";
import { useActiveQbankId, setActiveQbankId, QBANKS as ALL_QBANKS } from "@/lib/active-qbank";
import { getMyEntitlement } from "@/lib/entitlements.functions";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  ChevronUp, ChevronDown, Check, Search, Clock, GraduationCap, ClipboardCheck,
  Sparkles, SlidersHorizontal, BookOpen, Flame, Award, FileStack, X,
} from "lucide-react";
import { toast } from "sonner";
import { TestCreationOverlay } from "@/components/loader";

export const Route = createFileRoute("/_authenticated/new-test")({
  component: NewTest,
});

type Tab = "courses" | "qbank" | "subjects" | "systems" | "topics";
type Scope = "all" | "unused" | "incorrect" | "correct" | "omitted" | "marked";
type Difficulty = "all" | "easy" | "medium" | "hard";

const COURSES = ALL_QBANKS.map((q) => ({ id: q.slug, qbankId: q.id, name: q.name }));

type CmsForm = { source: string; formNumber: number; count: number };
type QbankGroup = "uworld" | "amboss" | "self-assessments" | "cms";
type QbankOption = {
  id: string;
  qbankId: number;
  name: string;
  source: string;
  count: number;
  group: QbankGroup;
  subgroup?: string;
  cmsSpecialty?: string;
  cmsForms?: CmsForm[];
};
const STEP1_NBMES = [25, 26, 27, 28, 29, 30, 31, 32, 33, 34];
const STEP2_NBMES = [9, 10, 11, 12, 13, 14, 15, 16, 17];
const NBME_COUNTS: Record<string, number> = {
  NBME25: 200, NBME26: 200, NBME27: 198, NBME28: 200, NBME29: 199,
  NBME30: 200, NBME31: 200, NBME32: 200, NBME33: 199, NBME34: 200,
  NBME9: 200, NBME10: 200, NBME11: 200, NBME12: 200,
  NBME13: 200, NBME14: 200, NBME15: 200, NBME16: 200, NBME17: 200,
};
// Amboss Step 2 CK: main bank plus its High Yield study-plan sets (question source tags in the database).
const STEP2_AMBOSS: Array<{ source: string; name: string; count: number; subgroup: string }> = [
  { source: "AMB_main",            name: "AMBOSS Step 2 CK — Main QBank",     count: 3509, subgroup: "Main QBank" },
  { source: "AMB_HY_200",          name: "200 Concepts in Every Step 2 Exam", count: 200,  subgroup: "High-Yield" },
  { source: "AMB_HY_ETHICS",       name: "Ethics (Regular)",                   count: 114,  subgroup: "High-Yield" },
  { source: "AMB_HY_RISK",         name: "Risk Factors (Regular)",             count: 108,  subgroup: "High-Yield" },
  { source: "AMB_HY_TABLES",       name: "Table-Based Questions (Regular)",   count: 94,   subgroup: "High-Yield" },
  { source: "AMB_HY_SCREEN",       name: "Screening & Vaccination (Regular)", count: 84,   subgroup: "High-Yield" },
  { source: "AMB_HY_NUTRITION",    name: "Nutrition (Regular)",               count: 61,   subgroup: "High-Yield" },
  { source: "AMB_HY_SAFETY",       name: "Patient Safety & Quality Improvement (Regular)", count: 46, subgroup: "High-Yield" },
];
const STEP2_CMS: Array<{ specialty: string; tag: string; forms: number[] }> = [
  { specialty: "Internal Medicine",  tag: "IM",   forms: [5, 6, 7, 8, 9, 10] },
  { specialty: "Surgery",            tag: "SUR",  forms: [5, 6, 7, 8, 9] },
  { specialty: "Pediatrics",         tag: "PEDS", forms: [5, 6, 7, 8, 9] },
  { specialty: "Ob/Gyn",             tag: "OBG",  forms: [5, 6, 7, 8, 9, 10, 11, 12] },
  { specialty: "Neurology",          tag: "NEU",  forms: [5, 6, 7, 8, 9, 10, 11] },
  { specialty: "Psychiatry",         tag: "PSY",  forms: [5, 6, 7, 8] },
  { specialty: "Family Medicine",    tag: "FM",   forms: [2, 3, 4, 5, 6, 7] },
  { specialty: "Emergency Medicine", tag: "EM",   forms: [1, 2, 3, 4] },
];
const CMS_COUNTS: Record<string, number> = { CMS_IM6: 49 };

const QBANK_GROUP_META: Array<{ id: QbankGroup; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "uworld",           label: "UWorld",           icon: BookOpen },
  { id: "amboss",           label: "AMBOSS",           icon: Flame },
  { id: "self-assessments", label: "Self-Assessments", icon: Award },
  { id: "cms",              label: "CMS Forms",        icon: FileStack },
];

const QBANK_OPTIONS: QbankOption[] = ALL_QBANKS.flatMap((q) => {
  if (q.slug === "step1") {
    return [
      { id: "step1:main", qbankId: q.id, name: `UWorld ${q.name}`, source: "main", count: 3654, group: "uworld" as const },
      { id: "step1:SA1", qbankId: q.id, name: "UWorld Self Assessment 1", source: "SA1", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      { id: "step1:SA2", qbankId: q.id, name: "UWorld Self Assessment 2", source: "SA2", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      { id: "step1:SA3", qbankId: q.id, name: "UWorld Self Assessment 3", source: "SA3", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      ...STEP1_NBMES.map((n) => ({
        id: `step1:NBME${n}`, qbankId: q.id, name: `NBME ${n}`,
        source: `NBME${n}`, count: NBME_COUNTS[`NBME${n}`] ?? 200,
        group: "self-assessments" as const, subgroup: "NBME Practice Exams",
      })),
    ];
  }
  if (q.slug === "step2") {
    return [
      { id: "step2:main", qbankId: q.id, name: `UWorld ${q.name}`, source: "main", count: 4098, group: "uworld" as const },
      ...STEP2_AMBOSS.map((a) => ({
        id: `step2:${a.source}`, qbankId: q.id, name: a.name,
        source: a.source, count: a.count, group: "amboss" as const, subgroup: a.subgroup,
      })),
      { id: "step2:SA1", qbankId: q.id, name: "UWorld Self Assessment 1", source: "SA1", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      { id: "step2:SA2", qbankId: q.id, name: "UWorld Self Assessment 2", source: "SA2", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      { id: "step2:SA3", qbankId: q.id, name: "UWorld Self Assessment 3", source: "SA3", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      ...STEP2_NBMES.map((n) => ({
        id: `step2:NBME${n}`, qbankId: q.id, name: `NBME ${n}`,
        source: `NBME${n}`, count: NBME_COUNTS[`NBME${n}`] ?? 200,
        group: "self-assessments" as const, subgroup: "NBME Practice Exams",
      })),
      ...STEP2_CMS.map(({ specialty, tag, forms }) => {
        const cmsForms: CmsForm[] = forms.map((n) => ({
          source: `CMS_${tag}${n}`,
          formNumber: n,
          count: CMS_COUNTS[`CMS_${tag}${n}`] ?? 50,
        }));
        return {
          id: `step2:CMS_${tag}`,
          qbankId: q.id,
          name: `CMS ${specialty}`,
          source: `CMS_${tag}`,
          count: cmsForms.reduce((s, f) => s + f.count, 0),
          group: "cms" as const,
          cmsSpecialty: specialty,
          cmsForms,
        };
      }),
    ];
  }
  if (q.slug === "step3") {
    return [
      { id: "step3:main", qbankId: q.id, name: `UWorld ${q.name}`, source: "main", count: 2142, group: "uworld" as const },
      { id: "step3:AMB_main", qbankId: q.id, name: "AMBOSS Step 3 — Main QBank", source: "AMB_main", count: 2250, group: "amboss" as const, subgroup: "Main QBank" },
      { id: "step3:SA1", qbankId: q.id, name: "UWorld Self Assessment 1", source: "SA1", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
      { id: "step3:SA2", qbankId: q.id, name: "UWorld Self Assessment 2", source: "SA2", count: 160, group: "self-assessments" as const, subgroup: "UWorld Self-Assessments" },
    ];
  }
  return [{ id: `${q.slug}:main`, qbankId: q.id, name: `UWorld ${q.name}`, source: "main", count: 0, group: "uworld" as const }];
});

const COURSE_TOTALS: Record<number, number> = QBANK_OPTIONS.reduce((acc, o) => {
  acc[o.qbankId] = (acc[o.qbankId] ?? 0) + o.count;
  return acc;
}, {} as Record<number, number>);

const SCOPE_OPTIONS: { v: Scope; l: string; short: string }[] = [
  { v: "unused", l: "Unused", short: "Unused" },
  { v: "incorrect", l: "Incorrect", short: "Incorrect" },
  { v: "marked", l: "Marked", short: "Marked" },
  { v: "all", l: "All", short: "All" },
  { v: "correct", l: "Correct", short: "Correct" },
  { v: "omitted", l: "Omitted", short: "Omitted" },
];

const DIFFICULTY_OPTIONS: { v: Difficulty; l: string; hint: string }[] = [
  { v: "all", l: "All", hint: "Every difficulty" },
  { v: "easy", l: "Easy", hint: "≥70% peer correct" },
  { v: "medium", l: "Medium", hint: "45–69% peer correct" },
  { v: "hard", l: "Hard", hint: "<45% peer correct" },
];

function NewTest() {
  const qc = useQueryClient();
  const getFn = useServerFn(getFilters);
  const createFn = useServerFn(createTest);
  const createCustomFn = useServerFn(createCustomTest);
  const getTestIdsFn = useServerFn(getTestQuestionIds);
  const poolFn = useServerFn(getPoolCount);
  const sourceCountsFn = useServerFn(getQbankSourceCounts);
  const navigate = useNavigate();
  const qbankId = useActiveQbankId();

  const sourceCountsQ = useQuery({
    queryKey: ["qbank-source-counts"],
    queryFn: () => sourceCountsFn(),
    staleTime: 30_000,
  });
  const liveQbankOptions = useMemo(() => {
    const map = sourceCountsQ.data;
    if (!map || !Object.keys(map).length) return QBANK_OPTIONS;

    const updated = QBANK_OPTIONS.map((opt) => {
      if (opt.cmsForms) {
        // Include any newly imported CMS forms for this specialty (e.g. CMS_FM4, CMS_FM6, CMS_PSY9)
        const prefix = `${opt.qbankId}:${opt.source}`;
        const existingNums = new Set(opt.cmsForms.map((f) => f.formNumber));
        const extraForms: CmsForm[] = [];
        for (const [k, cnt] of Object.entries(map)) {
          if (cnt > 0 && k.startsWith(prefix)) {
            const numStr = k.slice(prefix.length);
            if (/^\d+$/.test(numStr)) {
              const num = Number(numStr);
              if (!existingNums.has(num)) {
                extraForms.push({ source: `${opt.source}${num}`, formNumber: num, count: cnt });
              }
            }
          }
        }
        const cmsForms = [
          ...opt.cmsForms.map((f) => ({
            ...f,
            count: map[`${opt.qbankId}:${f.source}`] ?? f.count,
          })),
          ...extraForms,
        ].sort((a, b) => a.formNumber - b.formNumber);
        return { ...opt, cmsForms, count: cmsForms.reduce((s, f) => s + f.count, 0) };
      }
      return { ...opt, count: map[`${opt.qbankId}:${opt.source}`] ?? opt.count };
    });

    // Also auto-discover any newly imported NBME or AMBOSS forms (e.g. NBME17, Step 1/3 AMB_main, AMB_HY_*) with count > 0
    const existingIds = new Set(updated.map((o) => `${o.qbankId}:${o.source}`));
    for (const [k, cnt] of Object.entries(map)) {
      if (cnt <= 0 || existingIds.has(k)) continue;
      const nbmeMatch = k.match(/^(\d+):(NBME(\d+))$/);
      if (nbmeMatch) {
        const qbId = Number(nbmeMatch[1]);
        const src = nbmeMatch[2];
        const num = Number(nbmeMatch[3]);
        const slug = qbId === 1 ? "step2" : qbId === 2 ? "step1" : `step${qbId}`;
        updated.push({
          id: `${slug}:${src}`,
          qbankId: qbId,
          name: `NBME ${num}`,
          source: src,
          count: cnt,
          group: "self-assessments",
          subgroup: "NBME Practice Exams",
        });
        continue;
      }
      const ambMatch = k.match(/^(\d+):(AMB_.+)$/);
      if (ambMatch) {
        const qbId = Number(ambMatch[1]);
        if (qbId === 3) continue;
        const src = ambMatch[2];
        const slug = qbId === 1 ? "step2" : "step1";
        const stepLabel = qbId === 2 ? "Step 1" : "Step 2 CK";
        const isMain = src === "AMB_main";
        const hyName =
          src === "AMB_HY_200"
            ? `200 Concepts in Every ${stepLabel} Exam`
            : `AMBOSS HY — ${src.replace(/^AMB_HY_/, "").replace(/_/g, " ")}`;
        updated.push({
          id: `${slug}:${src}`,
          qbankId: qbId,
          name: isMain ? `AMBOSS ${stepLabel} — Main QBank` : hyName,
          source: src,
          count: cnt,
          group: "amboss",
          subgroup: isMain ? "Main QBank" : "High-Yield",
        });
      }
    }

    return updated;
  }, [sourceCountsQ.data]);
  const liveCourseTotals = useMemo(
    () =>
      liveQbankOptions.reduce((acc, o) => {
        acc[o.qbankId] = (acc[o.qbankId] ?? 0) + o.count;
        return acc;
      }, {} as Record<number, number>),
    [liveQbankOptions],
  );

  const entFn = useServerFn(getMyEntitlement);
  const entQ = useQuery({ queryKey: ["my-entitlement"], queryFn: () => entFn(), staleTime: 60_000 });
  const entitledSlugs = entQ.data?.effective_access ?? [];
  const entitledCourses = useMemo(() => {
    const activeCourse = COURSES.find((c) => c.qbankId === qbankId);
    return activeCourse ? [activeCourse] : [];
  }, [entitledSlugs, qbankId]);

  const [openTab, setOpenTab] = useState<Tab>("qbank");
  const [activeQbankGroup, setActiveQbankGroup] = useState<QbankGroup | null>(null);
  const [selectionOpen, setSelectionOpen] = useState(true);
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const [qbankIds, setQbankIds] = useState<string[]>([]);
  const [subjectIds, setSubjectIds] = useState<number[]>([]);
  const [systemIds, setSystemIds] = useState<number[]>([]);
  const [topicNames, setTopicNames] = useState<string[]>([]);
  const [cmsFormSources, setCmsFormSources] = useState<string[]>([]);

  const selectedQbankOptions = useMemo(
    () => qbankIds.map((id) => liveQbankOptions.find((o) => o.id === id)).filter((o): o is QbankOption => !!o),
    [qbankIds, liveQbankOptions],
  );
  const selectedSources = useMemo(() => {
    const out: string[] = [];
    for (const opt of selectedQbankOptions) {
      if (opt.cmsForms) {
        const picked = opt.cmsForms.filter((f) => cmsFormSources.includes(f.source));
        const use = picked.length ? picked : opt.cmsForms;
        for (const f of use) out.push(f.source);
      } else {
        out.push(opt.source);
      }
    }
    return out;
  }, [selectedQbankOptions, cmsFormSources]);

  const selectedCourse = useMemo(
    () => COURSES.find((c) => courseIds.includes(c.id)),
    [courseIds],
  );
  const selectedQbankId = selectedCourse?.qbankId ?? qbankId;

  const { data } = useQuery({
    queryKey: ["filters", selectedQbankId, selectedSources],
    queryFn: () => getFn({ data: { qbankId: selectedQbankId, sources: selectedSources } }),
    staleTime: 10 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    enabled: qbankIds.length > 0,
  });

  const [scope, setScope] = useState<Scope>("unused");
  const [difficulty, setDifficulty] = useState<Difficulty>("all");
  const [mode, setMode] = useState<"practice" | "test">("practice");
  const [timed, setTimed] = useState(false);
  const [count, setCount] = useState(20);
  const [quizName, setQuizName] = useState("");
  const [loading, setLoading] = useState(false);

  const [quizType, setQuizType] = useState<"standard" | "custom">("standard");
  const [customTestId, setCustomTestId] = useState("");
  const [customIds, setCustomIds] = useState("");
  const [incorrectCooldownDays, setIncorrectCooldownDays] = useState<number>(() => {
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
  const updateCooldownDays = (days: number) => {
    setIncorrectCooldownDays(days);
    try { window.localStorage.setItem("sf:incorrect-cooldown-days", String(days)); } catch {}
  };
  const [customSource, setCustomSource] = useState<"uworld" | "amboss" | "amboss_hy" | "cms" | "nbme" | "uwsa" | "all">("uworld");
  const [customExactSource, setCustomExactSource] = useState<string>("");
  const [retrieving, setRetrieving] = useState(false);

  const [subjectSearch, setSubjectSearch] = useState("");
  const [systemSearch, setSystemSearch] = useState("");
  const [topicSearch, setTopicSearch] = useState("");

  const hasCourse = courseIds.length > 0;
  const hasQbank = qbankIds.length > 0;
  const hasSubject = subjectIds.length > 0;
  const hasSystem = systemIds.length > 0;

  useEffect(() => {
    if (courseIds.length || entQ.isLoading || entitledCourses.length !== 1) return;
    const c = entitledCourses[0];
    setCourseIds([c.id]);
    setQbankIds([]);
    setSubjectIds([]);
    setSystemIds([]);
    setTopicNames([]);
    setOpenTab("qbank");
    if (c.qbankId !== qbankId) setActiveQbankId(c.qbankId);
  }, [courseIds.length, entQ.isLoading, entitledCourses, qbankId]);

  const cmsSelectedOptions = useMemo(
    () => selectedQbankOptions.filter((o) => o.cmsForms && o.cmsSpecialty),
    [selectedQbankOptions],
  );
  const cmsMode = cmsSelectedOptions.length > 0 && cmsSelectedOptions.length === selectedQbankOptions.length;

  const questionMeta = data?.questionMeta ?? [];

  const filteredSystems = useMemo(() => {
    if (!data) return [];
    const counts = new Map<number, number>();
    for (const q of questionMeta) {
      if (q.systemId == null) continue;
      if (hasSubject && (q.subjectId == null || !subjectIds.includes(q.subjectId))) continue;
      counts.set(q.systemId, (counts.get(q.systemId) ?? 0) + 1);
    }
    return data.systems
      .filter((s) => counts.has(s.id))
      .map((s) => ({ ...s, count: counts.get(s.id) ?? 0 }));
  }, [data, questionMeta, subjectIds, hasSubject]);

  const filteredTopics = useMemo(() => {
    if (!data) return [];
    const counts = new Map<string, number>();
    for (const q of questionMeta) {
      if (!q.title) continue;
      if (hasSubject && (q.subjectId == null || !subjectIds.includes(q.subjectId))) continue;
      if (hasSystem && (q.systemId == null || !systemIds.includes(q.systemId))) continue;
      counts.set(q.title, (counts.get(q.title) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data, questionMeta, subjectIds, systemIds, hasSubject, hasSystem]);

  const hasAnySystems = !data || filteredSystems.length > 0;
  const hasAnyTopics = !data || filteredTopics.length > 0;

  const availableTabs: Record<Tab, boolean> = {
    courses: true,
    qbank: hasCourse,
    subjects: hasQbank,
    systems: hasQbank && !cmsMode && hasAnySystems,
    topics: (hasSubject || hasSystem) && !cmsMode && hasAnyTopics,
  };

  useEffect(() => {
    if (cmsMode && (openTab === "systems" || openTab === "topics")) setOpenTab("subjects");
    if (cmsMode) {
      if (systemIds.length) setSystemIds([]);
      if (topicNames.length) setTopicNames([]);
      if (subjectIds.length) setSubjectIds([]);
    } else {
      if (cmsFormSources.length) setCmsFormSources([]);
    }
  }, [cmsMode]);

  useEffect(() => {
    if (openTab === "topics" && data && filteredTopics.length === 0) setOpenTab("subjects");
    if (openTab === "systems" && data && filteredSystems.length === 0) setOpenTab("subjects");
  }, [openTab, data, filteredTopics.length, filteredSystems.length]);

  useEffect(() => {
    if (!cmsMode) return;
    const valid = new Set(cmsSelectedOptions.flatMap((o) => o.cmsForms!.map((f) => f.source)));
    setCmsFormSources((v) => v.filter((s) => valid.has(s)));
  }, [cmsMode, cmsSelectedOptions]);

  const subjectItems = useMemo(() => {
    if (!data) return [];
    if (!hasSystem) return data.subjects.map((s) => ({ ...s, count: s.count ?? 0 }));
    const counts = new Map<number, number>();
    for (const q of questionMeta) {
      if (q.subjectId == null) continue;
      if (q.systemId == null || !systemIds.includes(q.systemId)) continue;
      counts.set(q.subjectId, (counts.get(q.subjectId) ?? 0) + 1);
    }
    return data.subjects.map((s) => ({ ...s, count: counts.get(s.id) ?? 0 }));
  }, [data, questionMeta, systemIds, hasSystem]);

  // Silently warm filters & main pool counts for Step 1, Step 2, and Step 3 in the background
  // so switching courses or QBank tabs calibrates Subjects, Systems, and counts instantly.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const qb of [1, 2, 3]) {
        if (qb === selectedQbankId) continue;
        void qc.prefetchQuery({
          queryKey: ["filters", qb, ["main"]],
          queryFn: () => getFn({ data: { qbankId: qb, sources: ["main"] } }),
          staleTime: 10 * 60 * 1000,
        });
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [qc, selectedQbankId, getFn]);

  const effectiveCooldown = scope === "incorrect" ? incorrectCooldownDays : 0;
  const { data: pool, isFetching: poolFetching } = useQuery({
    queryKey: ["pool", selectedQbankId, selectedSources, subjectIds, systemIds, topicNames, scope, difficulty, effectiveCooldown],
    queryFn: () =>
      poolFn({
        data: {
          qbankId: selectedQbankId,
          sources: selectedSources,
          subjectIds,
          systemIds,
          topicNames,
          scope,
          difficulty,
          cooldownDays: effectiveCooldown,
        },
      }),
    enabled: selectedSources.length > 0,
    staleTime: 30 * 1000,
    gcTime: 10 * 60 * 1000,
    placeholderData: (prev, prevQuery) => {
      const pk = prevQuery?.queryKey;
      if (
        Array.isArray(pk) &&
        pk[1] === selectedQbankId &&
        JSON.stringify(pk[2]) === JSON.stringify(selectedSources)
      ) {
        return prev;
      }
      return undefined;
    },
  });

  const poolCount = selectedSources.length > 0 ? (pool?.count ?? 0) : 0;
  const maxAllowed = Math.min(50, poolCount);

  useEffect(() => {
    if (poolCount > 0 && count > maxAllowed) setCount(maxAllowed);
    if (poolCount > 0 && count === 0) setCount(Math.min(20, maxAllowed));
  }, [poolCount, maxAllowed]);

  const parseIds = (raw: string) =>
    Array.from(new Set(raw.split(/[^0-9]+/).map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n) && n > 0)));

  const retrieveFromTestId = async () => {
    const tid = parseInt(customTestId.trim(), 10);
    if (!Number.isFinite(tid) || tid <= 0) return toast.error("Enter a valid Test ID");
    setRetrieving(true);
    try {
      const r = await getTestIdsFn({ data: { testId: tid } });
      if (!r.ids.length) return toast.error("That test has no questions");
      setCustomIds(r.ids.join(","));
      if (r.sourceFilter) setCustomSource(r.sourceFilter);
      setCustomExactSource(r.exactSource ?? "");
      toast.success(`Retrieved ${r.ids.length} question IDs`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to retrieve");
    } finally { setRetrieving(false); }
  };

  const start = async () => {
    if (quizType === "custom") {
      const ids = parseIds(customIds);
      if (!ids.length) return toast.error("Enter at least one question ID");
      setLoading(true);
      try {
        const r = await createCustomFn({
          data: {
            qbankId: selectedQbankId,
            questionIds: ids,
            sourceFilter: customSource,
            exactSource: customExactSource || undefined,
            mode,
            timed,
            name: quizName.trim() || undefined,
          },
        });
        if (r.skipped > 0) toast.message(`${r.skipped} ID(s) were not found and skipped`);
        navigate({ to: "/test/$id", params: { id: String(r.id) } });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Failed to create test";
        if (msg.includes("ACCESS_DENIED")) { navigate({ to: "/upgrade" }); return; }
        toast.error(msg);
      } finally { setLoading(false); }
      return;
    }
    if (!hasCourse || !hasQbank) return toast.error("Select a QBank first");
    if (count < 1 || poolCount === 0) return toast.error("No questions available for these filters");
    setLoading(true);
    try {
      const r = await createFn({
        data: {
          qbankId: selectedQbankId,
          sources: selectedSources,
          subjectIds,
          systemIds,
          topicNames,
          count,
          mode,
          timed,
          scope,
          difficulty,
          cooldownDays: effectiveCooldown,
          name: quizName.trim() || undefined,
        },
      });
      navigate({ to: "/test/$id", params: { id: String(r.id) } });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to create test";
      if (msg.includes("ACCESS_DENIED")) { navigate({ to: "/upgrade" }); return; }
      toast.error(msg);
    } finally { setLoading(false); }
  };

  const courseQbankOptions = useMemo(
    () =>
      liveQbankOptions.filter((q) =>
        courseIds.some((cid) => q.qbankId === COURSES.find((c) => c.id === cid)?.qbankId),
      ),
    [courseIds, liveQbankOptions],
  );

  const availableQbankGroups = useMemo(
    () => QBANK_GROUP_META.filter((g) => courseQbankOptions.some((o) => o.group === g.id)),
    [courseQbankOptions],
  );

  useEffect(() => {
    if (activeQbankGroup && !availableQbankGroups.some((g) => g.id === activeQbankGroup)) {
      setActiveQbankGroup(null);
    }
  }, [availableQbankGroups, activeQbankGroup]);

  const activeGroupOptions = useMemo(
    () => (activeQbankGroup ? courseQbankOptions.filter((o) => o.group === activeQbankGroup) : []),
    [courseQbankOptions, activeQbankGroup],
  );

  const activeGroupSections = useMemo(() => {
    const map = new Map<string, QbankOption[]>();
    for (const opt of activeGroupOptions) {
      const key = opt.subgroup ?? "";
      const list = map.get(key) ?? [];
      list.push(opt);
      map.set(key, list);
    }
    return Array.from(map.entries()).map(([title, items]) => ({ title, items }));
  }, [activeGroupOptions]);

  const cmsFormItems = useMemo(
    () =>
      cmsSelectedOptions.flatMap((o) =>
        o.cmsForms!.map((f) => ({
          id: f.source,
          label: cmsSelectedOptions.length > 1 ? `${o.cmsSpecialty} — Form ${f.formNumber}` : `Form ${f.formNumber}`,
          count: f.count,
        })),
      ),
    [cmsSelectedOptions],
  );

  const canGenerate = hasCourse && hasQbank && count >= 1 && poolCount > 0 && !loading;

  /* ---------------- Shared Control Blocks ---------------- */

  const countControl = (compact = false) => {
    const presets = [
      { label: "10", val: Math.min(10, maxAllowed) },
      { label: "20", val: Math.min(20, maxAllowed) },
      { label: "40", val: Math.min(40, maxAllowed) },
      { label: "Max", val: maxAllowed },
    ];
    return (
      <div className={cn("space-y-2.5", compact && "space-y-1.5")}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Questions
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {poolFetching ? "Counting…" : (
              <>
                <b className="text-foreground">{count}</b> / <b>{poolCount.toLocaleString()}</b> available
                <span className="ml-1.5 text-[10px] opacity-75">(50 max)</span>
              </>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((p) => {
            const active = maxAllowed > 0 && count === p.val && (p.label !== "Max" || maxAllowed !== 10 && maxAllowed !== 20 && maxAllowed !== 40);
            return (
              <button
                key={p.label}
                type="button"
                disabled={maxAllowed === 0}
                onClick={() => setCount(Math.max(1, p.val))}
                className={cn(
                  "px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors disabled:opacity-40",
                  active
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background border-border text-foreground hover:bg-accent",
                )}
              >
                {p.label}
              </button>
            );
          })}
          <Input
            type="number"
            min={0}
            max={maxAllowed}
            value={count}
            onChange={(e) => setCount(Math.max(0, Math.min(Math.max(1, maxAllowed || 50), Number(e.target.value) || 0)))}
            className="w-16 h-7 text-center text-xs ml-auto tabular-nums"
          />
        </div>

        {!compact && (
          <input
            type="range"
            min={maxAllowed > 0 ? 1 : 0}
            max={Math.max(1, maxAllowed)}
            value={Math.min(count, Math.max(1, maxAllowed))}
            disabled={maxAllowed === 0}
            onChange={(e) => setCount(Number(e.target.value))}
            className="w-full accent-primary cursor-pointer disabled:opacity-40"
          />
        )}
      </div>
    );
  };

  const modeControl = (compact = false) => (
    <div className={cn("space-y-2.5", compact && "flex flex-wrap items-center gap-2 space-y-0")}>
      <div className={cn("grid grid-cols-2 gap-2", compact && "flex items-center gap-1")}>
        <button
          type="button"
          onClick={() => setMode("practice")}
          className={cn(
            "flex items-center gap-2 rounded-lg border text-left transition-all",
            compact ? "px-3 py-1.5 text-xs font-semibold" : "p-3",
            mode === "practice"
              ? "border-primary bg-primary/10 text-primary shadow-xs"
              : "border-border hover:bg-accent/40 text-foreground",
          )}
        >
          <GraduationCap className="h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold text-xs sm:text-sm leading-tight">Tutor</div>
            {!compact && <div className="text-[11px] text-muted-foreground">Learn as you go</div>}
          </div>
        </button>
        <button
          type="button"
          onClick={() => setMode("test")}
          className={cn(
            "flex items-center gap-2 rounded-lg border text-left transition-all",
            compact ? "px-3 py-1.5 text-xs font-semibold" : "p-3",
            mode === "test"
              ? "border-primary bg-primary/10 text-primary shadow-xs"
              : "border-border hover:bg-accent/40 text-foreground",
          )}
        >
          <ClipboardCheck className="h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold text-xs sm:text-sm leading-tight">Exam</div>
            {!compact && <div className="text-[11px] text-muted-foreground">Simulate real block</div>}
          </div>
        </button>
      </div>

      <button
        type="button"
        onClick={() => setTimed((t) => !t)}
        className={cn(
          "flex items-center justify-between gap-2.5 rounded-lg border border-border transition-colors hover:bg-accent/40",
          compact ? "px-3 py-1.5 text-xs font-medium" : "w-full px-3 py-2.5",
        )}
      >
        <span className="flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="font-medium text-xs sm:text-sm">Timed</span>
          {!compact && timed && count > 0 && (
            <span className="text-[11px] text-muted-foreground">({Math.round((count * 90) / 60)} min)</span>
          )}
        </span>
        <span className={cn("h-5 w-9 rounded-full transition-colors relative shrink-0", timed ? "bg-primary" : "bg-muted")}>
          <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-all", timed ? "left-4" : "left-0.5")} />
        </span>
      </button>
    </div>
  );

  const scopePills = (
    <div className="flex flex-wrap gap-1.5">
      {SCOPE_OPTIONS.map((o) => {
        const active = scope === o.v;
        return (
          <button
            key={o.v}
            type="button"
            onClick={() => setScope(o.v)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors",
              active
                ? "bg-primary text-primary-foreground border-primary shadow-xs"
                : "bg-background border-border text-muted-foreground hover:text-foreground hover:bg-accent/50",
            )}
          >
            {o.l}
          </button>
        );
      })}
    </div>
  );

  const difficultyPills = (
    <div className="flex flex-wrap gap-1.5">
      {DIFFICULTY_OPTIONS.map((d) => {
        const active = difficulty === d.v;
        return (
          <button
            key={d.v}
            type="button"
            title={d.hint}
            onClick={() => setDifficulty(d.v)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors",
              active
                ? "bg-primary text-primary-foreground border-primary shadow-xs"
                : "bg-background border-border text-muted-foreground hover:text-foreground hover:bg-accent/50",
            )}
          >
            <span>{d.l}</span>
            {d.v !== "all" && (
              <span className={cn("ml-1 text-[10px] font-normal", active ? "text-primary-foreground/80" : "text-muted-foreground")}>
                {d.v === "easy" ? "≥70%" : d.v === "medium" ? "45–69%" : "<45%"}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const tabbedFilterCard = (
    <Card>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0 border-b border-border mb-4 -mt-2 -mx-5 sm:-mx-6 px-3 sm:px-6">
        {(Object.keys(availableTabs) as Tab[]).map((t) => {
          const enabled = availableTabs[t];
          const badge =
            t === "qbank" ? qbankIds.length
              : t === "subjects" ? (cmsMode ? cmsFormSources.length : subjectIds.length)
                : t === "systems" ? systemIds.length
                  : t === "topics" ? topicNames.length
                    : 0;
          return (
            <button
              key={t}
              type="button"
              disabled={!enabled}
              onClick={() => enabled && setOpenTab(t)}
              className={cn(
                "shrink-0 inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2.5 text-xs sm:text-sm font-medium capitalize border-b-2 -mb-px transition-colors",
                openTab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground",
                enabled ? "hover:text-foreground cursor-pointer" : "opacity-40 cursor-not-allowed",
              )}
            >
              <span>{t === "qbank" ? "QBank" : t === "subjects" && cmsMode ? "CMS Forms" : t}</span>
              {badge > 0 && (
                <span className="rounded-full bg-primary/15 text-primary px-1.5 py-0.5 text-[10px] font-bold leading-none">
                  {badge}
                </span>
              )}
            </button>
          );
        })}
        <div className="ml-auto shrink-0 pl-2">
          <button
            type="button"
            onClick={() => setSelectionOpen((v) => !v)}
            aria-label={selectionOpen ? "Collapse selection panel" : "Expand selection panel"}
            className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors"
          >
            <ChevronUp className={cn("h-4 w-4 transition-transform duration-200", !selectionOpen && "rotate-180")} />
          </button>
        </div>
      </div>

      <div className="sf-accordion" data-open={selectionOpen ? "true" : "false"}>
        <div>
          <div key={openTab} className="sf-tab-enter">
            {openTab === "courses" && (
              <SelectionList
                items={entitledCourses.map((c) => ({ id: c.id, label: c.name, count: liveCourseTotals[c.qbankId] ?? 0 }))}
                selected={courseIds}
                onToggle={(id) => {
                  const c = COURSES.find((x) => x.id === id);
                  if (!c) return;
                  setCourseIds([c.id]);
                  setQbankIds([]);
                  setSubjectIds([]); setSystemIds([]); setTopicNames([]);
                  if (c.qbankId !== qbankId) setActiveQbankId(c.qbankId);
                  setOpenTab("qbank");
                }}
                columns={3}
                radio
              />
            )}
            {openTab === "qbank" && (
              <div className="space-y-4">
                {/* Category Tabs (single-item banks like UWorld toggle directly; multi-item tabs expand below) */}
                <div className="qbank-nav-scroll flex flex-nowrap sm:flex-wrap items-center gap-2 pb-0.5">
                  {availableQbankGroups.map((g) => {
                    const Icon = g.icon;
                    const groupOpts = courseQbankOptions.filter((o) => o.group === g.id);
                    const isSingle = groupOpts.length === 1;
                    const singleOpt = isSingle ? groupOpts[0] : null;
                    const isSingleSelected = singleOpt ? qbankIds.includes(singleOpt.id) : false;
                    const selCount = groupOpts.filter((o) => qbankIds.includes(o.id)).length;
                    const totalQ = groupOpts.reduce((sum, o) => sum + o.count, 0);
                    const isOpen = !isSingle && activeQbankGroup === g.id;
                    const highlighted = isSingle ? isSingleSelected : isOpen;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          if (singleOpt) {
                            setQbankIds((v) =>
                              v.includes(singleOpt.id) ? v.filter((x) => x !== singleOpt.id) : [...v, singleOpt.id],
                            );
                          } else {
                            setActiveQbankGroup((cur) => (cur === g.id ? null : g.id));
                          }
                        }}
                        className={cn(
                          "shrink-0 inline-flex items-center gap-2 rounded-lg border px-3 py-2 min-h-[40px] text-xs sm:text-sm font-semibold transition-all whitespace-nowrap",
                          highlighted
                            ? "border-primary bg-primary text-primary-foreground shadow-xs"
                            : selCount > 0
                            ? "border-primary/60 bg-primary/10 text-primary hover:bg-primary/15"
                            : "border-border bg-background text-foreground hover:bg-accent/50 hover:border-primary/40",
                        )}
                      >
                        {isSingle ? (
                          isSingleSelected ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Icon className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{g.label}</span>
                        {!isSingle && selCount > 0 ? (
                          <span
                            className={cn(
                              "rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums",
                              highlighted ? "bg-primary-foreground/20 text-primary-foreground" : "bg-primary/15 text-primary",
                            )}
                          >
                            {selCount}
                          </span>
                        ) : (
                          <span
                            className={cn(
                              "text-[11px] font-normal tabular-nums",
                              highlighted ? "text-primary-foreground/85" : "text-muted-foreground",
                            )}
                          >
                            {totalQ.toLocaleString()}
                          </span>
                        )}
                        {!isSingle && (
                          <ChevronDown
                            className={cn(
                              "h-3.5 w-3.5 shrink-0 opacity-75 transition-transform duration-200",
                              isOpen && "rotate-180",
                            )}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Active Multi-Item Category Sections */}
                {activeGroupSections.length > 0 && (
                <div className="space-y-4">
                  {activeGroupSections.map((sec) => {
                    const secIds = sec.items.map((i) => i.id);
                    const allSecSelected = secIds.length > 0 && secIds.every((id) => qbankIds.includes(id));
                    return (
                      <div key={sec.title || "default"} className="space-y-2">
                        {(sec.title || sec.items.length > 1) && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {sec.title || availableQbankGroups.find((g) => g.id === activeQbankGroup)?.label}
                            </span>
                            {sec.items.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setQbankIds((prev) =>
                                    allSecSelected
                                      ? prev.filter((id) => !secIds.includes(id))
                                      : Array.from(new Set([...prev, ...secIds])),
                                  )
                                }
                                className="text-xs font-medium text-primary hover:underline"
                              >
                                {allSecSelected ? "Clear section" : "Select all"}
                              </button>
                            )}
                          </div>
                        )}
                        <SelectionList
                          items={sec.items.map((q) => ({ id: q.id, label: q.name, count: q.count }))}
                          selected={qbankIds}
                          onToggle={(id) =>
                            setQbankIds((v) => (v.includes(id as string) ? v.filter((x) => x !== id) : [...v, id as string]))
                          }
                          columns={3}
                        />
                      </div>
                    );
                  })}
                </div>
                )}

                {/* Selected QBank Chips across all categories */}
                {selectedQbankOptions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-border">
                    <span className="text-xs font-medium text-muted-foreground mr-1">Selected:</span>
                    {selectedQbankOptions.map((opt) => (
                      <span
                        key={opt.id}
                        className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium"
                      >
                        {opt.name}
                        <button
                          type="button"
                          onClick={() => setQbankIds((v) => v.filter((x) => x !== opt.id))}
                          aria-label={`Remove ${opt.name}`}
                          className="rounded-full hover:bg-primary/20 p-0.5"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                    {selectedQbankOptions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setQbankIds([])}
                        className="text-xs text-muted-foreground hover:text-foreground underline ml-1"
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {openTab === "subjects" && cmsMode && (
              <SelectionList
                items={cmsFormItems}
                selected={cmsFormSources}
                onToggle={(id) => setCmsFormSources((v) => v.includes(id as string) ? v.filter((x) => x !== id) : [...v, id as string])}
                search={subjectSearch}
                onSearch={setSubjectSearch}
                selectAll={() => setCmsFormSources(cmsFormItems.map((i) => i.id))}
                clearAll={() => setCmsFormSources([])}
                columns={3}
              />
            )}
            {openTab === "subjects" && !cmsMode && (
              <SelectionList
                items={subjectItems.filter((s) => (s.count ?? 0) > 0).map((s) => ({ id: s.id, label: s.name, count: s.count ?? 0 }))}
                selected={subjectIds}
                onToggle={(id) => setSubjectIds((v) => v.includes(id as number) ? v.filter((x) => x !== id) : [...v, id as number])}
                search={subjectSearch}
                onSearch={setSubjectSearch}
                selectAll={() => setSubjectIds(subjectItems.filter((s) => (s.count ?? 0) > 0).map((s) => s.id))}
                clearAll={() => setSubjectIds([])}
                columns={3}
                scrollable={subjectItems.filter((s) => (s.count ?? 0) > 0).length > 15}
              />
            )}
            {openTab === "systems" && (
              <SelectionList
                items={filteredSystems.filter((s) => (s.count ?? 0) > 0).map((s) => ({ id: s.id, label: s.name, count: s.count ?? 0 }))}
                selected={systemIds}
                onToggle={(id) => setSystemIds((v) => v.includes(id as number) ? v.filter((x) => x !== id) : [...v, id as number])}
                search={systemSearch}
                onSearch={setSystemSearch}
                selectAll={() => setSystemIds(filteredSystems.filter((s) => (s.count ?? 0) > 0).map((s) => s.id))}
                clearAll={() => setSystemIds([])}
                columns={3}
              />
            )}
            {openTab === "topics" && (
              <SelectionList
                items={filteredTopics.map((t) => ({ id: t.name, label: t.name, count: t.count }))}
                selected={topicNames}
                onToggle={(id) => setTopicNames((v) => v.includes(id as string) ? v.filter((x) => x !== id) : [...v, id as string])}
                search={topicSearch}
                onSearch={setTopicSearch}
                selectAll={() => setTopicNames(filteredTopics.map((t) => t.name))}
                clearAll={() => setTopicNames([])}
                columns={3}
                scrollable
              />
            )}
          </div>
        </div>
      </div>
    </Card>
  );

  return (
    <div className="sf-fluid-page space-y-5">
      <TestCreationOverlay
        open={loading}
        mode={mode}
        timed={timed}
        questionCount={quizType === "custom" ? parseIds(customIds).length : count}
        quizName={quizName || "Custom Quiz"}
      />

      {/* Unified Header with Standard/Custom + 3-Layout Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Generate Quiz</h1>
            {selectedCourse && (
              <span className="rounded-full bg-primary/12 text-primary px-2.5 py-0.5 text-xs font-semibold">
                {selectedCourse.name}
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">Configure your block, filters, and difficulty</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Standard / Custom IDs toggle */}
          <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
            {([
              { v: "standard", l: "Standard" },
              { v: "custom", l: "Custom IDs" },
            ] as const).map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => setQuizType(o.v)}
                className={cn(
                  "px-3 py-1 rounded-md text-xs font-semibold transition-colors",
                  quizType === o.v
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {o.l}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Custom Question IDs Mode */}
      {quizType === "custom" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-8">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <h2 className="font-semibold">Question IDs</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: "uworld", label: "UWorld" },
                      { id: "amboss", label: "AMBOSS" },
                      ...(selectedQbankId !== 3 ? [{ id: "amboss_hy", label: "AMBOSS HY" }] : []),
                      ...(selectedQbankId === 1 ? [{ id: "cms", label: "CMS Forms" }] : []),
                      ...(selectedQbankId !== 3 ? [{ id: "nbme", label: "NBME" }] : []),
                      { id: "uwsa", label: "UWSA" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setCustomSource(opt.id as any);
                        setCustomExactSource("");
                      }}
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors",
                        customSource === opt.id
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background border-border text-muted-foreground hover:text-foreground hover:bg-accent/50",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              {(customSource === "nbme" || customSource === "cms" || customSource === "uwsa") && (() => {
                const prefix = customSource === "nbme" ? "NBME" : customSource === "cms" ? "CMS_" : "SA";
                const countsMap = sourceCountsQ.data ?? {};
                const formOptions = Object.keys(countsMap)
                  .filter((k) => k.startsWith(`${selectedQbankId}:${prefix}`))
                  .map((k) => k.slice(`${selectedQbankId}:`.length))
                  .filter((src) => (countsMap[`${selectedQbankId}:${src}`] ?? 0) > 0)
                  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
                if (!formOptions.length) return null;
                return (
                  <div className="flex flex-wrap items-center gap-2 mb-4">
                    <label className="text-xs font-medium text-muted-foreground">Specific form (optional):</label>
                    <select
                      value={customExactSource}
                      onChange={(e) => setCustomExactSource(e.target.value)}
                      className="h-8 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                    >
                      <option value="">All {customSource === "nbme" ? "NBME" : customSource === "cms" ? "CMS" : "UWSA"} forms</option>
                      {formOptions.map((src) => (
                        <option key={src} value={src}>{src}</option>
                      ))}
                    </select>
                  </div>
                );
              })()}
              <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-4 items-start">
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Retrieve from a Test ID</label>
                  <div className="flex gap-2">
                    <Input
                      value={customTestId}
                      onChange={(e) => setCustomTestId(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="Test ID"
                      className="h-10"
                    />
                    <Button onClick={retrieveFromTestId} disabled={retrieving} className="h-10">
                      {retrieving ? "…" : "Retrieve"}
                    </Button>
                  </div>
                </div>
                <div className="hidden md:flex items-center justify-center pt-7">
                  <span className="text-xs font-semibold text-muted-foreground">OR</span>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                    Paste Question IDs <span className="text-muted-foreground/70">(comma separated)</span>
                  </label>
                  <textarea
                    value={customIds}
                    onChange={(e) => setCustomIds(e.target.value)}
                    placeholder="e.g. 1024, 1025, 1026"
                    rows={5}
                    className="w-full rounded-md border border-border bg-background p-3 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  <div className="text-xs text-muted-foreground mt-1">
                    {parseIds(customIds).length} valid ID{parseIds(customIds).length === 1 ? "" : "s"}
                  </div>
                </div>
              </div>
            </Card>
          </div>
          <div className="lg:col-span-4">
            <Card>
              <div className="space-y-4">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Test Mode</div>
                  {modeControl()}
                </div>
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Quiz Name (optional)</label>
                  <Input value={quizName} onChange={(e) => setQuizName(e.target.value)} placeholder="e.g. Cardio Missed Review" />
                </div>
                <Button size="lg" onClick={start} disabled={loading || parseIds(customIds).length === 0} className="w-full">
                  {loading ? "Generating…" : `Generate Test (${parseIds(customIds).length})`}
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* ==================== TWO-COLUMN STUDIO ==================== */}
      {quizType === "standard" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start pb-24 lg:pb-0">
          {/* Left: Filters, Scope & Difficulty */}
          <div className="lg:col-span-8 space-y-5 min-w-0">
            {tabbedFilterCard}

            <Card>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2.5">
                    Question Mode
                  </div>
                  {scopePills}
                  {scope === "incorrect" && (
                    <div className="mt-3 pt-3 border-t border-border/70">
                      <div className="text-[11px] font-semibold text-muted-foreground mb-1.5">
                        Cooldown <span className="font-normal opacity-80">(skip recently missed so you don&apos;t see today&apos;s questions right away)</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { d: 0, label: "Off" },
                            { d: 2, label: "2d" },
                            { d: 3, label: "3d" },
                            { d: 7, label: "7d" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.d}
                            type="button"
                            onClick={() => updateCooldownDays(opt.d)}
                            className={cn(
                              "px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors",
                              incorrectCooldownDays === opt.d
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-background border-border text-muted-foreground hover:text-foreground hover:bg-accent/50",
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                        <div className="inline-flex items-center gap-1 ml-0.5">
                          <input
                            type="number"
                            min={0}
                            max={365}
                            value={incorrectCooldownDays}
                            onChange={(e) => {
                              const v = Math.max(0, Math.min(365, Math.floor(Number(e.target.value) || 0)));
                              updateCooldownDays(v);
                            }}
                            aria-label="Custom cooldown days"
                            className="h-7 w-14 rounded-md border border-border bg-background px-2 text-[11px] font-semibold tabular-nums text-center focus:outline-none focus:ring-2 focus:ring-primary/30"
                          />
                          <span className="text-[11px] text-muted-foreground">days</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2.5">
                    Difficulty <span className="font-normal normal-case opacity-75">(by peer accuracy)</span>
                  </div>
                  {difficultyPills}
                </div>
              </div>
            </Card>
          </div>

          {/* Right: Sticky Summary, Mode, Count & Generate */}
          <div className="lg:col-span-4 lg:sticky lg:top-4 space-y-4">
            <Card>
              <div className="space-y-5">
                <div className="flex items-center justify-between pb-3 border-b border-border">
                  <div className="flex items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-primary" />
                    <span className="font-semibold text-sm">Session Builder</span>
                  </div>
                  <span className="text-xs font-semibold rounded-full bg-primary/12 text-primary px-2.5 py-0.5 tabular-nums">
                    {poolFetching && pool == null ? "Calibrating…" : `${poolCount.toLocaleString()} match`}
                  </span>
                </div>

                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                    Test Mode
                  </div>
                  {modeControl()}
                </div>

                <div className="pt-3 border-t border-border">
                  {countControl()}
                </div>

                <div className="pt-3 border-t border-border">
                  <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">
                    Quiz Name <span className="font-normal normal-case opacity-70">(optional)</span>
                  </label>
                  <Input
                    value={quizName}
                    onChange={(e) => setQuizName(e.target.value)}
                    placeholder="Auto-named if left blank"
                    className="h-9 text-sm"
                  />
                </div>

                {/* Live Selection Summary */}
                <div className="rounded-lg bg-muted/50 border border-border p-3 text-xs space-y-1 text-muted-foreground">
                  <div className="flex justify-between">
                    <span>QBanks</span>
                    <span className="font-semibold text-foreground">{qbankIds.length || "None selected"}</span>
                  </div>
                  {!cmsMode && (
                    <div className="flex justify-between">
                      <span>Subjects / Systems</span>
                      <span className="font-semibold text-foreground">
                        {subjectIds.length ? `${subjectIds.length} subj` : "All"} · {systemIds.length ? `${systemIds.length} sys` : "All"}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Mode / Difficulty</span>
                    <span className="font-semibold text-foreground capitalize">
                      {scope} · {difficulty}
                    </span>
                  </div>
                </div>

                <Button size="lg" onClick={start} disabled={!canGenerate} className="w-full gap-2">
                  <Sparkles className="h-4 w-4" />
                  {loading ? "Generating…" : hasQbank ? `Generate Test (${count})` : "Select a QBank First"}
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* Sticky mobile & iPad bottom Generate bar */}
      {quizType === "standard" && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-card/95 backdrop-blur-md px-3 pt-2.5 qbank-safe-bottom shadow-[0_-4px_20px_rgba(0,0,0,0.08)]">
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
            <div className="min-w-0 leading-tight">
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {poolFetching && pool == null ? "Calibrating…" : `${poolCount.toLocaleString()} matching · ${count} Qs`}
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                {timed ? "Timed" : "Untimed"} · {mode === "practice" ? "Tutor" : "Exam"} · <span className="capitalize">{scope}</span>
              </div>
            </div>
            <Button size="sm" onClick={start} disabled={!canGenerate} className="shrink-0 h-10 px-4 gap-1.5 font-semibold">
              <Sparkles className="h-4 w-4" />
              {loading ? "Generating…" : hasQbank ? `Generate (${count})` : "Pick QBank"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-border bg-card p-3.5 sm:p-6 shadow-sm">{children}</div>;
}

function SelectionList<T extends string | number>({
  items, selected, onToggle, search, onSearch, selectAll, clearAll, columns = 3, scrollable, radio,
}: {
  items: { id: T; label: string; count: number }[];
  selected: T[];
  onToggle: (id: T) => void;
  search?: string;
  onSearch?: (v: string) => void;
  selectAll?: () => void;
  clearAll?: () => void;
  columns?: number;
  scrollable?: boolean;
  radio?: boolean;
}) {
  const filtered = search ? items.filter((i) => i.label.toLowerCase().includes(search.toLowerCase())) : items;
  const allSelected = items.length > 0 && selected.length === items.length;
  return (
    <div>
      {(selectAll || onSearch) && (
        <div className="flex items-center gap-4 mb-3">
          {!radio && selectAll && (
            <label className="flex items-center gap-2 text-xs sm:text-sm font-medium cursor-pointer shrink-0">
              <Checkbox checked={allSelected} onCheckedChange={() => (allSelected ? clearAll?.() : selectAll())} />
              Select All
            </label>
          )}
          {onSearch && (
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search…" className="pl-8 h-8 text-xs" />
            </div>
          )}
        </div>
      )}
      <div className={cn(scrollable && "max-h-[340px] overflow-y-auto pr-1.5", columns === 2 ? "grid grid-cols-1 sm:grid-cols-2 gap-2" : "sf-auto-grid")}>
        {filtered.map((it) => {
          const isSel = selected.includes(it.id);
          return (
            <label
              key={String(it.id)}
              className={cn(
                "flex items-center gap-2 rounded-lg border p-2.5 cursor-pointer transition-colors text-sm",
                isSel ? "border-primary bg-primary/8 shadow-xs" : "border-border hover:bg-accent/40 hover:border-primary/40",
              )}
            >
              <Checkbox checked={isSel} onCheckedChange={() => onToggle(it.id)} />
              <span className="flex-1 truncate">{it.label}</span>
              <span className="rounded bg-primary/15 text-primary text-xs font-semibold px-2 py-0.5 min-w-[2rem] text-center tabular-nums">
                {it.count}
              </span>
            </label>
          );
        })}
        {filtered.length === 0 && <p className="text-sm text-muted-foreground col-span-full py-6 text-center">No items</p>}
      </div>
    </div>
  );
}
