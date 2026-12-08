import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import {
  getAdminAnalytics,
  getContentInventory,
  runContentHealthAudit,
  listUsers, deleteUser, deleteAllNonAdminUsers, createUserByAdmin, updateEntitlement, setAdminRole,
  listFeedback, deleteFeedback,
  type AdminUserRow,
  type ContentHealthAudit,
} from "@/lib/admin.functions";
import { getMyAdminAccess, type AdminPermission } from "@/lib/admin-content.functions";
import { QuestionsTab } from "@/components/admin/QuestionsTab";
import { FlashcardsTab } from "@/components/admin/FlashcardsTab";
import { LibraryTab } from "@/components/admin/LibraryTab";
import { AdminsTab } from "@/components/admin/AdminsTab";
import { TaxonomyTab } from "@/components/admin/TaxonomyTab";
import { TopicsTab } from "@/components/admin/TopicsTab";
import { CoursesTab } from "@/components/admin/CoursesTab";
import { MediaTab } from "@/components/admin/MediaTab";
import { PublishTab } from "@/components/admin/PublishTab";
import { BackupSettingsTab } from "@/components/admin/BackupSettingsTab";
import {
  Users, ShieldAlert, Activity, Database, HeartPulse, Bookmark, Zap, Settings2,
  Search, Trash2, Pencil, MessageSquare, BarChart3, UserCog, BookOpen, ShieldCheck,
  Layers, Tags, GraduationCap, Image as ImageIcon, Rocket, UserPlus, CheckCircle2, AlertCircle, Lock,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/admin")({
  validateSearch: z.object({
    tab: z.string().optional(),
    qbank: z.coerce.number().optional(),
    qid: z.coerce.number().optional(),
  }),
  component: AdminDashboard,
});

const QBANK_OPTIONS: { id: string; label: string }[] = [
  { id: "step2", label: "Step 2 CK" },
  { id: "step1", label: "Step 1" },
  { id: "step3", label: "Step 3" },
];

