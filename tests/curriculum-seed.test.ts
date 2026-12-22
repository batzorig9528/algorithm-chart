import assert from "node:assert/strict";
import { dbTest, freshDb } from "./db-helper";
import { upsertCurriculum } from "../prisma/curriculum-seed";
import { pythonCurriculum } from "../prisma/curriculum/python";
import { cCurriculum } from "../prisma/curriculum/c";
import type { CurriculumProblem } from "../prisma/curriculum/types";

const all = [...pythonCurriculum, ...cCurriculum];

dbTest("curriculum seed is idempotent (80 problems, 337 tests)", async () => {
  const db = await freshDb();
  const first = await upsertCurriculum(db, all);
  assert.deepEqual(first, { created: 80, skipped: 0, backfilled: 0 });
  assert.equal(await db.problem.count(), 80);
  assert.equal(await db.testCase.count(), 337);
  const second = await upsertCurriculum(db, all);
  assert.deepEqual(second, { created: 0, skipped: 80, backfilled: 0 });
  assert.equal(await db.problem.count(), 80);
  assert.equal(await db.testCase.count(), 337);
});

dbTest("leaves teacher problems and edited curriculum problems alone", async () => {
  const db = await freshDb();
  const teacher = await db.problem.create({
    data: { title: "Teacher", tests: { create: [{ input: "1", expected: "2" }] } },
  });
  await upsertCurriculum(db, all);
  await db.problem.update({
    where: { curriculumKey: all[0].key },
    data: { title: "Edited by teacher" },
  });
  await upsertCurriculum(db, all);
  assert.equal(
    (await db.problem.findUniqueOrThrow({ where: { curriculumKey: all[0].key } }))
      .title,
    "Edited by teacher",
  );
  const t = await db.problem.findUniqueOrThrow({
    where: { id: teacher.id },
    include: { tests: true },
  });
  assert.equal(t.title, "Teacher");
  assert.equal(t.curriculumKey, null);
  assert.equal(t.tests.length, 1);
  assert.equal(await db.problem.count(), 81);
});

dbTest("back-fills tests only for a problem with zero tests", async () => {
  const db = await freshDb();
  await upsertCurriculum(db, all);
  const a = await db.problem.findUniqueOrThrow({ where: { curriculumKey: all[0].key } });
  const b = await db.problem.findUniqueOrThrow({ where: { curriculumKey: all[1].key } });
  await db.testCase.deleteMany({ where: { problemId: a.id } });
  await db.testCase.deleteMany({
    where: { problemId: b.id, position: { gt: 0 } },
  });
  const r = await upsertCurriculum(db, all);
  assert.deepEqual(r, { created: 0, skipped: 79, backfilled: 1 });
  assert.equal(await db.testCase.count({ where: { problemId: a.id } }), all[0].tests.length);
  assert.equal(await db.testCase.count({ where: { problemId: b.id } }), 1);
});

dbTest("rejects duplicate keys and invalid data without writing", async () => {
  const db = await freshDb();
  await assert.rejects(upsertCurriculum(db, [all[0], { ...all[1], key: all[0].key }]), /Duplicate/);
  await assert.rejects(
    upsertCurriculum(db, [{ ...all[0], title: "" } as CurriculumProblem]),
    /Invalid curriculum entry/,
  );
  await assert.rejects(
    upsertCurriculum(db, [{ ...all[0], key: "Bad Key!" }]),
    /Invalid curriculum/,
  );
  assert.equal(await db.problem.count(), 0);
});

dbTest("never persists the reference solution", async () => {
  const db = await freshDb();
  const secret = "SECRET_SOLUTION_MARKER_12345";
  const entry = { ...all[0], solution: secret };
  await upsertCurriculum(db, [entry]);
  const dump = JSON.stringify([
    await db.problem.findMany(),
    await db.testCase.findMany(),
  ]);
  assert.ok(!dump.includes(secret));
  // And none of the real solutions leaked into any column.
  await upsertCurriculum(db, all);
  const full = JSON.stringify([
    await db.problem.findMany(),
    await db.testCase.findMany(),
  ]);
  for (const e of all)
    if (e.solution.trim().length > 20)
      assert.ok(!full.includes(JSON.stringify(e.solution).slice(1, -1)), e.key);
});

dbTest("stores fields, preserves test order and samples", async () => {
  const db = await freshDb();
  await upsertCurriculum(db, all);
  for (const e of all) {
    const p = await db.problem.findUniqueOrThrow({
      where: { curriculumKey: e.key },
      include: { tests: { orderBy: { position: "asc" } } },
    });
    assert.equal(p.authorId, null);
    assert.deepEqual(p.blocks, []);
    assert.deepEqual(p.languages, e.languages);
    assert.equal(p.grade, e.grade);
    assert.equal(p.lesson, e.lesson);
    assert.equal(p.track, e.track);
    assert.deepEqual(p.tests.map((t) => t.position), e.tests.map((_, i) => i));
    assert.deepEqual(
      p.tests.map((t) => t.expected),
      e.tests.map((t) => t.expected.replace(/\r\n/g, "\n").trim()),
    );
    assert.deepEqual(
      p.tests.map((t) => t.isSample),
      e.tests.map((t) => t.isSample),
    );
    assert.equal(p.tests[0].isSample, true);
    assert.equal(p.tests[1].isSample, true);
  }
});
