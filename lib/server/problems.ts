import type { Db } from "@/lib/server/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { runBlocks, sameOutput } from "@/lib/judge";
import { runPythonTests } from "@/lib/judge-python";
import type { Block } from "@/lib/flow";
import { PROBLEM_LANGUAGES } from "@/types/problem";
import {
  JUDGED_LANGUAGES as SHARED_JUDGED,
  MAX_CODE_LENGTH,
} from "@/lib/problem-language";
import type {
  Problem,
  ProblemInput,
  ProblemLanguage,
  StarterCode,
  SubmitResult,
  TestInput,
  TestOutcome,
} from "@/types/problem";

const include = {
  author: { select: { name: true, email: true } },
  tests: { orderBy: { position: "asc" } },
} satisfies Prisma.ProblemInclude;
type Row = Prisma.ProblemGetPayload<{ include: typeof include }>;
// The list needs only the samples and a count, not every hidden test row.
const listInclude = {
  author: { select: { name: true, email: true } },
  tests: { where: { isSample: true }, orderBy: { position: "asc" } },
  _count: { select: { tests: true } },
} satisfies Prisma.ProblemInclude;
type ListRow = Prisma.ProblemGetPayload<{ include: typeof listInclude }>;

export const LANGUAGES: readonly ProblemLanguage[] = PROBLEM_LANGUAGES;
// Languages the judge can currently run ("c" cannot).
export const JUDGED_LANGUAGES: readonly ProblemLanguage[] = SHARED_JUDGED;
export { MAX_CODE_LENGTH };
const MAX_STARTER_CODE = MAX_CODE_LENGTH;
const CURRICULUM_KEY = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

// Thrown by createProblem when curriculumKey is already taken.
export class DuplicateCurriculumKeyError extends Error {
  constructor() {
    super("Энэ хөтөлбөрийн түлхүүртэй бодлого аль хэдийн байна.");
  }
}

function cleanLanguages(value: unknown): ProblemLanguage[] {
  const list = Array.isArray(value)
    ? LANGUAGES.filter((l) => value.includes(l))
    : [];
  return list.length ? list : ["blocks"];
}

function cleanStarterCode(value: unknown): StarterCode {
  const out: StarterCode = {};
  if (value && typeof value === "object" && !Array.isArray(value))
    for (const l of LANGUAGES) {
      const code = (value as Record<string, unknown>)[l];
      if (typeof code === "string") out[l] = code;
    }
  return out;
}

function toProblem(
  row: Row | ListRow,
  solved: boolean,
  withStarterCode: boolean,
): Problem {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    inputFormat: row.inputFormat,
    outputFormat: row.outputFormat,
    level: row.level,
    tag: row.tag,
    blocks: row.blocks as Problem["blocks"],
    languages: cleanLanguages(row.languages),
    ...(withStarterCode
      ? { starterCode: cleanStarterCode(row.starterCode) }
      : {}),
    grade: row.grade,
    lesson: row.lesson,
    track: row.track,
    curriculumKey: row.curriculumKey,
    authorName: row.author?.name ?? row.author?.email ?? null,
    createdAt: row.createdAt.toISOString(),
    testCount: "_count" in row ? row._count.tests : row.tests.length,
    samples: row.tests
      .filter((t) => t.isSample)
      .map((t) => ({ input: t.input, expected: t.expected })),
    solved,
  };
}

export const LEVELS = ["Анхан шат", "Дунд шат", "Ахисан шат"];
export const MAX_TESTS = 30;
const MAX_TEST_TEXT = 2000;