function AdminDashboard() {
  const navigate = useNavigate();
  const searchParams = Route.useSearch();
  const accessFn = useServerFn(getMyAdminAccess);
  const adminQ = useQuery({ queryKey: ["my-admin-access"], queryFn: () => accessFn() });
  const isAdmin = adminQ.data?.admin;
  const isSuper = Boolean(adminQ.data?.isSuper);
  const perms: AdminPermission[] = adminQ.data?.permissions ?? [];
  const can = (p: AdminPermission) => isSuper || perms.includes(p);

  const [activeTab, setActiveTab] = useState<string>(searchParams.tab ?? "overview");
  const [deepLink, setDeepLink] = useState<{ qbankId: number; qid: number } | null>(() =>
    searchParams.qbank && searchParams.qid ? { qbankId: searchParams.qbank, qid: searchParams.qid } : null,
  );

  useEffect(() => {
    if (searchParams.tab) setActiveTab(searchParams.tab);
    if (searchParams.qbank && searchParams.qid) {
      setDeepLink({ qbankId: searchParams.qbank, qid: searchParams.qid });
      setActiveTab("questions");
    }
  }, [searchParams.tab, searchParams.qbank, searchParams.qid]);

  useEffect(() => {
    if (adminQ.isSuccess && !isAdmin) navigate({ to: "/dashboard" });
  }, [adminQ.isSuccess, isAdmin, navigate]);

  if (adminQ.isLoading) return <div className="p-8 text-muted-foreground text-sm">Checking access…</div>;
  if (adminQ.isError) {
    return (
      <div className="p-8 max-w-md space-y-3">
        <div className="flex items-center gap-2 text-destructive font-semibold">
          <ShieldAlert className="h-5 w-5" /> Failed to verify admin access
        </div>
        <p className="text-xs text-muted-foreground">
          {(adminQ.error as Error)?.message || "Please check your connection and try again."}
        </p>
        <Button size="sm" variant="outline" onClick={() => adminQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!isAdmin) {
    return (
      <div className="p-8 max-w-md">
        <div className="flex items-center gap-2 text-destructive font-semibold mb-2">
          <ShieldAlert className="h-5 w-5" /> Not authorized
        </div>
      </div>
    );
  }

  const jumpToQuestion = (qbankId: number, qid: number) => {
    setDeepLink({ qbankId, qid });
    setActiveTab("questions");
  };

  const tabs = [
    { value: "overview", label: "Overview", icon: BarChart3, show: can("analytics"), el: <OverviewTab onOpenQuestion={jumpToQuestion} /> },
    { value: "users", label: "Users", icon: UserCog, show: can("users"), el: <UsersTab /> },
    {
      value: "questions",
      label: "Questions",
      icon: Pencil,
      show: can("questions"),
      el: (
        <QuestionsTab
          initialQbankId={deepLink?.qbankId}
          initialQuestionId={deepLink?.qid}
          onConsumedDeepLink={() => setDeepLink(null)}
        />
      ),
    },
    { value: "library", label: "Library", icon: BookOpen, show: can("library"), el: <LibraryTab /> },
    { value: "flashcards", label: "Flashcards", icon: Zap, show: can("questions"), el: <FlashcardsTab /> },
    { value: "media", label: "Media", icon: ImageIcon, show: can("media"), el: <MediaTab /> },
    { value: "subjects", label: "Subjects", icon: Layers, show: can("subjects"), el: <TaxonomyTab /> },
    { value: "topics", label: "Topics", icon: Tags, show: can("topics"), el: <TopicsTab /> },
    { value: "courses", label: "Courses", icon: GraduationCap, show: can("courses"), el: <CoursesTab /> },
    { value: "feedback", label: "Feedback", icon: MessageSquare, show: can("feedback"), el: <FeedbackTab /> },
    { value: "publish", label: "Publish", icon: Rocket, show: can("publish"), el: <PublishTab /> },
    { value: "admins", label: "Admins", icon: ShieldCheck, show: can("admins"), el: <AdminsTab isSuper={isSuper} /> },
    { value: "settings", label: "Backup & Settings", icon: Settings2, show: isAdmin, el: <BackupSettingsTab /> },
  ].filter((t) => t.show);

  if (!tabs.length) {
    return (
      <div className="p-8 max-w-md text-sm text-muted-foreground">
        You have admin access, but no sections have been assigned to you yet.
      </div>
    );
  }

  const validTab = tabs.some((t) => t.value === activeTab) ? activeTab : tabs[0].value;

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Admin</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {isSuper
              ? "Private QBank console — inventory, health audit, users, questions, library, media, and backups."
              : "You can manage the sections assigned to you."}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <Lock className="h-3.5 w-3.5" /> Invite-only mode
        </span>
      </div>
      <Tabs value={validTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="flex-wrap h-auto">
          {tabs.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              <t.icon className="h-4 w-4 mr-1" />{t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((t) => (
          <TabsContent key={t.value} value={t.value}>{t.el}</TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

// ---------------- Overview (Content Inventory + Health Audit) ----------------
function OverviewTab({ onOpenQuestion }: { onOpenQuestion: (qbankId: number, qid: number) => void }) {
  const fetchAnalytics = useServerFn(getAdminAnalytics);
  const fetchInventory = useServerFn(getContentInventory);
  const runAuditFn = useServerFn(runContentHealthAudit);

  const analyticsQ = useQuery({ queryKey: ["admin-analytics"], queryFn: () => fetchAnalytics() });
  const inventoryQ = useQuery({ queryKey: ["admin-inventory"], queryFn: () => fetchInventory() });

  const [auditQbankId, setAuditQbankId] = useState<number>(1);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditResult, setAuditResult] = useState<ContentHealthAudit | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  const runAudit = async () => {
    setAuditRunning(true);
    setAuditError(null);
    try {
      const res = await runAuditFn({ data: { qbank_id: auditQbankId } });
      setAuditResult(res);
    } catch (e) {
      setAuditError((e as Error).message);
    } finally {
      setAuditRunning(false);
    }
  };

  if (analyticsQ.isLoading || inventoryQ.isLoading) {
    return <div className="text-muted-foreground text-sm">Loading overview & content inventory…</div>;
  }
  if (analyticsQ.error || inventoryQ.error) {
    return (
      <div className="text-destructive text-sm">
        Failed to load: {((analyticsQ.error ?? inventoryQ.error) as Error).message}
      </div>
    );
  }

  const inv = inventoryQ.data;
  const ana = analyticsQ.data;
  if (!inv || !ana) return null;

  const totalAllQuestions = inv.qbanks.reduce((s, q) => s + q.totalQuestions, 0);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <Kpi icon={Users} label="Accounts" value={ana.kpis.totalUsers} sub="Private invite-only" />
        <Kpi icon={Database} label="Total Questions" value={totalAllQuestions.toLocaleString()} sub={`${inv.qbanks.length} courses`} tone="amber" />
        <Kpi
          icon={BookOpen}
          label="Library Articles"
          value={(inv.uworldLibraryDocs + inv.ambossLibraryDocs).toLocaleString()}
          sub={`UW ${inv.uworldLibraryDocs.toLocaleString()} · AMB ${inv.ambossLibraryDocs.toLocaleString()}`}
          tone="green"
        />
        <Kpi icon={ImageIcon} label="Media Files" value={inv.mediaFiles.toLocaleString()} sub="qbank-media-plain" />
        <Kpi icon={Activity} label="Total Attempts" value={inv.totalAttempts.toLocaleString()} sub={`${ana.kpis.attempts7d} in 7d`} />
        <Kpi icon={Activity} label="Total Tests" value={inv.totalTests.toLocaleString()} sub={`${ana.kpis.tests7d} in 7d`} />
        <Kpi icon={Bookmark} label="Bookmarks" value={inv.totalBookmarks.toLocaleString()} />
        <Kpi icon={Zap} label="Flashcards" value={inv.totalFlashcards.toLocaleString()} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base">Step 2 CK Content Breakdown</CardTitle></CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer>
              <BarChart data={inv.step2Sources} layout="vertical" margin={{ left: 20 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" tick={{ fontSize: 11 }} />
                <YAxis dataKey="label" type="category" width={140} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#3b82f6" name="Questions" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Course Inventory</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {inv.qbanks.map((q) => (
              <div key={q.id} className="flex items-center justify-between border-b pb-2.5 last:border-b-0 last:pb-0">
                <div>
                  <div className="text-sm font-medium">{q.name}</div>
                  <div className="text-xs text-muted-foreground font-mono">id={q.id} · {q.slug}</div>
                </div>
                <div className="text-right">
                  <div className="text-lg font-bold">{q.totalQuestions.toLocaleString()}</div>
                  <div className="text-[11px] text-muted-foreground">questions</div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* 1-Click Data Health Audit */}
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <HeartPulse className="h-5 w-5 text-emerald-500" /> Data Health Audit
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              Scan a course for missing explanations, unset correct answers, empty stems, or missing image files.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={auditQbankId}
              onChange={(e) => setAuditQbankId(Number(e.target.value))}
              className="border rounded h-9 px-2 text-sm bg-background"
            >
              {inv.qbanks.map((q) => (
                <option key={q.id} value={q.id}>{q.name}</option>
              ))}
            </select>
            <Button size="sm" onClick={runAudit} disabled={auditRunning}>
              <HeartPulse className="h-4 w-4 mr-1.5" />
              {auditRunning ? "Scanning…" : "Run Health Audit"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {auditError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {auditError}
            </div>
          )}
          {auditResult && (
            <div className="space-y-4">
              <div className="text-xs text-muted-foreground">
                Scanned <strong>{auditResult.scanned.toLocaleString()}</strong> questions.
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <AuditCountCard label="Missing Explanation" count={auditResult.counts.missingExplanation} />
                <AuditCountCard label="Missing Correct Answer" count={auditResult.counts.missingCorrectAnswer} />
                <AuditCountCard label="Empty Stem" count={auditResult.counts.missingStem} />
                <AuditCountCard label="Missing Media Refs" count={auditResult.counts.missingMedia} />
              </div>
              {[
                { title: "Missing Explanation", items: auditResult.missingExplanation },
                { title: "Missing Correct Answer", items: auditResult.missingCorrectAnswer },
                { title: "Empty Stem", items: auditResult.missingStem },
                { title: "Missing Media References", items: auditResult.missingMedia },
              ]
                .filter((g) => g.items.length > 0)
                .map((g) => (
                  <div key={g.title} className="border rounded-md p-3 space-y-2">
                    <div className="text-xs font-semibold">{g.title} (showing up to 50)</div>
                    <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                      {g.items.map((item, idx) => (
                        <button
                          key={`${item.id}-${idx}`}
                          type="button"
                          onClick={() => onOpenQuestion(auditResult.qbank_id, item.id)}
                          className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-mono hover:bg-muted transition-colors"
                          title={item.detail}
                        >
                          #{item.id} <span className="text-[10px] text-muted-foreground">({item.source})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Study Activity — Last 30 Days</CardTitle></CardHeader>
        <CardContent className="h-72">
          <ResponsiveContainer>
            <BarChart data={ana.attemptsByDay}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} tickFormatter={(v) => v.slice(5)} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend />
              <Bar dataKey="step1" stackId="a" fill="#3b82f6" name="Step 1" />
              <Bar dataKey="step2" stackId="a" fill="#f59e0b" name="Step 2 CK" />
              <Bar dataKey="step3" stackId="a" fill="#10b981" name="Step 3" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}

function AuditCountCard({ label, count }: { label: string; count: number }) {
  const ok = count === 0;
  return (
    <div
      className={`rounded-lg border px-3 py-2.5 ${
        ok
          ? "border-emerald-500/30 bg-emerald-500/5"
          : "border-amber-500/40 bg-amber-500/10"
      }`}
    >
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={`text-xl font-bold mt-0.5 ${ok ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
        {count.toLocaleString()}
      </div>
    </div>
  );
}

// ---------------- Users ----------------
function UsersTab() {
  const qc = useQueryClient();
  const listFn = useServerFn(listUsers);
  const delFn = useServerFn(deleteUser);
  const delNonAdminsFn = useServerFn(deleteAllNonAdminUsers);
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admins" | "users">("all");
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-users", q],
    queryFn: () => listFn({ data: { search: q, limit: 100 } }),
  });

  const delM = useMutation({
    mutationFn: (userId: string) => delFn({ data: { userId } }),
    onSuccess: () => {
      setStatus({ kind: "ok", text: "User and all associated data permanently deleted." });
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-analytics"] });
    },
    onError: (e: Error) => setStatus({ kind: "err", text: e.message }),
  });

  const purgeNonAdminsM = useMutation({
    mutationFn: () => delNonAdminsFn(),
    onSuccess: (res) => {
      setStatus({
        kind: "ok",
        text: `Removed ${res.deletedCount} non-admin account${res.deletedCount === 1 ? "" : "s"}. ${res.keptAdmins} admin account${res.keptAdmins === 1 ? "" : "s"} kept.`,
      });
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-analytics"] });
    },
    onError: (e: Error) => setStatus({ kind: "err", text: e.message }),
  });

  const allRows = data?.rows ?? [];
  const adminCount = allRows.filter((u) => u.is_admin).length;
  const nonAdminCount = allRows.length - adminCount;
  const filteredRows = allRows.filter((u) => {
    if (roleFilter === "admins") return u.is_admin;
    if (roleFilter === "users") return !u.is_admin;
    return true;
  });

  return (
    <Card>
      <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" /> Users
            <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {adminCount} admin{adminCount === 1 ? "" : "s"} · {nonAdminCount} user{nonAdminCount === 1 ? "" : "s"}
            </span>
          </CardTitle>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            Public signups are disabled — only admins can create new accounts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {nonAdminCount > 0 && (
            <Button
              size="sm"
              variant="destructive"
              disabled={purgeNonAdminsM.isPending}
              onClick={() => {
                if (
                  confirm(
                    `Permanently delete all ${nonAdminCount} non-admin user(s) and their data?\n\nOnly the ${adminCount} admin account(s) will remain. This cannot be undone.`,
                  )
                ) {
                  setStatus(null);
                  purgeNonAdminsM.mutate();
                }
              }}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              {purgeNonAdminsM.isPending ? "Removing…" : `Remove all non-admins (${nonAdminCount})`}
            </Button>
          )}
          <Button size="sm" onClick={() => { setStatus(null); setCreating(true); }}>
            <UserPlus className="h-3.5 w-3.5 mr-1.5" /> Create user
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {status && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              status.kind === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-destructive/30 bg-destructive/10 text-destructive"
            }`}
          >
            <div className="flex items-center gap-2">
              {status.kind === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{status.text}</span>
            </div>
            <button type="button" onClick={() => setStatus(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={(e) => { e.preventDefault(); setQ(search); }} className="flex flex-1 min-w-[220px] gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search by email…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
            <Button type="submit" variant="secondary">Search</Button>
          </form>
          <div className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs">
            {(["all", "admins", "users"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setRoleFilter(f)}
                className={`rounded px-2.5 py-1 capitalize transition-colors ${
                  roleFilter === f
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? <div className="text-sm text-muted-foreground py-8 text-center">Loading…</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-foreground border-b">
                <tr>
                  <th className="py-2 pr-2">Email</th>
                  <th className="pr-2">Name</th>
                  <th className="pr-2">Role</th>
                  <th className="pr-2">Plan</th>
                  <th className="pr-2">Activity</th>
                  <th className="pr-2">Last Sign-In</th>
                  <th className="pr-2">QBanks</th>
                  <th className="pr-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((u) => {
                  return (
                    <tr key={u.id} className="border-b hover:bg-muted/30">
                      <td className="py-2.5 pr-2 font-mono text-xs">{u.email}</td>
                      <td className="pr-2 text-xs">{u.display_name ?? u.full_name ?? "—"}</td>
                      <td className="pr-2">
                        {u.is_admin ? (
                          <span className="inline-flex items-center gap-1 rounded bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
                            <ShieldCheck className="h-3 w-3" /> Admin
                          </span>
                        ) : (
                          <span className="inline-block rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                            User
                          </span>
                        )}
                      </td>
                      <td className="pr-2"><PlanBadge plan={u.plan} /></td>
                      <td className="pr-2 text-xs text-muted-foreground whitespace-nowrap">
                        {u.attempts_count} Qs · {u.tests_count} tests
                      </td>
                      <td className="pr-2 text-xs text-muted-foreground whitespace-nowrap">
                        {u.last_sign_in_at ? new Date(u.last_sign_in_at).toLocaleDateString() : "Never"}
                      </td>
                      <td className="pr-2 text-xs">{u.qbank_access.join(", ") || "—"}</td>
                      <td className="pr-2 text-right space-x-1 whitespace-nowrap">
                        <Button size="sm" variant="outline" onClick={() => setEditing(u)} title="Edit user">
                          <Pencil className="h-3 w-3" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={u.is_admin || delM.isPending}
                          title={u.is_admin ? "Demote admin before deleting" : "Delete user"}
                          onClick={() => {
                            if (confirm(`Permanently delete ${u.email} and all their data? This cannot be undone.`)) {
                              setStatus(null);
                              delM.mutate(u.id);
                            }
                          }}
                        >
                          <Trash2 className="h-3 w-3 text-destructive" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
                {!filteredRows.length && <tr><td colSpan={8} className="py-8 text-center text-muted-foreground">No users found.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      {editing && (
        <EditUserDialog
          user={editing}
          onClose={(savedMsg) => {
            setEditing(null);
            if (savedMsg) setStatus({ kind: "ok", text: savedMsg });
            refetch();
          }}
        />
      )}
      {creating && (
        <CreateUserDialog
          onClose={(createdMsg) => {
            setCreating(false);
            if (createdMsg) setStatus({ kind: "ok", text: createdMsg });
            refetch();
          }}
        />
      )}
    </Card>
  );
}

function PlanBadge({ plan }: { plan: string | null }) {
  const cls = plan === "paid"
    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
    : plan === "trial"
      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
      : "bg-muted text-muted-foreground";
  return <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${cls}`}>{plan ?? "none"}</span>;
}

function CreateUserDialog({ onClose }: { onClose: (msg?: string) => void }) {
  const createFn = useServerFn(createUserByAdmin);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [plan, setPlan] = useState<"trial" | "paid" | "expired">("paid");
  const [qbanks, setQbanks] = useState<string[]>(["step2"]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggleQ = (id: string) => setQbanks(qbanks.includes(id) ? qbanks.filter((x) => x !== id) : [...qbanks, id]);

  const submit = async () => {
    setErr(null);
    setSaving(true);
    try {
      const res = await createFn({
        data: { email, password, full_name: fullName, plan, qbank_access: qbanks, is_admin: isAdmin },
      });
      onClose(`Created account for ${res.email}.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Create user account</DialogTitle></DialogHeader>
        <div className="space-y-4">
          {err && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
          )}
          <div>
            <Label className="text-xs">Email</Label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="doctor@example.com" />
          </div>
          <div>
            <Label className="text-xs">Temporary password (min 8 chars)</Label>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          </div>
          <div>
            <Label className="text-xs">Full name (optional)</Label>
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Dr. Name" />
          </div>
          <div>
            <Label className="text-xs">Plan</Label>
            <div className="flex gap-2 mt-1">
              {(["paid", "trial", "expired"] as const).map((p) => (
                <Button key={p} type="button" size="sm" variant={plan === p ? "default" : "outline"} onClick={() => setPlan(p)}>{p}</Button>
              ))}
            </div>
          </div>
          <div>
            <Label className="text-xs">QBank access</Label>
            <div className="space-y-2 mt-1">
              {QBANK_OPTIONS.map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={qbanks.includes(o.id)} onCheckedChange={() => toggleQ(o.id)} /> {o.label}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm border-t pt-3">
            <Checkbox checked={isAdmin} onCheckedChange={(v) => setIsAdmin(!!v)} /> Grant admin role
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose()}>Cancel</Button>
          <Button onClick={submit} disabled={saving || !email.trim() || password.length < 8}>
            {saving ? "Creating…" : "Create user"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditUserDialog({ user, onClose }: { user: AdminUserRow; onClose: (msg?: string) => void }) {
  const updateFn = useServerFn(updateEntitlement);
  const roleFn = useServerFn(setAdminRole);
  const [plan, setPlan] = useState<"trial"|"paid"|"expired">((user.plan as any) ?? "trial");
  const [trialEnds, setTrialEnds] = useState(user.trial_ends_at?.slice(0,10) ?? "");
  const [paidUntil, setPaidUntil] = useState(user.paid_until?.slice(0,10) ?? "");
  const [qbanks, setQbanks] = useState<string[]>(user.qbank_access);
  const [isAdmin, setIsAdmin] = useState(user.is_admin);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggleQ = (id: string) => setQbanks(qbanks.includes(id) ? qbanks.filter(x=>x!==id) : [...qbanks, id]);

  const save = async () => {
    setErr(null);
    setSaving(true);
    try {
      await updateFn({ data: {
        userId: user.id, plan,
        trial_ends_at: trialEnds ? new Date(trialEnds).toISOString() : null,
        paid_until: paidUntil ? new Date(paidUntil).toISOString() : null,
        qbank_access: qbanks,
      }});
      if (isAdmin !== user.is_admin) {
        await roleFn({ data: { userId: user.id, admin: isAdmin } });
      }
      onClose(`Updated ${user.email ?? "user"}.`);
    } catch (e) { setErr((e as Error).message); }
    finally { setSaving(false); }
  };

  const extend = (days: number) => {
    const base = new Date();
    base.setDate(base.getDate() + days);
    const iso = base.toISOString().slice(0,10);
    if (plan === "paid") setPaidUntil(iso); else setTrialEnds(iso);
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Edit {user.email}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          {err && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
          )}
          <div>
            <Label>Plan</Label>
            <div className="flex gap-2 mt-1">
              {(["trial","paid","expired"] as const).map(p=>(
                <Button key={p} type="button" size="sm" variant={plan===p?"default":"outline"} onClick={()=>setPlan(p)}>{p}</Button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Trial ends</Label><Input type="date" value={trialEnds} onChange={(e)=>setTrialEnds(e.target.value)} /></div>
            <div><Label className="text-xs">Paid until</Label><Input type="date" value={paidUntil} onChange={(e)=>setPaidUntil(e.target.value)} /></div>
          </div>
          <div className="flex flex-wrap gap-1">
            {[7,30,90,180,365].map(d=>(
              <Button key={d} type="button" size="sm" variant="outline" onClick={()=>extend(d)}>+{d}d</Button>
            ))}
          </div>
          <div>
            <Label>QBank access</Label>
            <div className="space-y-2 mt-1">
              {QBANK_OPTIONS.map(o=>(
                <label key={o.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={qbanks.includes(o.id)} onCheckedChange={()=>toggleQ(o.id)} /> {o.label}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm border-t pt-3">
            <Checkbox checked={isAdmin} onCheckedChange={(v)=>setIsAdmin(!!v)} /> Grant admin role
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose()}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving?"Saving…":"Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- Feedback ----------------
function FeedbackTab() {
  const qc = useQueryClient();
  const listFn = useServerFn(listFeedback);
  const delFn = useServerFn(deleteFeedback);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ["admin-feedback"], queryFn: () => listFn({ data: {} }) });
  const delM = useMutation({
    mutationFn: (id: string) => delFn({ data: { id } }),
    onSuccess: () => { setStatus({ kind: "ok", text: "Feedback deleted." }); qc.invalidateQueries({ queryKey: ["admin-feedback"] }); },
    onError: (e: Error) => setStatus({ kind: "err", text: e.message }),
  });
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><MessageSquare className="h-5 w-5" /> Feedback</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {status && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              status.kind === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-destructive/30 bg-destructive/10 text-destructive"
            }`}
          >
            <span>{status.text}</span>
            <button type="button" onClick={() => setStatus(null)} className="underline">Dismiss</button>
          </div>
        )}
        {isLoading ? <div className="text-sm text-muted-foreground py-8 text-center">Loading…</div> : (
          <div className="space-y-3">
            {(data?.rows ?? []).map(f=>(
              <div key={f.id} className="border rounded-md p-3 space-y-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <div className="flex gap-2 items-center">
                    <span className="font-mono">{f.email ?? f.user_id.slice(0,8)}</span>
                    {f.is_technical && <span className="px-1.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">technical</span>}
                    {f.qbank_id && <span>QB {f.qbank_id}</span>}
                    {f.question_id && <span>Q #{f.question_id}</span>}
                    <span>{new Date(f.created_at).toLocaleString()}</span>
                  </div>
                  <Button size="sm" variant="ghost" onClick={()=>{if(confirm("Delete this feedback?")) delM.mutate(f.id);}}>
                    <Trash2 className="h-3 w-3 text-destructive" />
                  </Button>
                </div>
                <p className="text-sm whitespace-pre-wrap">{f.message}</p>
              </div>
            ))}
            {!data?.rows.length && <div className="text-center text-muted-foreground py-8 text-sm">No feedback yet.</div>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}




// ---------------- misc ----------------
function Kpi({ icon: Icon, label, value, sub, tone }: {
  icon: React.ComponentType<{ className?: string }>;
  label: string; value: string | number; sub?: string; tone?: "amber"|"green"|"red";
}) {
  const t = tone==="amber"?"text-amber-500":tone==="green"?"text-emerald-500":tone==="red"?"text-red-500":"text-foreground";
  return (
    <Card><CardContent className="p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">{label}</span>
        <Icon className={`h-4 w-4 ${t}`} />
      </div>
      <div className={`mt-2 text-2xl font-bold ${t}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
    </CardContent></Card>
  );
}
