import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultSolveLanguage,
  draftKey,
  nextTab,
  outcomeLine,
  solveTabs,
  submitBody,
  submitErrorMessage,
  RATE_LIMIT_MESSAGE,
  BUSY_MESSAGE,
  TOO_LARGE_MESSAGE,
  clip,
} from "../lib/problem-language";

test("tabs only list judged languages and default prefers blocks", () => {
  assert.deepEqual(solveTabs(undefined), ["blocks"]);
  assert.deepEqual(solveTabs(["python", "blocks"]), ["blocks", "python"]);
  assert.deepEqual(solveTabs(["c", "python"]), ["python"]);
  assert.deepEqual(solveTabs(["c"]), []);
  assert.equal(defaultSolveLanguage(["python", "c"]), "python");
  assert.equal(defaultSolveLanguage(["blocks", "python"]), "blocks");
  assert.equal(defaultSolveLanguage(["c"]), null);
});

test("submit body is backwards compatible for blocks", () => {
  assert.deepEqual(submitBody("blocks", [], "x"), {
    language: "blocks",
    blocks: [],
  });
  assert.deepEqual(submitBody("python", [], "print(1)"), {
    language: "python",
    code: "print(1)",
  });
});

test("error messages and draft keys", () => {
  assert.equal(submitErrorMessage(429, "x"), RATE_LIMIT_MESSAGE);
  assert.equal(submitErrorMessage(400, "Код хоосон байна."), "Код хоосон байна.");
  assert.equal(submitErrorMessage(500), "Шалгаж чадсангүй.");
  assert.equal(draftKey(7, "python"), "problem-draft:7:python");
});

test("arrow keys cycle through tabs", () => {
  const tabs = ["blocks", "python"] as const;
  assert.equal(nextTab([...tabs], "blocks", "ArrowRight"), "python");
  assert.equal(nextTab([...tabs], "blocks", "ArrowLeft"), "python");
  assert.equal(nextTab([...tabs], "python", "Home"), "blocks");
  assert.equal(nextTab([...tabs], "python", "a"), null);
  assert.equal(nextTab(["python"], "python", "ArrowRight"), null);
});

test("hidden tests reveal only pass/fail, samples show details", () => {
  assert.equal(
    outcomeLine({ index: 1, sample: false, passed: false }).text,
    "Нууц тест 2 ✗",
  );
  assert.match(
    outcomeLine({
      index: 0,
      sample: true,
      passed: false,
      input: "1\n2",
      expected: "3",
      got: "",
    }).text,
    /оролт: 1, 2 · хүлээгдсэн: 3 · гарсан: —/,
  );
});

test("status codes map to friendly messages", () => {
  assert.match(submitErrorMessage(401, "x"), /нэвтэрнэ үү/);
  assert.equal(submitErrorMessage(413), TOO_LARGE_MESSAGE);
  assert.equal(submitErrorMessage(503, "raw"), BUSY_MESSAGE);
  assert.match(BUSY_MESSAGE, /дахин оролдоно уу/);
  assert.equal(submitErrorMessage(404, "Бодлого олдсонгүй."), "Бодлого олдсонгүй.");
});

test("hidden failures never show details; long got is clipped", () => {
  assert.equal(
    outcomeLine({ index: 0, sample: false, passed: false, error: "Traceback secret" }).text,
    "Нууц тест 1 ✗",
  );
  const long = outcomeLine({
    index: 0,
    sample: true,
    passed: false,
    input: "1",
    expected: "2",
    got: "x".repeat(2000),
  }).text;
  assert.ok(long.length < 400);
  assert.ok(long.endsWith("…"));
  assert.equal(clip("abc", 5), "abc");
});
