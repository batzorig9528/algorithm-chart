import { test } from "node:test";
import assert from "node:assert/strict";
import { dbTest, freshDb } from "./db-helper";
import { isTeacher, upsertTeeUser, createUser } from "../lib/server/auth";
import {
  createProblem,
  DuplicateCurriculumKeyError,
  deleteProblem,
  getProblem,
  judgeSubmission,
  listProblems,
  parseProblemInput,
  pythonBudgetMs,
} from "../lib/server/problems";
import { runBlocks, sameOutput } from "../lib/judge";
import { block } from "../lib/flow";
import { examples } from "../lib/examples";

const validInput = {
  title: " Нийлбэр ",
  description: "a + b ол",
  inputFormat: "Хоёр тоо",
  outputFormat: "Нийлбэр",
  level: "Дунд шат",
  tests: [
    { input: "2\n3", expected: "5", isSample: true },
    { input: "10\n-4", expected: "6", isSample: false },
  ],
};

test("runBlocks feeds input lines to input blocks and collects output", () => {
  const result = runBlocks(examples[0].make(), "7\n5");
  assert.deepEqual(result, { output: ["12"] });
  assert.ok(runBlocks(examples[0].make(), "7").error);
});

test("runBlocks reports runtime errors instead of throwing", () => {
  const result = runBlocks([block("output", "", "missing")], "");
  assert.ok(result.error);
});

test("sameOutput ignores trailing whitespace and blank lines only", () => {
  assert.equal(sameOutput(["12"], "12\n"), true);
  assert.equal(sameOutput(["a ", "b"], "a\nb"), true);
  assert.equal(sameOutput(["12"], "13"), false);
  assert.equal(sameOutput(["1", "2"], "1"), false);
});

test("parseProblemInput requires a title and at least one test with output", () => {
  assert.equal(parseProblemInput({ ...validInput, title: "  " }).ok, false);
  assert.equal(parseProblemInput({ ...validInput, tests: [] }).ok, false);
  assert.equal(
    parseProblemInput({
      ...validInput,
      tests: [{ input: "1", expected: " ", isSample: true }],
    }).ok,
    false,
  );
  assert.equal(parseProblemInput({ ...validInput, level: "x" }).ok, false);
  const parsed = parseProblemInput(validInput);
  assert.ok(parsed.ok);
  if (parsed.ok) assert.equal(parsed.input.title, "Нийлбэр");
});

test("students are not teachers", () => {
  assert.equal(isTeacher({ id: 1, email: "a@b.c", role: "STUDENT" }), false);
  assert.equal(isTeacher({ id: 1, email: "a@b.c" }), false);
});

dbTest(
  "teacher problems store full context and tests; delete cascades",
  async () => {
    const db = await freshDb();
    const teacher = await upsertTeeUser(db, {
      id: "t1",
      name: "Багш",
      email: "t@tee.education",
      moodleUsername: null,
      role: "TEACHER",
    });
    assert.equal(isTeacher(teacher), true);
    const parsed = parseProblemInput(validInput);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const created = await createProblem(db, teacher.id, parsed.input);
    assert.equal(created.authorName, "Багш");
    assert.equal(created.inputFormat, "Хоёр тоо");
    assert.equal(created.testCount, 2);
    assert.deepEqual(created.samples, [{ input: "2\n3", expected: "5" }]);
    assert.equal((await listProblems(db)).length, 1);
    assert.equal((await getProblem(db, created.id))?.title, "Нийлбэр");
    assert.equal(await deleteProblem(db, created.id), true);
    assert.equal(await deleteProblem(db, created.id), false);
    assert.equal(await db.testCase.count(), 0);
  },
);

