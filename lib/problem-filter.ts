import type { Problem } from "@/types/problem";

export type TrackFilter = "all" | "python" | "c" | "blocks";
export type ProblemFilter = { track: TrackFilter; grade: number | null };
export const DEFAULT_FILTER: ProblemFilter = { track: "all", grade: null };

const isCurriculum = (p: Problem) => p.grade !== null;

/** Distinct grades present in the data, ascending. */
export function availableGrades(problems: Problem[]): number[] {
  const grades = new Set<number>();
  for (const p of problems) if (p.grade !== null) grades.add(p.grade);
  return [...grades].sort((a, b) => a - b);
}

export function matchesFilter(p: Problem, f: ProblemFilter): boolean {
  if (f.track === "blocks" && p.track !== null) return false;
  if ((f.track === "python" || f.track === "c") && p.track !== f.track)
    return false;
  if (f.grade !== null && p.grade !== f.grade) return false;
  return true;
}

/**
 * Non-curriculum problems first in their original order (by id), then
 * curriculum problems by grade, lesson, id. Deterministic and non-mutating.
 */
export function sortProblems(problems: Problem[]): Problem[] {
  return [...problems].sort((a, b) => {
    const ca = isCurriculum(a);
    const cb = isCurriculum(b);
    if (ca !== cb) return ca ? 1 : -1;
    if (ca && cb) {
      const g = (a.grade as number) - (b.grade as number);
      if (g) return g;
      const l = (a.lesson ?? 1e9) - (b.lesson ?? 1e9);
      if (l) return l;
    }
    return a.id - b.id;
  });
}

export function filterAndSortProblems(
  problems: Problem[],
  f: ProblemFilter,
): Problem[] {
  return sortProblems(problems.filter((p) => matchesFilter(p, f)));
}

export function curriculumLabel(p: Problem): string | null {
  if (p.grade === null)
    return p.track === "c" && p.lesson !== null ? `C хэл · Сэдэв ${p.lesson}` : null;
  return p.lesson === null
    ? `${p.grade}-р анги`
    : `${p.grade}-р анги · Хичээл ${p.lesson}`;
}
