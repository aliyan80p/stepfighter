import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import initSqlJs from "sql.js";
import type { ExportedQuestion } from "./admin-content.functions";
import { buildUpdatePlan, parseQbankDatabase, type PackageQuestion } from "./qbank-package";

function incoming(id: number, text: string): PackageQuestion {
  return {
    id,
    originalId: id,
    question: text,
    explanation: "Explanation",
    source: "AMB_main",
    answers: [{ answer_index: 0, answer_text: "A", correct_percentage: 90 }],
    refs: [],
  };
}

function existing(id: number, text: string): ExportedQuestion {
  return {
    id,
    qbank_id: 1,
    title: null,
    question: text,
    explanation: "Explanation",
    correct_answer: null,
    media_name: null,
    other_medias: null,
    source: "AMB_main",
    subject_id: null,
    system_id: null,
    ppl_taken: null,
    corr_taken: null,
    question_type: null,
    question_format_type: null,
    answers: [{ answer_index: 0, answer_text: "A", correct_percentage: 90 }],
    refs: [],
  };
}

const wordingPlan = buildUpdatePlan([incoming(20, "<p>Same   wording</p>")], [existing(10, "Same wording")]);
assert.equal(wordingPlan.additions.length, 0, "A wording match must not create a duplicate");
assert.equal(wordingPlan.removals.length, 0, "A wording match must not mark the old question as removed");
assert.equal(wordingPlan.updates[0]?.item.id, 10, "A wording match must preserve the existing question ID");

const removalPlan = buildUpdatePlan([incoming(20, "New package question")], [existing(10, "Old question")]);
assert.equal(removalPlan.additions.length, 1, "A genuinely new question must be listed as an addition");
assert.deepEqual(removalPlan.removals.map((q) => q.id), [10], "An absent old question must require separate removal review");

const duplicatePlan = buildUpdatePlan([incoming(20, "A"), incoming(20, "B")], []);
assert.equal(duplicatePlan.conflicts.length, 1, "Duplicate resulting IDs must block automatic application");

function encryptV2(text: string, context: string, compressed = false): string {
  const key = createHash("sha256").update("YHYZYNVLBEKPQCGDWFNPDAAIO").digest();
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${context}|128`));
  const input = compressed ? gzipSync(Buffer.from(text)) : Buffer.from(text);
  const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${Buffer.concat([Buffer.from([0, compressed ? 1 : 0]), iv, encrypted, tag]).toString("base64")}`;
}

const SQL = await initSqlJs();
const db = new SQL.Database();
db.run(`CREATE TABLE Questions (id INTEGER, question TEXT, explanation TEXT, corrAns INTEGER, subId INTEGER, sysId INTEGER, pplTaken REAL, corrTaken REAL, questionType INTEGER, questionFormatType INTEGER, mediaName TEXT, otherMedias TEXT, title TEXT)`);
db.run(`CREATE TABLE Answers (qId INTEGER, answerId INTEGER, answerText TEXT, correctPercentage INTEGER)`);
db.run(`CREATE TABLE Refs (qId INTEGER, refTitle TEXT, refLink TEXT, refType INTEGER)`);
db.run(`CREATE TABLE Subjects (id INTEGER, name TEXT, count INTEGER)`);
db.run(`CREATE TABLE Systems (id INTEGER, name TEXT, count INTEGER)`);
db.run(`INSERT INTO Questions VALUES (7, ?, ?, 0, 1, 2, 100, 80, 0, 0, 'big_test.jpg', '', NULL)`, [encryptV2("Encrypted question", "7", true), encryptV2("Encrypted explanation", "7")]);
db.run(`INSERT INTO Answers VALUES (7, 0, ?, 90)`, [encryptV2("Encrypted answer", "7")]);
db.run(`INSERT INTO Refs VALUES (7, ?, 'https://example.com', 1)`, [encryptV2("Reference", "7")]);
db.run(`INSERT INTO Subjects VALUES (1, 'Medicine', 1)`);
db.run(`INSERT INTO Systems VALUES (2, 'Cardiovascular System', 1)`);

const parsed = await parseQbankDatabase(new Uint8Array(db.export()), { source: "AMB_main", idOffset: 9_000_000 });
db.close();
assert.equal(parsed.format, "Amboss encrypted SQLite (v2)");
assert.equal(parsed.questions[0]?.id, 9_000_007, "The Amboss ID offset must remain stable");
assert.equal(parsed.questions[0]?.question, "Encrypted question", "Gzipped v2 question text must decrypt");
assert.equal(parsed.questions[0]?.explanation, "Encrypted explanation");
assert.equal(parsed.questions[0]?.answers?.[0]?.answer_text, "Encrypted answer");
assert.equal(parsed.questions[0]?.answers?.[0]?.correct_percentage, 90);
assert.equal(parsed.questions[0]?.refs?.[0]?.ref_title, "Reference");
assert.equal(parsed.questions[0]?.subject_name, "Medicine");
assert.deepEqual(parsed.mediaNames, ["big_test.jpg"]);

console.log("QBank package decryption and update-plan tests passed");
