import assert from "node:assert/strict";
import { analyzeImportItems, extractMediaRefs, normalizeStem } from "../src/lib/importer-matching.ts";

// Synthetic original questions (zero third-party data)
const existingSA1 = [
  {
    id: 806836,
    source: "SA1",
    question: "<p>Synthetic case 1: A 45-year-old runner presents with exertional calf pain relieved by rest.</p>",
    media_name: "synth_abi.png",
    other_medias: null,
  },
  {
    id: 806837,
    source: "SA1",
    question: "<p>Synthetic case 2: A 62-year-old gardener develops painless hematuria over three weeks.</p>",
    media_name: null,
    other_medias: "synth_us.jpg",
  },
  {
    id: 806838,
    source: "SA1",
    question: "<p>Synthetic case 3: A 29-year-old teacher reports episodic palpitations and heat intolerance.</p>",
    media_name: null,
    other_medias: null,
  },
  {
    id: 806839,
    source: "SA1",
    question: "<p>Synthetic case 4: A 51-year-old pilot presents with progressive bilateral ankle edema.</p>",
    media_name: null,
    other_medias: null,
  },
];

// Simulate another source ("main") owning ID 809999 to test cross-source conflict guard
const otherSourceIdMap = new Map<number, string>([[809999, "main"]]);
const storedMedia = new Set<string>(["synth_abi.png", "synth_us.jpg"]);
const stagedMedia = new Set<string>(["synth_new_chart.png"]);

const incoming = [
  // 1a. Offset match: 6836 + 800000 -> 806836
  {
    id: 6836,
    question: "<p>Synthetic case 1 updated stem text.</p>",
    media_name: "synth_abi.png",
    other_medias: "synth_new_chart.png",
  },
  // 1b. Second offset match: 6839 + 800000 -> 806839
  {
    id: 6839,
    question: "<p>Synthetic case 4 updated stem text.</p>",
  },
  // 2. Exact ID match: 806837
  {
    id: 806837,
    question: "<p>Synthetic case 2 updated stem text.</p>",
    media_name: "missing_figure.png",
  },
  // 3. Stem text fallback match (completely different ID 99001, same stem as 806838)
  {
    id: 99001,
    question: "<div>Synthetic case 3:   A 29-year-old teacher reports episodic palpitations &amp; heat intolerance.</div>".replace("&amp;", "and"),
  },
  // 4. Duplicate incoming ID (6836 repeated)
  {
    id: 6836,
    question: "<p>Duplicate entry for 6836.</p>",
  },
  // 5. Cross-source conflict: 9999 + 800000 -> 809999 (owned by "main")
  {
    id: 9999,
    question: "<p>Synthetic case that collides with main source ID.</p>",
  },
  // 6. Brand new SA1 question: 7001 + 800000 -> 807001
  {
    id: 7001,
    question: "<p>Brand new synthetic SA1 question with inline <img src=\"/api/media/inline_missing.jpg\" />.</p>",
  },
];

const report = analyzeImportItems({
  targetSource: "SA1",
  incoming,
  existingInTargetSource: existingSA1,
  otherSourceIdMap,
  storedMediaNames: storedMedia,
  uploadedMediaNames: stagedMedia,
});

assert.equal(report.targetSource, "SA1");
assert.equal(report.appliedOffset, 800000, "Should auto-detect +800000 offset for SA1");
assert.equal(report.totalIncoming, 7);
assert.equal(report.uniqueIncoming, 6);
assert.deepEqual(report.duplicateIncomingIds, [6836]);
assert.equal(report.matchedById, 1, "806837 exact match");
assert.equal(report.matchedByOffset, 2, "6836 -> 806836 and 6839 -> 806839 offset match");
assert.equal(report.matchedByText, 1, "99001 -> 806838 text match");
assert.equal(report.newQuestions, 2, "9999 (conflict) and 7001 (new)");
assert.equal(report.crossSourceConflicts.length, 1);
assert.equal(report.crossSourceConflicts[0].resolvedId, 809999);
assert.equal(report.crossSourceConflicts[0].existingSource, "main");
assert.equal(report.presentMediaRefs, 2, "synth_abi.png (stored) + synth_new_chart.png (staged)");
assert.equal(report.missingMediaRefs.length, 2, "missing_figure.png + inline_missing.jpg");
assert.equal(normalizeStem("<p>Hello&nbsp; <b>World!</b></p>"), "hello world");
assert.deepEqual(
  extractMediaRefs({ media_name: "a.png", other_medias: "b.jpg, https://example.com/c.png", question: '<img src="/api/media/d.webp">' }),
  ["a.png", "b.jpg", "d.webp"],
);

console.log("ALL_SYNTHETIC_IMPORTER_TESTS_PASSED", {
  appliedOffset: report.appliedOffset,
  matchedById: report.matchedById,
  matchedByOffset: report.matchedByOffset,
  matchedByText: report.matchedByText,
  duplicates: report.duplicateIncomingIds,
  conflicts: report.crossSourceConflicts.length,
  missingMedia: report.missingMediaRefs.length,
});