dbTest(
  "judging records a solve only for a signed-in user who passes every test",
  async () => {
    const db = await freshDb();
    const student = await createUser(db, "s@example.com", "password123");
    const parsed = parseProblemInput(validInput);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const problem = await createProblem(db, student.id, parsed.input);
    const correct = examples[0].make();

    const wrong = await judgeSubmission(
      db,
      problem.id,
      [block("input", "a"), block("input", "b"), block("output", "", "a - b")],
      student.id,
    );
    assert.equal(wrong?.allPassed, false);
    assert.equal(wrong?.saved, false);
    assert.equal((await getProblem(db, problem.id, student.id))?.solved, false);

    const anonymous = await judgeSubmission(db, problem.id, correct, null);
    assert.equal(anonymous?.allPassed, true);
    assert.equal(anonymous?.saved, false);
    assert.equal(await db.problemSolve.count(), 0);

    const ok = await judgeSubmission(db, problem.id, correct, student.id);
    assert.equal(ok?.passed, 2);
    assert.equal(ok?.saved, true);
    assert.equal((await getProblem(db, problem.id, student.id))?.solved, true);
    // Hidden tests never leak their input/expected values.
    assert.equal(ok?.results[1].expected, undefined);
    assert.equal(ok?.results[0].expected, "5");
    // Re-solving is idempotent.
    await judgeSubmission(db, problem.id, correct, student.id);
    assert.equal(await db.problemSolve.count(), 1);
    assert.equal(await judgeSubmission(db, 99999, correct, null), null);
  },
);

test("parseProblemInput defaults to blocks and validates languages", () => {
  const plain = parseProblemInput(validInput);
  assert.ok(plain.ok);
  if (plain.ok) {
    assert.deepEqual(plain.input.languages, ["blocks"]);
    assert.deepEqual(plain.input.starterCode, {});
    assert.equal(plain.input.curriculumKey, null);
  }
  for (const languages of [[], ["java"], "python"])
    assert.equal(parseProblemInput({ ...validInput, languages }).ok, false);
  const rich = parseProblemInput(
    {
      ...validInput,
      languages: ["python", "blocks", "python"],
      starterCode: { python: "print(1)", java: "x" },
      grade: 9,
      lesson: 3,
      track: "python",
      curriculumKey: "g9-l3",
    },
    { allowCurriculumKey: true },
  );
  assert.ok(rich.ok);
  if (rich.ok) {
    assert.deepEqual(rich.input.languages, ["blocks", "python"]);
    assert.deepEqual(rich.input.starterCode, { python: "print(1)" });
    assert.equal(rich.input.grade, 9);
    assert.equal(rich.input.curriculumKey, "g9-l3");
  }
  assert.equal(parseProblemInput({ ...validInput, grade: "9" }).ok, false);
  assert.equal(parseProblemInput({ ...validInput, languages: ["c"] }).ok, true);
});