// Returns cleaned input, or an error message for the teacher.
// curriculumKey is reserved for importers/seed: it is only honoured with
// { allowCurriculumKey: true }; the public HTTP routes leave it off, so a
// teacher-supplied key is ignored.
export function parseProblemInput(
  value: unknown,
  options: { allowCurriculumKey?: boolean } = {},
): { ok: true; input: ProblemInput } | { ok: false; error: string } {
  const v = (value ?? {}) as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const input = {
    title: text(v.title),
    description: text(v.description),
    inputFormat: text(v.inputFormat),
    outputFormat: text(v.outputFormat),
    level: text(v.level),
    tag: text(v.tag),
    languages: ["blocks"] as ProblemLanguage[],
    starterCode: {} as StarterCode,
    grade: null as number | null,
    lesson: null as number | null,
    track: null as string | null,
    curriculumKey: null as string | null,
    tests: [] as TestInput[],
  };
  if (!input.title) return { ok: false, error: "Бодлогын нэрээ бичнэ үү." };
  if (input.title.length > 100)
    return {
      ok: false,
      error: "Бодлогын нэр 100 тэмдэгтээс хэтрэхгүй байх ёстой.",
    };
  for (const field of ["description", "inputFormat", "outputFormat"] as const)
    if (input[field].length > 5000)
      return {
        ok: false,
        error: "Текст 5000 тэмдэгтээс хэтрэхгүй байх ёстой.",
      };
  if (input.tag.length > 60)
    return { ok: false, error: "Шошго 60 тэмдэгтээс хэтрэхгүй байх ёстой." };
  if (input.level && !LEVELS.includes(input.level))
    return { ok: false, error: "Түвшин буруу байна." };

  if (v.languages !== undefined) {
    if (
      !Array.isArray(v.languages) ||
      v.languages.length === 0 ||
      !v.languages.every((l) => LANGUAGES.includes(l as ProblemLanguage))
    )
      return { ok: false, error: "Хэл буруу байна." };
    input.languages = LANGUAGES.filter((l) =>
      (v.languages as unknown[]).includes(l),
    );
  }
  if (v.starterCode !== undefined) {
    input.starterCode = cleanStarterCode(v.starterCode);
    if (
      Object.keys(input.starterCode).some(
        (l) => !input.languages.includes(l as ProblemLanguage),
      )
    )
      return { ok: false, error: "Анхны код сонгоогүй хэл дээр байна." };
    if (
      Object.values(input.starterCode).some((c) => c.length > MAX_STARTER_CODE)
    )
      return { ok: false, error: "Анхны код хэт урт байна." };
  }
  for (const field of ["grade", "lesson"] as const) {
    const n = v[field];
    if (n === undefined || n === null || n === "") continue;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 1000)
      return { ok: false, error: "Анги/хичээлийн дугаар буруу байна." };
    input[field] = n;
  }
  for (const field of ["track", "curriculumKey"] as const) {
    if (field === "curriculumKey" && !options.allowCurriculumKey) continue;
    const raw = v[field];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== "string")
      return { ok: false, error: "Текст буруу байна." };
    const t = raw.trim();
    if (t.length > 100) return { ok: false, error: "Текст хэт урт байна." };
    if (field === "curriculumKey" && t && !CURRICULUM_KEY.test(t))
      return { ok: false, error: "Хөтөлбөрийн түлхүүр буруу байна." };
    input[field] = t || null;
  }

  if (!Array.isArray(v.tests) || v.tests.length === 0)
    return { ok: false, error: "Дор хаяж нэг тест нэмнэ үү." };
  if (v.tests.length > MAX_TESTS)
    return { ok: false, error: `Тест ${MAX_TESTS}-аас олон байж болохгүй.` };
  for (const [i, raw] of v.tests.entries()) {
    const t = (raw ?? {}) as Record<string, unknown>;
    const test = {
      input:
        typeof t.input === "string"
          ? t.input.replace(/\r\n/g, "\n").trim()
          : "",
      expected:
        typeof t.expected === "string"
          ? t.expected.replace(/\r\n/g, "\n").trim()
          : "",
      isSample: t.isSample === true,
    };
    if (!test.expected)
      return {
        ok: false,
        error: `Тест ${i + 1}: хүлээгдэх гаралтыг бөглөнө үү.`,
      };
    if (
      test.input.length > MAX_TEST_TEXT ||
      test.expected.length > MAX_TEST_TEXT
    )
      return { ok: false, error: `Тест ${i + 1}: хэт урт байна.` };
    input.tests.push(test);
  }
  return { ok: true, input };
}

async function solvedIds(db: Db, userId: number | null): Promise<Set<number>> {
  if (userId === null) return new Set();
  const rows = await db.problemSolve.findMany({
    where: { userId },
    select: { problemId: true },
  });
  return new Set(rows.map((r) => r.problemId));
}

export async function listProblems(
  db: Db,
  userId: number | null = null,
): Promise<Problem[]> {
  const [rows, solved] = await Promise.all([
    db.problem.findMany({ include: listInclude, orderBy: { id: "asc" } }),
    solvedIds(db, userId),
  ]);
  return rows.map((row) => toProblem(row, solved.has(row.id), false));
}

export async function getProblem(
  db: Db,
  id: number,
  userId: number | null = null,
): Promise<Problem | null> {
  const row = await db.problem.findUnique({ where: { id }, include });
  if (!row) return null;
  return toProblem(row, (await solvedIds(db, userId)).has(id), true);
}

export async function createProblem(
  db: Db,
  authorId: number,
  input: ProblemInput,
): Promise<Problem> {
  const { tests, ...fields } = input;
  let row: Row;
  try {
    row = await db.problem.create({
      data: {
        ...fields,
        authorId,
        tests: { create: tests.map((t, position) => ({ ...t, position })) },
      },
      include,
    });
  } catch (e) {
    // curriculumKey is the only unique column besides id.
    if (
      input.curriculumKey !== null &&
      (e as { code?: string } | null)?.code === "P2002"
    )
      throw new DuplicateCurriculumKeyError();
    throw e;
  }
  return toProblem(row, false, true);
}

