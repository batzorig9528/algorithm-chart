import type { Block } from "@/lib/flow";

// "c" is reserved for the future; it cannot be judged yet.
export const PROBLEM_LANGUAGES = ["blocks", "python", "c"] as const;
export type ProblemLanguage = (typeof PROBLEM_LANGUAGES)[number];
export type StarterCode = Partial<Record<ProblemLanguage, string>>;

export type TestInput = { input: string; expected: string; isSample: boolean };
export type SampleTest = { input: string; expected: string };

export type Problem = {
  id: number;
  title: string;
  description: string;
  inputFormat: string;
  outputFormat: string;
  level: string;
  tag: string;
  blocks: Block[];
  languages: ProblemLanguage[];
  // Omitted from list responses; only the single-problem response has it.
  starterCode?: StarterCode;
  grade: number | null;
  lesson: number | null;
  track: string | null;
  curriculumKey: string | null;
  authorName: string | null;
  createdAt: string;
  testCount: number;
  samples: SampleTest[];
  // Whether the signed-in viewer has passed every test.
  solved: boolean;
};
export type ProblemInput = {
  title: string;
  description: string;
  inputFormat: string;
  outputFormat: string;
  level: string;
  tag: string;
  languages: ProblemLanguage[];
  starterCode: StarterCode;
  grade: number | null;
  lesson: number | null;
  track: string | null;
  curriculumKey: string | null;
  tests: TestInput[];
};

export type TestOutcome = {
  index: number;
  sample: boolean;
  passed: boolean;
  error?: string;
  // Only revealed for sample tests.
  input?: string;
  expected?: string;
  got?: string;
};
export type SubmitResult = {
  passed: number;
  total: number;
  allPassed: boolean;
  loggedIn: boolean;
  saved: boolean;
  results: TestOutcome[];
};
