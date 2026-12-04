import { useEffect, useRef, useState } from "react";
import { Sparkles, Check, Copy, ExternalLink, ChevronDown, Link2, Send } from "lucide-react";
import {
  buildQuestionClaudePrompt,
  copyText,
  getClaudeProjectUrl,
  sendToClaude,
  setClaudeProjectUrl,
  type QuestionExportInput,
  type QuestionPreset,
} from "@/lib/ai-study-export";
import { cn } from "@/lib/utils";

export function AskClaudeQuestionMenu({
  question,
  compact = false,
}: {
  question: QuestionExportInput;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [editingProject, setEditingProject] = useState(false);
  const [projectUrl, setProjectUrl] = useState(() => getClaudeProjectUrl());
  const [customPrompt, setCustomPrompt] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setProjectUrl(getClaudeProjectUrl());
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setEditingProject(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const flash = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 2800);
  };

  const runPreset = (preset: QuestionPreset, copyOnly = false, customText?: string) => {
    const prompt = buildQuestionClaudePrompt(question, preset, customText);
    setOpen(false);
    if (customText) setCustomPrompt("");
    if (copyOnly) {
      void copyText(prompt);
      flash("Copied for Claude");
      return;
    }
    const res = sendToClaude(prompt);
    if (res.isProject) flash("Copied — paste in Claude");
    else flash(res.prefilled ? "Opened in Claude" : "Copied — paste in Claude");
  };

  const saveProject = () => {
    const saved = setClaudeProjectUrl(projectUrl);
    setProjectUrl(saved);
    setEditingProject(false);
    flash(saved ? "Claude Project linked" : "Project link cleared");
  };

  const presets: Array<{ id: QuestionPreset; label: string; hint: string; show: boolean }> = [
    {
      id: "summarize",
      label: "30-second explanation summary",
      hint: "3-bullet takeaway + 1-line rule-outs",
      show: true,
    },
    {
      id: "tested",
      label: "What is being tested?",
      hint: "Core USMLE concept + classic triggers",
      show: true,
    },
    {
      id: "why-wrong",
      label: "Why was my choice wrong?",
      hint: "Pinpoints the trap & clinical rule-out",
      show: Boolean(question.selectedLetter) && question.selectedLetter !== question.correctLetter,
    },
    {
      id: "two-options",
      label: "Differentiate top 2 options",
      hint: "Exact clinical clue separating the closest choices",
      show: true,
    },
    {
      id: "notes",
      label: "Make high-yield note & flashcard",
      hint: "Anki Q/A card + 3-bullet review note",
      show: true,
    },
  ];

  const hasProject = Boolean(projectUrl && /^https:\/\/claude\.ai\//i.test(projectUrl));

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 transition-colors font-semibold",
          compact ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-xs sm:text-sm",
        )}
      >
        {feedback ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{feedback}</span>
          </>
        ) : (
          <>
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>Ask Claude</span>
            <ChevronDown className={cn("h-3 w-3 opacity-75 transition-transform", open && "rotate-180")} />
          </>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-1.5 z-50 w-76 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {hasProject ? "Your Claude Project" : "Open in Claude.ai"}
            </span>
            <button
              type="button"
              onClick={() => setEditingProject((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
            >
              <Link2 className="h-3 w-3" />
              {hasProject ? "Change link" : "Link Project"}
            </button>
          </div>

          {editingProject && (
            <div className="mx-1.5 mb-2 rounded-lg border border-border bg-muted/40 p-2 space-y-1.5">
              <div className="text-[11px] text-muted-foreground">
                Paste your Claude Project URL (e.g. <code>https://claude.ai/project/...</code>):
              </div>
              <input
                type="url"
                value={projectUrl}
                onChange={(e) => setProjectUrl(e.target.value)}
                placeholder="https://claude.ai/project/..."
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingProject(false)}
                  className="px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveProject}
                  className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  Save
                </button>
              </div>
            </div>
          )}

          {presets
            .filter((p) => p.show)
            .map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => runPreset(p.id, false)}
                className="flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">{p.label}</div>
                  <div className="text-[11px] text-muted-foreground">{p.hint}</div>
                </div>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 mt-0.5 text-muted-foreground" />
              </button>
            ))}
          <div className="my-1 border-t border-border" />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!customPrompt.trim()) return;
              runPreset("raw", false, customPrompt.trim());
            }}
            className="px-1.5 py-1 space-y-1.5"
          >
            <div className="text-[11px] font-semibold text-muted-foreground px-1">
              Custom prompt
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder="Ask anything about this question…"
                className="flex-1 min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              <button
                type="submit"
                disabled={!customPrompt.trim()}
                title="Send custom prompt to Claude"
                className="inline-flex items-center justify-center rounded-md bg-primary p-1.5 text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            onClick={() => runPreset("raw", true)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <Copy className="h-3.5 w-3.5 shrink-0" />
            <span>Copy clean Q&amp;A text only</span>
          </button>
        </div>
      )}
    </div>
  );
}
