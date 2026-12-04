import { useEffect, useRef, useState } from "react";
import { Sparkles, Check, Copy, ExternalLink, ChevronDown } from "lucide-react";
import {
  buildQuestionClaudePrompt,
  copyText,
  sendToClaude,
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
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const flash = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 2600);
  };

  const runPreset = async (preset: QuestionPreset, copyOnly = false) => {
    const prompt = buildQuestionClaudePrompt(question, preset);
    setOpen(false);
    if (copyOnly) {
      await copyText(prompt);
      flash("Copied for Claude");
      return;
    }
    const res = await sendToClaude(prompt);
    flash(res.prefilled ? "Opened in Claude" : "Copied — press Cmd+V in Claude");
  };

  const presets: Array<{ id: QuestionPreset; label: string; hint: string; show: boolean }> = [
    {
      id: "two-options",
      label: question.revealed ? "Differentiate top 2 options" : "Stuck between 2 options (no spoiler)",
      hint: question.revealed ? "Exact clinical clue separating the closest choices" : "Gives discriminating clues without spoiling",
      show: true,
    },
    {
      id: "tested",
      label: "What is being tested?",
      hint: "Core USMLE concept + classic triggers",
      show: true,
    },
    {
      id: "summarize",
      label: "30-second explanation summary",
      hint: "3-bullet takeaway + 1-line rule-outs",
      show: question.revealed,
    },
    {
      id: "why-wrong",
      label: "Why was my choice wrong?",
      hint: "Pinpoints the trap & clinical rule-out",
      show: question.revealed && Boolean(question.selectedLetter) && question.selectedLetter !== question.correctLetter,
    },
    {
      id: "notes",
      label: "Make high-yield note & flashcard",
      hint: "Anki Q/A card + 3-bullet review note",
      show: question.revealed,
    },
  ];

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
        <div className="absolute right-0 mt-1.5 z-50 w-72 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
          <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Open in Claude.ai
          </div>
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
