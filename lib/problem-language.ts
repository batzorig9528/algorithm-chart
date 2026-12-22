import type {
  Problem,
  ProblemLanguage,
  SubmitResult,
  TestOutcome,
} from "@/types/problem";
import type { Block } from "@/lib/flow";

// Languages a student can actually solve in today ("c" is not judged yet). This is
// the one list the server judge (JUDGED_LANGUAGES) and the editor tabs share.
export type SolveLanguage = "blocks" | "python";
export const SOLVE_LANGUAGES: SolveLanguage[] = ["blocks", "python"];
export const JUDGED_LANGUAGES = SOLVE_LANGUAGES;
export const LANGUAGE_LABELS: Record<ProblemLanguage, string> = {
  blocks: "Блок",
  python: "Python",
  c: "C (шалгагдахгүй)",
};
// Max length of one Python submission and of one starter code (server + client).
export const MAX_CODE_LENGTH = 20000;
// Used for every 429 answer by the server and shown by the client.
export const RATE_LIMIT_MESSAGE =
  "Хэт олон оролдлого байна. Түр хүлээгээд дахин оролдоно уу.";

// A problem without a languages field behaves as blocks-only, as before.
export function solveTabs(
  languages: ProblemLanguage[] | undefined,
): SolveLanguage[] {
  if (!languages) return ["blocks"];
  return SOLVE_LANGUAGES.filter((l) => languages.includes(l));
}
export const defaultSolveLanguage = (
  languages: ProblemLanguage[] | undefined,
): SolveLanguage | null => solveTabs(languages)[0] ?? null;

export const draftKey = (problemId: number, language: SolveLanguage) =>
  `problem-draft:${problemId}:${language}`;

export function submitBody(
  language: SolveLanguage,
  blocks: Block[],
  code: string,
) {
  return language === "python" ? { language, code } : { language, blocks };
}

export const PYTHON_LOGIN_NOTICE = "Python код шалгахын тулд нэвтэрнэ үү";
export const TOO_LARGE_MESSAGE =
  "Хүсэлт хэт том байна. Кодоо богиносгоод дахин оролдоно уу.";
export const BUSY_MESSAGE =
  "Сервер завгүй эсвэл шалгагч түр ажиллахгүй байна. Кодоо хадгалсан, түр хүлээгээд дахин оролдоно уу.";
export const GOT_LIMIT = 200;

export function submitErrorMessage(status: number, error?: string) {
  if (status === 401) return `${PYTHON_LOGIN_NOTICE}.`;
  if (status === 413) return TOO_LARGE_MESSAGE;
  if (status === 429) return RATE_LIMIT_MESSAGE;
  if (status === 503) return BUSY_MESSAGE;
  return error || "Шалгаж чадсангүй.";
}

// Long judge output is cut for display only.
export function clip(text: string, max = GOT_LIMIT) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function nextTab(
  tabs: SolveLanguage[],
  current: SolveLanguage,
  key: string,
): SolveLanguage | null {
  const i = tabs.indexOf(current);
  if (i < 0 || tabs.length < 2) return null;
  if (key === "ArrowRight" || key === "ArrowDown")
    return tabs[(i + 1) % tabs.length];
  if (key === "ArrowLeft" || key === "ArrowUp")
    return tabs[(i - 1 + tabs.length) % tabs.length];
  if (key === "Home") return tabs[0];
  if (key === "End") return tabs[tabs.length - 1];
  return null;
}

export const starterFor = (
  problem: Pick<Problem, "starterCode"> | null,
  language: SolveLanguage,
) => problem?.starterCode?.[language] ?? "";

const flat = (s?: string) => (s === undefined ? s : clip(s.replace(/\n/g, ", ")));
export function outcomeLine(r: TestOutcome) {
  const name = r.sample ? `Тест ${r.index + 1}` : `Нууц тест ${r.index + 1}`;
  if (r.passed) return { type: "success" as const, text: `${name} ✓` };
  // Hidden tests never show details, whatever the server sent.
  const detail = !r.sample
    ? ""
    : r.error
      ? ` — ${clip(r.error)}`
      : r.sample
      ? ` — оролт: ${flat(r.input)} · хүлээгдсэн: ${flat(r.expected)} · гарсан: ${flat(r.got) || "—"}`
      : "";
  return { type: "error" as const, text: `${name} ✗${detail}` };
}
export function resultLines(data: SubmitResult) {
  return [
    ...data.results.map(outcomeLine),
    data.allPassed
      ? {
          type: "success" as const,
          text: `Бүх тест давлаа (${data.passed}/${data.total}).${
            data.saved
              ? " Бодлого хадгалагдлаа."
              : " Нэвтэрч орвол бодлого хадгалагдана."
          }`,
        }
      : {
          type: "error" as const,
          text: `${data.passed}/${data.total} тест давлаа.`,
        },
  ];
}
