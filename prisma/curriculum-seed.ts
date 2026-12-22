import type { Db } from "../lib/server/db";
import { parseProblemInput } from "../lib/server/problems";
import type { CurriculumProblem } from "./curriculum/types";

export type CurriculumResult = {
  created: number;
  skipped: number;
  backfilled: number;
};

// Idempotent curriculum import. Existing problems are never overwritten
// (teachers may have edited them) or deleted; the only repair is giving a
// problem with zero tests its tests back. DB fields are picked explicitly so
// the reference `solution` can never reach the database.
export async function upsertCurriculum(
  db: Db,
  entries: CurriculumProblem[],
): Promise<CurriculumResult> {
  const seen = new Set<string>();
  const parsed = entries.map((entry) => {
    if (seen.has(entry.key))
      throw new Error(`Duplicate curriculum key: ${entry.key}`);
    seen.add(entry.key);
    const result = parseProblemInput(
      {
        title: entry.title,
        description: entry.description,
        inputFormat: entry.inputFormat,
        outputFormat: entry.outputFormat,
        level: entry.level,
        tag: entry.tag,
        languages: entry.languages,
        starterCode: entry.starterCode,
        grade: entry.grade,
        lesson: entry.lesson,
        track: entry.track,
        curriculumKey: entry.key,
        tests: entry.tests,
      },
      { allowCurriculumKey: true },
    );
    if (!result.ok)
      throw new Error(`Invalid curriculum entry ${entry.key}: ${result.error}`);
    if (result.input.curriculumKey !== entry.key)
      throw new Error(`Invalid curriculum key: ${entry.key}`);
    return result.input;
  });

  const out: CurriculumResult = { created: 0, skipped: 0, backfilled: 0 };
  for (const p of parsed) {
    const tests = p.tests.map((t, position) => ({
      position,
      input: t.input,
      expected: t.expected,
      isSample: t.isSample,
    }));
    await db.$transaction(async (tx) => {
      const existing = await tx.problem.findUnique({
        where: { curriculumKey: p.curriculumKey! },
        select: { id: true, _count: { select: { tests: true } } },
      });
      if (!existing) {
        await tx.problem.create({
          data: {
            title: p.title,
            description: p.description,
            inputFormat: p.inputFormat,
            outputFormat: p.outputFormat,
            level: p.level,
            tag: p.tag,
            blocks: [],
            languages: p.languages,
            starterCode: p.starterCode,
            grade: p.grade,
            lesson: p.lesson,
            track: p.track,
            curriculumKey: p.curriculumKey,
            authorId: null,
            tests: { create: tests },
          },
        });
        out.created++;
      } else if (existing._count.tests === 0) {
        await tx.testCase.createMany({
          data: tests.map((t) => ({ ...t, problemId: existing.id })),
        });
        out.backfilled++;
      } else {
        out.skipped++;
      }
    });
  }
  return out;
}
