export type CurriculumTest = { input: string; expected: string; isSample: boolean };

export type CurriculumProblem = {
  key: string;
  grade: number | null;
  lesson: number;
  track: "python" | "c";
  title: string;
  description: string;
  inputFormat: string;
  outputFormat: string;
  level: string;
  tag: string;
  languages: ("blocks" | "python")[];
  starterCode: { python: string };
  tests: CurriculumTest[];
  // Python reference solution, used only by scripts/verify-curriculum.ts.
  solution: string;
};
