import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableGrades,
  curriculumLabel,
  filterAndSortProblems,
  DEFAULT_FILTER,
} from "../lib/problem-filter";
import type { Problem } from "../types/problem";

const mk = (id: number, o: Partial<Problem> = {}) =>
  ({
    id,
    title: `p${id}`,
    languages: ["blocks"],
    grade: null,
    lesson: null,
    track: null,
    ...o,
  }) as Problem;

const data = [
  mk(5, { grade: 7, lesson: 2, track: "python" }),
  mk(1),
  mk(4, { grade: 6, lesson: 3, track: "c" }),
  mk(3, { grade: 6, lesson: 1, track: "python" }),
  mk(2),
  mk(6, { grade: 7, lesson: null, track: "python" }),
];
const ids = (ps: Problem[]) => ps.map((p) => p.id);

test("default: existing order first, then curriculum by grade/lesson", () => {
  assert.deepEqual(ids(filterAndSortProblems(data, DEFAULT_FILTER)), [
    1, 2, 3, 4, 5, 6,
  ]);
});
test("track filters", () => {
  const f = (track: "python" | "c" | "blocks") =>
    ids(filterAndSortProblems(data, { track, grade: null }));
  assert.deepEqual(f("python"), [3, 5, 6]);
  assert.deepEqual(f("c"), [4]);
  assert.deepEqual(f("blocks"), [1, 2]);
});
test("grade filter combines with track", () => {
  assert.deepEqual(
    ids(filterAndSortProblems(data, { track: "all", grade: 7 })),
    [5, 6],
  );
  assert.deepEqual(
    ids(filterAndSortProblems(data, { track: "c", grade: 7 })),
    [],
  );
});
test("grades derived from data; input not mutated; labels", () => {
  assert.deepEqual(availableGrades(data), [6, 7]);
  assert.equal(data[0].id, 5);
  assert.equal(curriculumLabel(data[3]), "6-р анги · Хичээл 1");
  assert.equal(curriculumLabel(data[1]), null);
});
test("C-track problems (no grade) get a topic label", () => {
  assert.equal(
    curriculumLabel(mk(9, { track: "c", lesson: 4 })),
    "C хэл · Сэдэв 4",
  );
  assert.equal(curriculumLabel(mk(9, { track: "c" })), null);
  assert.equal(curriculumLabel(mk(9, { track: "python", lesson: 4 })), null);
});
