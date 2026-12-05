# StepFighter QBank Importer & Media Workflow

This document describes the supported schemas, source-isolation rules, matching logic, media quality comparison, and backup/rollback workflow for importing authored or legitimately exported QBank content in **Admin → Questions**.

## 1. Supported Question Formats

### JSON Format (Direct Upload in Admin → Questions)
Upload a `.json` file containing either an array of question objects or `{ "questions": [ ... ] }`:

```json
{
  "questions": [
    {
      "id": 6836,
      "title": "Acute Coronary Syndrome",
      "question": "<p>A 58-year-old man presents with substernal chest pain...</p>",
      "explanation": "<p>ST-segment elevation in leads II, III, and aVF...</p>",
      "correct_answer": 2,
      "media_name": "ecg_inferior_stemi.png",
      "other_medias": "coronary_angio.png",
      "subject_id": 1,
      "system_id": 4,
      "answers": [
        { "answer_index": 1, "answer_text": "Pericarditis" },
        { "answer_index": 2, "answer_text": "Inferior wall STEMI" }
      ]
    }
  ]
}
```

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` (or `question_id`) | `number` | Required numeric ID. Preserved as-is or shifted by the detected/explicit source offset. |
| `question` (or `stem`) | `string` | HTML or plain text stem. |
| `explanation` | `string \| null` | HTML or plain text explanation. |
| `title` | `string \| null` | Topic label. |
| `correct_answer` | `number \| null` | **1-based** answer index (`1 = A`, `2 = B`, …). |
| `media_name` (or `mediaName`) | `string \| null` | Primary media filename stored in `qbank-media-plain`. |
| `other_medias` (or `otherMedias`) | `string \| null` | Comma-separated extra media filenames. |
| `subject_id`, `system_id` | `number \| null` | Optional taxonomy IDs matching `public.subjects` / `public.systems`. |
| `answers` | `Array` | `{ answer_index: number, answer_text: string }[]`. |

### Standard SQLite Schema (Exportable to JSON)
If your authored content is stored in SQLite (`.db`), export `questions` + `answers` to the JSON shape above using the standard columns:
- `questions(id, title, question, explanation, correct_answer, media_name, other_medias, subject_id, system_id)`
- `answers(question_id, answer_index, answer_text)`

## 2. Supported Media Formats
- **Images:** `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`
- **Video:** `.mp4`
- **Max size per file:** 15 MB (uploaded lossless with original bytes and original filenames to Supabase Storage bucket `qbank-media-plain`).
- **Quality Comparison:** Use **Compare & Upload Media** in Admin → Questions to compare local files against existing files in `qbank-media-plain` by file size and side-by-side preview (`new`, `larger / higher quality`, `same`, `smaller`), and upload only new or higher-quality files.

## 3. Source Isolation & 3-Tier Matching Rules
Every import is strictly locked to the selected **Target Source** (e.g., `SA1` only — never writes to `main`, `SA2`, `SA3`, or any other source):
1. **Exact ID match** within `target_source`.
2. **Offset ID match** within `target_source` (auto-detects common offsets such as `+800000` for `SA1`/`SA2`/`SA3`, or uses the explicit offset you enter).
3. **Normalized stem text match** within `target_source` (HTML-stripped, whitespace-collapsed fingerprint) when IDs differ.
4. **Cross-source conflict guard:** Both dry-run analysis and `applyImport` block any write whose resolved ID already belongs to a different source.

## 4. Backup & Rollback
- Clicking **Backup `<source>`** downloads a complete JSON snapshot (`questions` + `answers`) for that source.
- Running any import automatically downloads a pre-import backup snapshot before writing.
- To revert, click **Rollback Snapshot** and select the saved backup JSON file.