export async function deleteProblem(db: Db, id: number): Promise<boolean> {
  const { count } = await db.problem.deleteMany({ where: { id } });
  return count > 0;
}

// Whole-submission time budget for Python; tests after it are failed unrun. Scales
// with the test count because every test starts a fresh child (~0.2 s, much more on a
// loaded host). Capped so queue wait (5 s) + budget stays under the route's
// maxDuration (30 s) with room for database time.
export const pythonBudgetMs = (tests: number): number =>
  Math.min(22000, 3000 + 700 * tests);
const MAX_GOT_LENGTH = 2000;

export type JudgeOptions = { signal?: AbortSignal };

export type Submission =
  | { language: "blocks"; blocks: Block[] }
  | { language: Exclude<ProblemLanguage, "blocks">; code: string };
// The submission cannot be judged at all (maps to HTTP 400).
export type JudgeRejected = { rejected: string };

// Judges the student's blocks (or Python code) against every test; records the
// solve for a signed-in user only when all of them pass. Returns null if the
// problem doesn't exist. A bare Block[] means a blocks submission.
export async function judgeSubmission(
  db: Db,
  problemId: number,
  submission: Block[],
  userId: number | null,
  options?: JudgeOptions,
): Promise<SubmitResult | null>;
export async function judgeSubmission(
  db: Db,
  problemId: number,
  submission: Submission,
  userId: number | null,
  options?: JudgeOptions,
): Promise<SubmitResult | JudgeRejected | null>;
export async function judgeSubmission(
  db: Db,
  problemId: number,
  submission: Block[] | Submission,
  userId: number | null,
  options: JudgeOptions = {},
): Promise<SubmitResult | JudgeRejected | null> {
  const sub: Submission = Array.isArray(submission)
    ? { language: "blocks", blocks: submission }
    : submission;
  const problem = await db.problem.findUnique({
    where: { id: problemId },
    select: { languages: true },
  });
  if (!problem) return null;
  if (!JUDGED_LANGUAGES.includes(sub.language))
    return { rejected: "Энэ хэлийг одоогоор шалгах боломжгүй байна." };
  if (!cleanLanguages(problem.languages).includes(sub.language))
    return { rejected: "Энэ бодлогод тухайн хэлээр бодохыг зөвшөөрөөгүй." };
  if (sub.language !== "blocks" && sub.code.length > MAX_CODE_LENGTH)
    return { rejected: "Код хэт урт байна." };

  const tests = await db.testCase.findMany({
    where: { problemId },
    orderBy: { position: "asc" },
  });

  // Every test runs in its own fresh sandbox child. Python throws
  // SandboxUnavailableError / SandboxBusyError, which the route maps to 503.
  const runs: { output: string[]; error?: string }[] =
    sub.language === "blocks"
      ? tests.map((t) => runBlocks(sub.blocks, t.input))
      : await runPythonTests(
          sub.code,
          tests.map((t) => t.input),
          {
            // Samples first: the shared budget can only run out on hidden tests.
            order: [
              ...tests.flatMap((t, i) => (t.isSample ? [i] : [])),
              ...tests.flatMap((t, i) => (t.isSample ? [] : [i])),
            ],
            timeoutMs: 2000,
            totalMs: pythonBudgetMs(tests.length),
            signal: options.signal,
          },
        );
  const results: TestOutcome[] = tests.map((t, index) => {
    const run = runs[index];
    const passed = !run.error && sameOutput(run.output, t.expected);
    // A hidden test's result is just {index, sample:false, passed}: no error text at
    // all, so wrong answer, exception, time-out, crash, memory bomb and empty output
    // are byte-identical (error text can echo stdin, and "timeout vs wrong answer"
    // would be an input oracle). Only timing remains (see judge-python.ts).
    // Samples keep the detailed text.
    const error = t.isSample ? run.error : undefined;
    return {
      index,
      sample: t.isSample,
      passed,
      ...(error ? { error } : {}),
      ...(t.isSample
        ? {
            input: t.input,
            expected: t.expected,
            got: run.output.join("\n").slice(0, MAX_GOT_LENGTH),
          }
        : {}),
    };
  });
  const passed = results.filter((r) => r.passed).length;
  const allPassed = tests.length > 0 && passed === tests.length;
  let saved = false;
  if (allPassed && userId !== null) {
    await db.problemSolve.upsert({
      where: { userId_problemId: { userId, problemId } },
      // language = latest passing language
      update: { language: sub.language },
      create: { userId, problemId, language: sub.language },
    });
    saved = true;
  }
  return {
    passed,
    total: tests.length,
    allPassed,
    loggedIn: userId !== null,
    saved,
    results,
  };
}
