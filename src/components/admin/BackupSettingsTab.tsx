import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Download, Sparkles, Lock, Settings2 } from "lucide-react";
import { exportMyStudyBackup } from "@/lib/admin.functions";
import { getClaudeProjectUrl, setClaudeProjectUrl } from "@/lib/ai-study-export";
import { AdminStatusBanner, type AdminStatus } from "./AdminStatusBanner";

const AI_PRESETS = [
  { label: "Claude (My Study Chat)", url: "https://claude.ai/chat/bcecfb0b-ee1b-430f-8467-3e64a9fed8c1" },
  { label: "Claude New Chat", url: "https://claude.ai/new" },
  { label: "ChatGPT", url: "https://chatgpt.com" },
  { label: "Gemini", url: "https://gemini.google.com/app" },
  { label: "Perplexity", url: "https://www.perplexity.ai" },
];

export function BackupSettingsTab() {
  const backupFn = useServerFn(exportMyStudyBackup);
  const [aiUrl, setAiUrl] = useState(() => getClaudeProjectUrl());
  const [exporting, setExporting] = useState(false);
  const [lastBackupCounts, setLastBackupCounts] = useState<Record<string, number> | null>(null);
  const [status, setStatus] = useState<AdminStatus>(null);

  const saveAiUrl = () => {
    const cleaned = aiUrl.trim();
    if (cleaned && !/^https:\/\//i.test(cleaned)) {
      setStatus({ kind: "err", text: "AI URL must start with https://" });
      return;
    }
    const saved = setClaudeProjectUrl(cleaned);
    setAiUrl(saved);
    setStatus({ kind: "ok", text: `Saved default AI study tool URL: ${saved}` });
  };

  const downloadBackup = async () => {
    setExporting(true);
    setStatus(null);
    try {
      const payload = await backupFn();
      setLastBackupCounts(payload.counts);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `stepfighter-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus({
        kind: "ok",
        text: `Downloaded backup (${payload.counts.attempts} attempts, ${payload.counts.tests} tests, ${payload.counts.bookmarks} bookmarks, ${payload.counts.flashcards} flashcards).`,
      });
    } catch (e) {
      setStatus({ kind: "err", text: (e as Error).message });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <AdminStatusBanner status={status} onDismiss={() => setStatus(null)} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Download className="h-5 w-5" /> Personal Study Data Backup
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Export a complete JSON snapshot of your personal study progress — tests, attempts, bookmarks,
            question notes, highlights, flashcards, and medical library highlights.
          </p>
          <Button onClick={downloadBackup} disabled={exporting}>
            <Download className="h-4 w-4 mr-2" />
            {exporting ? "Preparing backup…" : "Download Full JSON Backup"}
          </Button>
          {lastBackupCounts && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
              {Object.entries(lastBackupCounts).map(([k, v]) => (
                <div key={k} className="rounded-md border px-3 py-2 text-xs">
                  <div className="text-muted-foreground capitalize">{k}</div>
                  <div className="text-base font-bold mt-0.5">{v.toLocaleString()}</div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-5 w-5" /> AI Study Tool Target
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Choose which AI assistant opens when you use <strong>Ask Claude / Send to AI</strong> in tests,
            results, or performance reports. Works with Claude, ChatGPT, Gemini, Perplexity, or any custom chat link.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {AI_PRESETS.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="sm"
                variant={aiUrl === p.url ? "default" : "outline"}
                onClick={() => {
                  const saved = setClaudeProjectUrl(p.url);
                  setAiUrl(saved);
                  setStatus({ kind: "ok", text: `Switched AI target to ${p.label}.` });
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 items-end pt-1">
            <div className="flex-1 min-w-[260px]">
              <Label className="text-xs">Custom AI Chat URL (https://…)</Label>
              <Input value={aiUrl} onChange={(e) => setAiUrl(e.target.value)} placeholder="https://claude.ai/..." />
            </div>
            <Button type="button" onClick={saveAiUrl}>Save URL</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Lock className="h-5 w-5" /> Security & Access Mode
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-muted-foreground">Public registration (/auth)</span>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              Disabled (Private / Invite-only)
            </span>
          </div>
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-muted-foreground">Self-service account deletion</span>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              Disabled
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Account creation</span>
            <span className="inline-flex items-center gap-1 text-xs font-medium">
              <Settings2 className="h-3.5 w-3.5" /> Admin → Users → Create user
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
