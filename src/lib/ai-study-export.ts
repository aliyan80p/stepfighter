/**
 * Client-side helpers to format Medical QBank questions, completed blocks, and
 * performance profiles into clean Markdown prompts for Claude.ai (or any AI tutor).
 */

export type QuestionPreset = "two-options" | "tested" | "summarize" | "why-wrong" | "notes" | "raw";

export type QuestionExportInput = {
  id: number;
  stemHtml: string;
  explanationHtml?: string | null;
  answers: Array<{ letter: string; textHtml: string; isCorrect?: boolean; isSelected?: boolean }>;
  subject?: string | null;
  system?: string | null;
  topic?: string | null;
  revealed: boolean;
  selectedLetter?: string | null;
  correctLetter?: string | null;
};

/** Convert question/explanation HTML into clean, readable plain text / Markdown. */
export function htmlToCleanText(html: string | null | undefined): string {
  if (!html) return "";
  let s = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/h[1-6]>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<t[dh][^>]*>/gi, " | ")
    .replace(/<img[^>]*alt=["']([^"']+)["'][^>]*>/gi, " [Image: $1] ")
    .replace(/<img[^>]*>/gi, " [Image] ")
    .replace(/<[^>]+>/g, "");

  // Decode common HTML entities
  if (typeof document !== "undefined") {
    const el = document.createElement("textarea");
    el.innerHTML = s;
    s = el.value;
  } else {
    s = s
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  return s
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildQuestionClaudePrompt(
  input: QuestionExportInput,
  preset: QuestionPreset,
  customInstruction?: string,
): string {
  const metaParts = [
    `Question ID: ${input.id}`,
    input.subject ? `Subject: ${input.subject}` : null,
    input.system ? `System: ${input.system}` : null,
    input.topic ? `Topic: ${input.topic}` : null,
  ].filter(Boolean);

  const stem = htmlToCleanText(input.stemHtml);
  const choices = input.answers
    .map((a) => `${a.letter}. ${htmlToCleanText(a.textHtml)}`)
    .join("\n");

  const includeSolution = input.revealed && preset !== "two-options";
  const explanation = includeSolution ? htmlToCleanText(input.explanationHtml) : "";

  const headerMap: Record<QuestionPreset, string> = {
    "two-options": input.revealed
      ? "I was stuck between two options on this USMLE Step 2 CK question. Teach me the exact discriminating clinical clues in the vignette that separate the correct answer from the closest distractor, and give me a quick rule of thumb for next time."
      : "I am solving this USMLE Step 2 CK question and I'm stuck between two options. DO NOT spoil the final answer yet — first highlight the key discriminating clues in the vignette and ask me 1–2 guiding questions so I can deduce the right choice myself.",
    tested:
      "Act as a USMLE Step 2 CK tutor. In a crisp, high-yield format tell me: (1) What core concept is being tested here? (2) What are the classic vignette buzzwords/triggers? (3) One-sentence bottom-line takeaway.",
    summarize:
      "Summarize this USMLE Step 2 CK question and explanation so I can review it in 30 seconds:\n- **Core Takeaway (1 line)**\n- **Why the Correct Answer Wins (3 tight bullets)**\n- **Quick Rule-Out for Each Wrong Option (1 line each)**",
    "why-wrong": `I chose option ${input.selectedLetter || "?"} instead of the correct answer (${input.correctLetter || "?"}). Explain specifically why my choice was a trap, what clinical clue in the vignette rules it out, and how to avoid this mistake on Step 2 CK.`,
    notes:
      "Turn this USMLE Step 2 CK question into: (1) One high-yield Anki-style Front/Back flashcard, and (2) A 3-bullet rapid-review note I can save to my study sheet.",
    raw: "Here is a USMLE Step 2 CK question I am reviewing. Stand by for my questions.",
  };

  const lead = customInstruction?.trim() || headerMap[preset];

  const sections: string[] = [
    lead,
    "",
    `---`,
    metaParts.join(" | "),
    "",
    `### Question`,
    stem,
    "",
    `### Answer Choices`,
    choices,
  ];

  if (input.selectedLetter) {
    sections.push("", `**My Selected Answer:** ${input.selectedLetter}`);
  }
  if (includeSolution) {
    if (input.correctLetter) sections.push(`**Correct Answer:** ${input.correctLetter}`);
    if (explanation) {
      sections.push("", `### Explanation`, explanation);
    }
  }

  return sections.join("\n");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

const CLAUDE_PROJECT_URL_KEY = "sf:claude:projectUrl:v1";
const DEFAULT_CLAUDE_PROJECT_URL = "https://claude.ai/chat/bcecfb0b-ee1b-430f-8467-3e64a9fed8c1";

/**
 * Copy a clinical image (X-ray, EKG, histology, etc.) to the system clipboard as PNG
 * so it can be pasted directly into Claude.ai with Cmd+V / Ctrl+V.
 */
export async function copyImageToClipboard(src: string): Promise<boolean> {
  if (typeof window === "undefined" || typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    return false;
  }
  try {
    const res = await fetch(src, { credentials: "same-origin" });
    if (!res.ok) return false;
    const rawBlob = await res.blob();
    let pngBlob: Blob = rawBlob;
    if (rawBlob.type !== "image/png") {
      const bitmap = await createImageBitmap(rawBlob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!converted) return false;
      pngBlob = converted;
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

export function getClaudeProjectUrl(): string {
  if (typeof window === "undefined") return DEFAULT_CLAUDE_PROJECT_URL;
  try {
    const saved = window.localStorage.getItem(CLAUDE_PROJECT_URL_KEY);
    return saved !== null ? saved : DEFAULT_CLAUDE_PROJECT_URL;
  } catch {
    return DEFAULT_CLAUDE_PROJECT_URL;
  }
}

export function setClaudeProjectUrl(url: string): string {
  const clean = url.trim();
  if (typeof window !== "undefined") {
    try {
      if (clean) window.localStorage.setItem(CLAUDE_PROJECT_URL_KEY, clean);
      else window.localStorage.removeItem(CLAUDE_PROJECT_URL_KEY);
    } catch {}
  }
  return clean;
}

export function openClaudeTarget(): { isProject: boolean } {
  const projectUrl = getClaudeProjectUrl();
  if (projectUrl && /^https:\/\//i.test(projectUrl)) {
    window.open(projectUrl, "_blank", "noopener,noreferrer");
    return { isProject: true };
  }
  window.open("https://claude.ai/new", "_blank", "noopener,noreferrer");
  return { isProject: false };
}

/**
 * Copy prompt to clipboard AND open your saved AI URL synchronously (Claude, ChatGPT,
 * Gemini, etc.) so iPad/iOS Safari never blocks the new tab or app Universal Link.
 */
export function sendToClaude(prompt: string): { prefilled: boolean; isProject: boolean } {
  void copyText(prompt);
  const projectUrl = getClaudeProjectUrl();
  if (projectUrl && /^https:\/\//i.test(projectUrl)) {
    window.open(projectUrl, "_blank", "noopener,noreferrer");
    return { prefilled: false, isProject: true };
  }
  const encoded = encodeURIComponent(prompt);
  if (encoded.length <= 3200) {
    window.open(`https://claude.ai/new?q=${encoded}`, "_blank", "noopener,noreferrer");
    return { prefilled: true, isProject: false };
  }
  window.open("https://claude.ai/new", "_blank", "noopener,noreferrer");
  return { prefilled: false, isProject: false };
}

export function downloadMarkdown(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Build a complete Markdown study pack for a completed block/test to upload to Claude.ai. */
export function buildBlockMarkdown(
  data: any,
  filter: "missed" | "smart" | "all",
): { filename: string; content: string; includedCount: number } {
  const test = data.test ?? {};
  const testName = (test.name || `Test #${test.id}`).trim();
  const attemptsByQ: Record<number, any> = { ...(data.attemptsByQ ?? {}) };
  for (const a of data.attempts ?? []) attemptsByQ[a.question_id] = a;
  const answersByQ: Record<number, any[]> = data.answersByQ ?? {};
  const subjects: Record<number, string> = data.subjectMap ?? data.subjects ?? {};
  const systems: Record<number, string> = data.systemMap ?? data.systems ?? {};
  const questions: any[] = data.questions ?? [];

  let correctCount = 0;
  let wrongCount = 0;
  let omittedCount = 0;

  const MISTAKE_LABELS: Record<string, string> = {
    knowledge_gap: "Knowledge Gap",
    misread: "Misread Question",
    second_guessed: "Second-Guessed",
    time_pressure: "Time Pressure",
  };

  const enriched = questions.map((q, idx) => {
    const att = attemptsByQ[q.id];
    const ansList = (answersByQ[q.id] ?? []).slice().sort((a: any, b: any) => (a.answer_index ?? 0) - (b.answer_index ?? 0));
    const status = !att || att.selected_answer == null ? "omitted" : att.is_correct ? "correct" : "wrong";
    if (status === "correct") correctCount++;
    else if (status === "wrong") wrongCount++;
    else omittedCount++;

    const selIdx = att?.selected_answer;
    const corrIdx = q.correct_answer;
    const letterFor = (val: any) => {
      if (val == null) return null;
      const numVal = Number(val);
      const exactPos = ansList.findIndex((a: any) => a.answer_index === val || a.answer_index === numVal || String(a.answer_index) === String(val));
      if (exactPos >= 0) return String.fromCharCode(65 + exactPos);
      if (Number.isFinite(numVal) && numVal >= 1 && numVal <= ansList.length) return String.fromCharCode(65 + numVal - 1);
      if (Number.isFinite(numVal) && numVal >= 0 && numVal < 26) return String.fromCharCode(65 + numVal);
      return String(val);
    };

    const rawTitle = String(q.title ?? "").trim();
    const qDash = rawTitle.match(/^Question\s*-\s*(\d+)$/i);
    const displayId = qDash ? Number(qDash[1]) : q.id;
    const cleanTopic = qDash ? "" : rawTitle;
    const rawReason = att?.mistake_reason
      ? String(att.mistake_reason).replace(/^overtime_solved:?/, "")
      : "";
    const mistakeReason = rawReason ? (MISTAKE_LABELS[rawReason] ?? rawReason) : null;

    return {
      num: idx + 1,
      q,
      displayId,
      status,
      ansList,
      selectedLetter: letterFor(selIdx),
      correctLetter: letterFor(corrIdx),
      timeSec: typeof att?.time_seconds === "number" && att.time_seconds > 0 ? Math.round(att.time_seconds) : null,
      mistakeReason,
      subject: (q.subject_id != null && subjects[q.subject_id]) || "—",
      system: (q.system_id != null && systems[q.system_id]) || "—",
      topic: cleanTopic,
    };
  });

  const selectedItems = filter === "missed"
    ? enriched.filter((x) => x.status !== "correct")
    : enriched;

  const total = questions.length;
  const pct = total ? Math.round((correctCount / total) * 100) : 0;
  const wrongNums = enriched.filter((x) => x.status === "wrong").map((x) => `Q${x.num}(${x.displayId})`);
  const omittedNums = enriched.filter((x) => x.status === "omitted").map((x) => `Q${x.num}(${x.displayId})`);

  const csvCell = (v: string | number | null | undefined) => String(v ?? "-").replace(/[\r\n,]+/g, " ").trim() || "-";

  const scopeLabel =
    filter === "missed"
      ? "Missed & Omitted"
      : filter === "smart"
        ? "Smart Full Block (Full detail on Missed/Omitted, compact on Correct)"
        : "Full Block";

  const lines: string[] = [
    `# USMLE Block — ${testName}`,
    `ID:${test.id} | Score:${correctCount}/${total} (${pct}%) | Wrong:${wrongCount} | Omitted:${omittedCount} | Scope:${scopeLabel}`,
    ...(wrongNums.length ? [`Wrong QIDs: ${wrongNums.join(", ")}`] : []),
    ...(omittedNums.length ? [`Omitted QIDs: ${omittedNums.join(", ")}`] : []),
    ``,
    `## Index [#,QID,Status,My,Ans,Sec,Subject,System,Topic,MistakeTag]`,
    ...enriched.map((x) =>
      [
        x.num,
        x.displayId,
        x.status === "correct" ? "OK" : x.status === "wrong" ? "WRONG" : "OMIT",
        x.selectedLetter ?? "-",
        x.correctLetter ?? "-",
        x.timeSec ?? "-",
        csvCell(x.subject),
        csvCell(x.system),
        csvCell(x.topic || "-"),
        csvCell(x.mistakeReason || "-"),
      ].join(","),
    ),
    ``,
    `---`,
    ``,
  ];

  for (const item of selectedItems) {
    const tag = item.status === "correct" ? "OK" : item.status === "wrong" ? "WRONG" : "OMIT";
    if (filter === "smart" && item.status === "correct") {
      // Smart mode for Correct Qs: vignette + all choices + core correct-answer explanation (skipping wrong-choice distractors) + Key Learning Point / Educational Objective
      const cleanExp = item.q.explanation ? htmlToCleanText(item.q.explanation) : "";
      let coreExp = "";
      let keyPoint = "";
      let keyLabel = "Educational Objective";
      if (cleanExp) {
        // 1. Extract AMBOSS "Key learning point:" or UWorld "Educational objective:" paragraph
        const objMatch = cleanExp.match(
          /(Educational\s+objective|Learning\s+objective|Take[- ]home\s+message|Key\s+(?:learning\s+)?point)\s*:?\s*([\s\S]+?)(?=\n\n|\n\s*(?:References?|Copyright|\[\s*[A-H]\s*\]|\[Image)|$)/i,
        );
        if (objMatch?.[2]) {
          keyLabel = /key\s+(?:learning\s+)?point/i.test(objMatch[1])
            ? "Key Learning Point"
            : "Educational Objective";
          keyPoint = objMatch[2]
            .replace(/\[Image(?::[^\]]*)?\]/g, "")
            .trim()
            .replace(/\s*\n\s*/g, " ");
        }

        // 2. Extract core explanation: stop before AMBOSS "Key learning point:" / "[ B ] [ 6% ]" or UWorld "(Choice A)" / "Educational objective:"
        const splitBeforeWrong =
          cleanExp.split(
            /(?:\n\s*(?:\[\s*[A-H]\s*\]\s*\[\s*\d+%?\s*\]|\(?Choices?\s+[A-H]\b|Incorrect\s+(?:answers|choices)|Key\s+(?:learning\s+)?point\b|Educational\s+objective\b|Learning\s+objective\b|Take[- ]home\s+message\b|References?\b))/i,
          )[0] ?? "";
        coreExp = splitBeforeWrong
          .replace(/(?:\n\s*\[Image(?::[^\]]*)?\]\s*)+$/g, "")
          .trim();
        if (coreExp.length > 1400) coreExp = `${coreExp.slice(0, 1397).trimEnd()}…`;
      }
      lines.push(
        `## Q${item.num} | ID:${item.displayId} | OK | Ans:${item.correctLetter ?? "-"}${item.timeSec != null ? ` | ${item.timeSec}s` : ""} | ${item.subject} / ${item.system}${item.topic ? ` / ${item.topic}` : ""}`,
      );
      lines.push(htmlToCleanText(item.q.question), ``);
      item.ansList.forEach((a: any, i: number) => {
        const L = String.fromCharCode(65 + i);
        const suffix = L === item.correctLetter ? " [✓]" : "";
        lines.push(`${L}. ${htmlToCleanText(a.answer_text)}${suffix}`);
      });
      if (coreExp) {
        lines.push(``, `**Explanation (Correct Answer):** ${coreExp}`);
      }
      if (keyPoint) {
        lines.push(`**${keyLabel}:** ${keyPoint}`);
      }
      lines.push(``, `---`, ``);
      continue;
    }

    lines.push(
      `## Q${item.num} | ID:${item.displayId} | ${tag} | My:${item.selectedLetter ?? "Omit"} | Ans:${item.correctLetter ?? "-"}${item.timeSec != null ? ` | ${item.timeSec}s` : ""}${item.mistakeReason ? ` | Tag:${item.mistakeReason}` : ""}`,
    );
    lines.push(`${item.subject} / ${item.system}${item.topic ? ` / ${item.topic}` : ""}`);
    lines.push(``, htmlToCleanText(item.q.question), ``);
    item.ansList.forEach((a: any, i: number) => {
      const L = String.fromCharCode(65 + i);
      const markers: string[] = [];
      if (L === item.correctLetter) markers.push("✓");
      if (L === item.selectedLetter) markers.push("MY");
      const suffix = markers.length ? ` [${markers.join(",")}]` : "";
      lines.push(`${L}. ${htmlToCleanText(a.answer_text)}${suffix}`);
    });
    if (item.q.explanation) {
      lines.push(``, `### Explanation`, htmlToCleanText(item.q.explanation));
    }
    lines.push(``, `---`, ``);
  }

  const slug = testName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `test-${test.id}`;
  const scopeSlug = filter === "missed" ? "missed" : filter === "smart" ? "smart" : "full";
  const filename = `${slug}-${scopeSlug}-claude.md`;
  return { filename, content: lines.join("\n"), includedCount: selectedItems.length };
}

/** Build a Weakness Profile Markdown report from Overall Performance stats for Claude.ai. */
export function buildWeaknessProfileMarkdown(
  stats: any,
  qbankName: string,
  filterLabel: string,
): { filename: string; content: string } {
  const totalQ = stats?.totalQuestions ?? 0;
  const used = stats?.used ?? 0;
  const correct = stats?.correct ?? 0;
  const incorrect = stats?.incorrect ?? 0;
  const acc = used ? Math.round((correct / used) * 100) : 0;
  const changes = stats?.answerChanges ?? {};
  const bySubject: Array<{ name: string; correct: number; total: number }> = stats?.bySubject ?? [];
  const bySystem: Array<{ name: string; correct: number; total: number }> = stats?.bySystem ?? [];

  const weakestSubjects = [...bySubject]
    .filter((s) => s.total > 0)
    .map((s) => ({ ...s, pct: Math.round((s.correct / s.total) * 100) }))
    .sort((a, b) => a.pct - b.pct);

  const weakestSystems = [...bySystem]
    .filter((s) => s.total > 0)
    .map((s) => ({ ...s, pct: Math.round((s.correct / s.total) * 100) }))
    .sort((a, b) => a.pct - b.pct);

  const lines: string[] = [
    `# Medical QBank Weakness Profile — ${qbankName} (${filterLabel})`,
    ``,
    `> **Suggested prompt to paste into Claude:**`,
    `> "Here is my current USMLE ${qbankName} performance profile. Diagnose my biggest score-limiting weaknesses, tell me whether my answer-changing habits are helping or hurting me, and build a focused 7-day targeted study plan prioritizing my lowest-performing high-yield systems and subjects."`,
    ``,
    `## Overall Metrics`,
    `- **QBank Completion:** ${used.toLocaleString()} / ${totalQ.toLocaleString()} (${totalQ ? Math.round((used / totalQ) * 100) : 0}%)`,
    `- **Overall Accuracy:** ${acc}% (${correct.toLocaleString()} correct, ${incorrect.toLocaleString()} incorrect)`,
    `- **Answer Changes:** Correct→Incorrect: ${changes.cToI ?? 0} | Incorrect→Correct: ${changes.iToC ?? 0} | Incorrect→Incorrect: ${changes.iToI ?? 0}`,
    ``,
    `## Subjects (Weakest to Strongest)`,
    ...(weakestSubjects.length
      ? weakestSubjects.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No subject data yet."]),
    ``,
    `## Systems (Weakest to Strongest)`,
    ...(weakestSystems.length
      ? weakestSystems.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No system data yet."]),
    ``,
  ];

  const slug = qbankName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return { filename: `${slug}-weakness-profile-claude.md`, content: lines.join("\n") };
}

export type FullProgressSnapshot = {
  totalQuestions: number;
  attemptedUnique: number;
  correctUnique: number;
  incorrectUnique: number;
  accuracyPct: number;
  timing?: {
    avgCorrectSec: number | null;
    avgIncorrectSec: number | null;
    fastMisses: number;
    slowMisses: number;
  };
  answerChanges?: { cToI: number; iToC: number; iToI: number };
  selfAssessments?: Array<{ source: string; correct: number; total: number; pct: number }>;
  weakestSubjects: Array<{ name: string; correct: number; total: number; pct: number }>;
  weakestSystems: Array<{ name: string; correct: number; total: number; pct: number }>;
  weakestTopics: Array<{ name: string; correct: number; total: number; pct: number }>;
  recentTests: Array<{ id: number; name: string; date: string; correct: number; total: number; pct: number }>;
  recentMissed: Array<{ id: number; subject: string; system: string; topic: string; timeSec?: number | null }>;
};

export type FullProgressExtra = {
  drills?: {
    repeatMissesCount: number;
    highYieldMissedCount: number;
    timeTrapsCount: number;
    mistakeBreakdown?: {
      totalTagged: number;
      counts: Record<string, number>;
    };
  } | null;
};

export function buildFullProgressMarkdown(
  p: FullProgressSnapshot,
  qbankName: string,
  scopeLabel?: string,
  extra?: FullProgressExtra,
): string {
  const completionPct = p.totalQuestions ? Math.round((p.attemptedUnique / p.totalQuestions) * 100) : 0;
  const t = p.timing;
  const ch = p.answerChanges;
  const sas = p.selfAssessments ?? [];
  const scopeTag = scopeLabel ? `${qbankName} — ${scopeLabel}` : `${qbankName} (All QBanks, Excludes NBME/UWSA Exams)`;

  // Compute score trajectory (graph summary) from recentTests (which are newest-first)
  const chronoTests = [...(p.recentTests ?? [])].reverse();
  let trendSummary: string | null = null;
  if (chronoTests.length >= 4) {
    const half = Math.floor(chronoTests.length / 2);
    const earlier = chronoTests.slice(0, half);
    const recent = chronoTests.slice(chronoTests.length - half);
    const avg = (arr: typeof chronoTests) => Math.round((arr.reduce((s, r) => s + r.pct, 0) / arr.length) * 10) / 10;
    const eAvg = avg(earlier);
    const rAvg = avg(recent);
    const delta = Math.round((rAvg - eAvg) * 10) / 10;
    const best = Math.max(...chronoTests.map((r) => r.pct));
    const low = Math.min(...chronoTests.map((r) => r.pct));
    trendSummary = `Earlier ${half} blocks avg: **${eAvg}%** → Latest ${half} blocks avg: **${rAvg}%** (**${delta >= 0 ? "+" : ""}${delta}%** ${delta >= 0 ? "improving" : "declining"}) | Range: **${low}% – ${best}%**`;
  }

  const drills = extra?.drills;
  const mb = drills?.mistakeBreakdown;
  const mbLines: string[] = [];
  if (mb && mb.totalTagged > 0) {
    const labels: [string, string][] = [
      ["knowledge_gap", "Knowledge Gap"],
      ["misread", "Misread Question"],
      ["second_guessed", "Second-Guessed"],
      ["time_pressure", "Time Pressure"],
    ];
    for (const [k, label] of labels) {
      const cnt = mb.counts[k] ?? 0;
      const pct = Math.round((cnt / mb.totalTagged) * 100);
      mbLines.push(`- **${label}:** ${cnt} (${pct}%)`);
    }
  }

  const lines: string[] = [
    `# [QBANK LEARNING PROGRESS] ${scopeTag}`,
    ``,
    `> **Coach Instructions:** This is my complete learning data for **${scopeTag}** (NBME/UWSA exam checkpoints are tracked separately). Using my accuracy, score trend graph, weakness pools, mistake tags, timing, answer-change habits, and weakest topics below: (1) diagnose my top error types (Knowledge Gap vs. Misread vs. Second-Guessing vs. Time Traps), (2) rank the top 5 topics/systems to review first for maximum score gain, and (3) build a concrete, focused 7-day study plan.`,
    ``,
    `## Overall Progress`,
    `- **QBank Completion:** ${p.attemptedUnique.toLocaleString()} / ${p.totalQuestions.toLocaleString()} (${completionPct}%)`,
    `- **Overall Accuracy:** ${p.accuracyPct}% (${p.correctUnique.toLocaleString()} correct, ${p.incorrectUnique.toLocaleString()} incorrect)`,
    ...(trendSummary ? [`- **Score Graph Trend:** ${trendSummary}`] : []),
    ...(t
      ? [
          `- **Avg Time per Question:** Correct: ${t.avgCorrectSec != null ? `${t.avgCorrectSec}s` : "—"} | Incorrect: ${t.avgIncorrectSec != null ? `${t.avgIncorrectSec}s` : "—"}`,
          `- **Miss Timing Pattern:** Fast misses (<35s, possible skim/misread): **${t.fastMisses}** | Slow misses (>110s, possible gap/overthinking): **${t.slowMisses}**`,
        ]
      : []),
    ...(ch
      ? [`- **Answer Changes (on retried Qs):** Correct→Incorrect: **${ch.cToI}** | Incorrect→Correct: **${ch.iToC}** | Incorrect→Incorrect: **${ch.iToI}**`]
      : []),
    ``,
    ...(drills
      ? [
          `## Active Weakness Pools (Currently Unresolved)`,
          `- **Repeat Misses (2+× Wrong):** ${drills.repeatMissesCount} questions`,
          `- **High-Yield Missed (≥ 65% Peers Right):** ${drills.highYieldMissedCount} questions`,
          `- **Time-Trap Misses (≥ 90s & Wrong):** ${drills.timeTrapsCount} questions`,
          ``,
        ]
      : []),
    ...(mbLines.length
      ? [
          `## Self-Tagged Mistake Reasons (${mb!.totalTagged} tagged misses)`,
          ...mbLines,
          ``,
        ]
      : []),
    ...(sas.length
      ? [
          `## Self-Assessment Scores (NBME / UWSA)`,
          ...sas.map((s) => `- **${s.source}:** ${s.pct}% (${s.correct}/${s.total})`),
          ``,
        ]
      : []),
    `## Weakest Subjects (Lowest → Highest)`,
    ...(p.weakestSubjects.length
      ? p.weakestSubjects.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No subject data yet."]),
    ``,
    `## Weakest Systems (Lowest → Highest)`,
    ...(p.weakestSystems.length
      ? p.weakestSystems.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No system data yet."]),
    ``,
    `## Weakest Specific Topics (Top 30 to Review)`,
    ...(p.weakestTopics.length
      ? p.weakestTopics.map((tp) => `- **${tp.name}:** ${tp.pct}% (${tp.correct}/${tp.total} — ${tp.total - tp.correct} missed)`)
      : ["- No topic-level data yet."]),
    ``,
    `## Recent Completed Blocks (Latest 20)`,
    ...(p.recentTests.length
      ? p.recentTests.map((rt) => `- **${rt.date}** — ${rt.name} (#${rt.id}): **${rt.pct}%** (${rt.correct}/${rt.total})`)
      : ["- No completed blocks yet."]),
    ``,
    `## Most Recently Missed Questions (Latest 25)`,
    ...(p.recentMissed.length
      ? p.recentMissed.map(
          (m) =>
            `- **QID ${m.id}** — ${m.subject} / ${m.system}${m.topic ? ` / ${m.topic}` : ""}${m.timeSec != null ? ` (${m.timeSec}s)` : ""}`,
        )
      : ["- None."]),
  ];
  return lines.join("\n");
}

/** Build a dedicated Self-Assessment (NBME / UWSA) exam checkpoint report for Claude. */
export function buildAssessmentReportMarkdown(
  report: any,
  assessmentLabel: string,
  courseName: string,
): string {
  const ch = report?.answerChanges ?? {};
  const subjRows: Array<{ name: string; correct: number; total: number; pct?: number }> = (report?.subjectBreakdown ?? [])
    .filter((r: any) => (r.total ?? 0) > 0)
    .map((r: any) => ({
      name: r.name,
      correct: r.correct ?? 0,
      total: r.total ?? 0,
      pct: r.pct ?? (r.total ? Math.round(((r.correct ?? 0) / r.total) * 100) : 0),
    }))
    .sort((a: any, b: any) => a.pct - b.pct);

  const sysRows: Array<{ name: string; correct: number; total: number; pct?: number }> = (report?.systemBreakdown ?? [])
    .filter((r: any) => (r.total ?? 0) > 0)
    .map((r: any) => ({
      name: r.name,
      correct: r.correct ?? 0,
      total: r.total ?? 0,
      pct: r.pct ?? (r.total ? Math.round(((r.correct ?? 0) / r.total) * 100) : 0),
    }))
    .sort((a: any, b: any) => a.pct - b.pct);

  const lines: string[] = [
    `# [SELF-ASSESSMENT CHECKPOINT] ${courseName} — ${assessmentLabel}`,
    ``,
    `> **NBME/UWSA Readiness Coach Instructions:** Treat this as a **real exam readiness checkpoint** (separate from my daily QBank practice). (1) Evaluate my current exam readiness and compare with my previous NBME/UWSA checkpoints if shared earlier, (2) pinpoint the top 3 systems/subjects dragging down this exam score, (3) assess whether answer-changing helped or hurt me, and (4) tell me the highest-yield topics to fix before my next self-assessment.`,
    ``,
    `## Exam Score Summary`,
    `- **Assessment:** ${assessmentLabel} (${courseName})`,
    `- **Score:** **${report?.scorePct ?? 0}%** (${report?.totalCorrect ?? 0} correct, ${report?.totalIncorrect ?? 0} incorrect, ${report?.totalOmitted ?? 0} omitted / ${report?.totalQuestions ?? 0} total)`,
    ...(report?.percentile != null ? [`- **Peer Percentile:** ${report.percentile}th percentile`] : []),
    ...(report?.chance ? [`- **Passing Likelihood:** ${report.chance}`] : []),
    `- **Answer Changes:** Correct→Incorrect: **${ch.cToI ?? 0}** | Incorrect→Correct: **${ch.iToC ?? 0}** | Incorrect→Incorrect: **${ch.iToI ?? 0}**`,
    ``,
    `## Subject Breakdown (Weakest → Strongest)`,
    ...(subjRows.length
      ? subjRows.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No subject data yet."]),
    ``,
    `## System Breakdown (Weakest → Strongest)`,
    ...(sysRows.length
      ? sysRows.map((s) => `- **${s.name}:** ${s.pct}% (${s.correct}/${s.total})`)
      : ["- No system data yet."]),
  ];

  return lines.join("\n");
}