dbTest("new problem columns round-trip and default for old rows", async () => {
  const db = await freshDb();
  const old = await db.problem.create({ data: { title: "old" } });
  const row = await getProblem(db, old.id);
  assert.deepEqual(row?.languages, ["blocks"]);
  assert.deepEqual(row?.starterCode, {});
  assert.equal(row?.grade, null);
  const parsed = parseProblemInput(
    {
      ...validInput,
      languages: ["blocks", "python"],
      starterCode: { python: "a = 1" },
      grade: 10,
      curriculumKey: "k1",
    },
    { allowCurriculumKey: true },
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const user = await createUser(db, "x@example.com", "password123");
  const made = await createProblem(db, user.id, parsed.input);
  assert.deepEqual(made.languages, ["blocks", "python"]);
  assert.deepEqual(made.starterCode, { python: "a = 1" });
  assert.equal(made.curriculumKey, "k1");
  await assert.rejects(
    createProblem(db, user.id, parsed.input),
    DuplicateCurriculumKeyError,
  );
  // A key-less duplicate is fine (null is not unique-constrained).
  await createProblem(db, user.id, { ...parsed.input, curriculumKey: null });
  await createProblem(db, user.id, { ...parsed.input, curriculumKey: null });
  // List responses omit starterCode; the single response keeps it.
  assert.ok((await listProblems(db)).every((p) => !("starterCode" in p)));
  assert.deepEqual((await getProblem(db, made.id))?.starterCode, {
    python: "a = 1",
  });
  await db.problemSolve.create({
    data: { userId: user.id, problemId: old.id },
  });
  assert.equal((await db.problemSolve.findFirstOrThrow()).language, "blocks");
});

test("parseProblemInput validates starterCode and curriculumKey", () => {
  const withCode = (starterCode: unknown, languages?: unknown) =>
    parseProblemInput({ ...validInput, starterCode, languages });
  assert.equal(withCode({ python: "x".repeat(20001) }, ["python"]).ok, false);
  assert.equal(withCode({ python: "x".repeat(20000) }, ["python"]).ok, true);
  // key for a language the problem does not offer
  assert.equal(withCode({ python: "x" }).ok, false);
  assert.equal(withCode({ python: "x" }, ["blocks", "c"]).ok, false);
  assert.equal(withCode({ c: "x" }, ["c"]).ok, true);

  const key = (curriculumKey: unknown) =>
    parseProblemInput(
      { ...validInput, curriculumKey },
      { allowCurriculumKey: true },
    );
  for (const good of ["a", "G9.l3_x-1", "1abc", "a".repeat(100)])
    assert.equal(key(good).ok, true, good);
  for (const bad of ["-a", "a b", "a/b", "ё", "a".repeat(101), 5, {}, []])
    assert.equal(key(bad).ok, false, String(bad));
  const empty = key("  ");
  assert.ok(empty.ok && empty.input.curriculumKey === null);

  for (const bad of [5, {}, true])
    assert.equal(parseProblemInput({ ...validInput, track: bad }).ok, false);
});

test("parseProblemInput ignores curriculumKey unless allowed", () => {
  const r = parseProblemInput({ ...validInput, curriculumKey: "k" });
  assert.ok(r.ok && r.input.curriculumKey === null);
});

const pyInput = {
  ...validInput,
  languages: ["blocks", "python"],
};
const pySum = "a = int(input())\nb = int(input())\nprint(a + b)";

dbTest(
  "python submissions are judged server-side and record the language",
  async () => {
    const db = await freshDb();
    const student = await createUser(db, "py@example.com", "password123");
    const parsed = parseProblemInput(pyInput);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const problem = await createProblem(db, student.id, parsed.input);
    const py = (code: string) =>
      judgeSubmission(db, problem.id, { language: "python", code }, student.id);

    const wrong = await py("print(0)");
    assert.ok(wrong && !("rejected" in wrong));
    if (!wrong || "rejected" in wrong) return;
    assert.equal(wrong.allPassed, false);
    assert.equal(wrong.results[0].got, "0");
    assert.equal(wrong.results[0].expected, "5");
    assert.equal(wrong.results[1].expected, undefined);
    assert.equal(wrong.results[1].got, undefined);
    assert.equal(await db.problemSolve.count(), 0);

    const crash = await py("print(1/0)");
    assert.ok(crash && !("rejected" in crash));
    if (crash && !("rejected" in crash)) assert.ok(crash.results[0].error);

    const ok = await py(pySum);
    assert.ok(ok && !("rejected" in ok));
    if (!ok || "rejected" in ok) return;
    assert.equal(ok.allPassed, true);
    assert.equal(ok.saved, true);
    assert.equal((await db.problemSolve.findFirst())?.language, "python");

    // Re-solving with blocks updates the language to the latest passing one.
    const blocks = await judgeSubmission(
      db,
      problem.id,
      { language: "blocks", blocks: examples[0].make() },
      student.id,
    );
    assert.ok(blocks && !("rejected" in blocks) && blocks.saved);
    assert.equal(await db.problemSolve.count(), 1);
    assert.equal((await db.problemSolve.findFirst())?.language, "blocks");
    // A failing submission does not change the recorded language.
    await py("print(0)");
    assert.equal((await db.problemSolve.findFirst())?.language, "blocks");
    await py(pySum);
    assert.equal((await db.problemSolve.findFirst())?.language, "python");

    // Anonymous passing run is not saved.
    const anon = await judgeSubmission(
      db,
      problem.id,
      { language: "python", code: pySum },
      null,
    );
    assert.ok(anon && !("rejected" in anon));
    if (anon && !("rejected" in anon)) {
      assert.equal(anon.allPassed, true);
      assert.equal(anon.saved, false);
    }
  },
);

dbTest(
  "python results never leak hidden test data and cap sample output",
  async () => {
    const db = await freshDb();
    const user = await createUser(db, "leak@example.com", "password123");
    const parsed = parseProblemInput({
      ...pyInput,
      tests: [
        { input: "2\n3", expected: "5", isSample: true },
        {
          input: "HIDDEN-INPUT-777",
          expected: "HIDDEN-ANSWER-888",
          isSample: false,
        },
        { input: "HIDDEN-INPUT-999", expected: "x", isSample: false },
      ],
    });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const problem = await createProblem(db, user.id, parsed.input);
    for (const code of [
      "raise Exception(input())",
      "print(input())\nint(input())",
      "int(input())",
      "x = input()\nprint(1/0)",
    ]) {
      const res = await judgeSubmission(
        db,
        problem.id,
        { language: "python", code },
        user.id,
      );
      assert.ok(res && !("rejected" in res));
      const json = JSON.stringify(res);
      assert.ok(!json.includes("HIDDEN-INPUT"), code);
      assert.ok(!json.includes("HIDDEN-ANSWER"), code);
      if (res && !("rejected" in res))
        for (const r of res.results.filter((r) => !r.sample)) {
          assert.equal(r.passed, false);
          assert.equal(r.got, undefined);
          assert.equal("error" in r, false);
        }
    }
    const big = await judgeSubmission(
      db,
      problem.id,
      { language: "python", code: "print('a' * 10000)" },
      user.id,
    );
    assert.ok(big && !("rejected" in big));
    if (big && !("rejected" in big))
      assert.equal(big.results[0].got?.length, 2000);
  },
);

dbTest("python infinite loops fail the test instead of hanging", async () => {
  const db = await freshDb();
  const parsed = parseProblemInput(pyInput);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const problem = await createProblem(
    db,
    (await createUser(db, "t@example.com", "password123")).id,
    parsed.input,
  );
  const start = Date.now();
  const res = await judgeSubmission(
    db,
    problem.id,
    { language: "python", code: "while True: pass" },
    null,
  );
  assert.ok(res && !("rejected" in res));
  if (res && !("rejected" in res)) {
    assert.equal(res.allPassed, false);
    assert.equal(res.results[0].error, "Хугацаа хэтэрлээ.");
    assert.equal("error" in res.results[1], false);
  }
  assert.ok(Date.now() - start < 15000);
});

dbTest(
  "a hidden test's result is byte-identical for every kind of failure",
  async () => {
    const db = await freshDb();
    const user = await createUser(db, "oracle@example.com", "password123");
    const parsed = parseProblemInput({
      ...pyInput,
      tests: [
        { input: "2\n3", expected: "5", isSample: true },
        { input: "hidden-guess", expected: "x", isSample: false },
      ],
    });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const problem = await createProblem(db, user.id, parsed.input);
    const hidden = async (code: string) => {
      const res = await judgeSubmission(
        db,
        problem.id,
        { language: "python", code },
        user.id,
      );
      assert.ok(res && !("rejected" in res));
      return res && !("rejected" in res)
        ? JSON.stringify(res.results[1])
        : "";
    };
    const wrong = await hidden("print('nope')");
    assert.equal(wrong, '{"index":1,"sample":false,"passed":false}');
    for (const code of [
      "pass", // empty output
      "raise Exception(input())",
      "int(input())",
      "s = input()\nif s == 'hidden-guess':\n    while True: pass\nprint('nope')",
      "print(7 ** (10 ** 9))",
      "s = 'a'\nwhile True: s = s + s",
      "x = [0] * 10**9",
    ])
      assert.equal(await hidden(code), wrong, code);
    // Samples keep the detailed text.
    const sampleLoop = await judgeSubmission(
      db,
      problem.id,
      { language: "python", code: "while True: pass" },
      user.id,
    );
    assert.ok(sampleLoop && !("rejected" in sampleLoop));
    if (sampleLoop && !("rejected" in sampleLoop))
      assert.equal(sampleLoop.results[0].error, "Хугацаа хэтэрлээ.");
  },
);

dbTest(
  "judgeSubmission rejects disallowed, unjudged and oversized submissions",
  async () => {
    const db = await freshDb();
    const user = await createUser(db, "r@example.com", "password123");
    const blocksOnly = parseProblemInput(validInput);
    const withC = parseProblemInput({
      ...validInput,
      languages: ["python", "c"],
    });
    assert.ok(blocksOnly.ok && withC.ok);
    if (!blocksOnly.ok || !withC.ok) return;
    const a = await createProblem(db, user.id, blocksOnly.input);
    const b = await createProblem(db, user.id, withC.input);

    const notAllowed = await judgeSubmission(
      db,
      a.id,
      { language: "python", code: pySum },
      user.id,
    );
    assert.ok(notAllowed && "rejected" in notAllowed);
    const c = await judgeSubmission(
      db,
      b.id,
      { language: "c", code: "int main(){}" },
      user.id,
    );
    assert.ok(c && "rejected" in c);
    const long = await judgeSubmission(
      db,
      b.id,
      { language: "python", code: "#".repeat(20001) },
      user.id,
    );
    assert.ok(long && "rejected" in long);
    // Blocks are rejected when the problem is python/c only.
    const blocks = await judgeSubmission(
      db,
      b.id,
      { language: "blocks", blocks: examples[0].make() },
      user.id,
    );
    assert.ok(blocks && "rejected" in blocks);
    assert.equal(
      await judgeSubmission(db, 99999, { language: "python", code: "1" }, null),
      null,
    );
    assert.equal(await db.problemSolve.count(), 0);
  },
);

dbTest(
  "hidden-first ordering cannot leak hidden stdin into a later sample's output",
  async () => {
    const db = await freshDb();
    const user = await createUser(db, "order@example.com", "password123");
    const parsed = parseProblemInput({
      ...pyInput,
      tests: [
        { input: "4242424", expected: "a", isSample: false },
        { input: "5353535", expected: "b", isSample: false },
        { input: "7", expected: "c", isSample: true },
      ],
    });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const problem = await createProblem(db, user.id, parsed.input);
    // createProblem keeps the given order only if positions follow it.
    const res = await judgeSubmission(
      db,
      problem.id,
      {
        language: "python",
        code: "import sys\nn = int(input())\ntry:\n    sys.setExecutionLimit(n)\nexcept Exception:\n    pass\ntry:\n    print(sys.getExecutionLimit())\nexcept Exception:\n    print('none')",
      },
      user.id,
    );
    assert.ok(res && !("rejected" in res));
    const json = JSON.stringify(res);
    assert.ok(!json.includes("4242424"), json);
    assert.ok(!json.includes("5353535"), json);
  },
);

test("pythonBudgetMs scales with the test count and stays under the route limit", () => {
  assert.equal(pythonBudgetMs(1), 3700);
  assert.equal(pythonBudgetMs(10), 10000);
  assert.ok(pythonBudgetMs(30) <= 22000);
  assert.ok(pythonBudgetMs(30) > pythonBudgetMs(10));
  // 5 s queue wait + budget must leave room inside maxDuration = 30 s.
  assert.ok(5000 + pythonBudgetMs(30) < 30000);
});

dbTest("listProblems matches getProblem for samples/testCount without loading hidden rows", async () => {
  const db = await freshDb();
  const user = await createUser(db, "list@example.com", "password123");
  const parsed = parseProblemInput({
    ...validInput,
    tests: [
      { input: "1", expected: "1", isSample: false },
      { input: "2", expected: "2", isSample: true },
      { input: "3", expected: "3", isSample: false },
      { input: "4", expected: "4", isSample: true },
    ],
  });
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const created = await createProblem(db, user.id, parsed.input);
  const [listed] = await listProblems(db);
  const single = await getProblem(db, created.id);
  assert.ok(single);
  const { starterCode: _omit, ...singleNoStarter } = single;
  assert.deepEqual(listed, singleNoStarter);
  assert.equal(listed.testCount, 4);
  assert.deepEqual(listed.samples, [
    { input: "2", expected: "2" },
    { input: "4", expected: "4" },
  ]);
});
