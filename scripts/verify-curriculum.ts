// Validates every curriculum entry like the API would (parseProblemInput) and
// runs every reference solution against its tests with local python3.
// Usage: npm run verify:curriculum
import { spawnSync } from "node:child_process";
import { sameOutput } from "../lib/judge";
import { parseProblemInput } from "../lib/server/problems";
import { pythonCurriculum } from "../prisma/curriculum/python";
import { cCurriculum } from "../prisma/curriculum/c";
import { examples } from "../lib/examples";
import type { CurriculumProblem } from "../prisma/curriculum/types";

const all: CurriculumProblem[] = [...pythonCurriculum, ...cCurriculum];
const failures: string[] = [];
const keys = new Set<string>();
const titles = new Map<string, string>();
const testSets = new Map<string, string>();
const solutions = new Map<string, string>();
const counts = new Map<string, number>();
let testsRun = 0;

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
// Starter problems (lib/examples.ts) are seeded too: curriculum titles must not clash.
for (const ex of examples) titles.set(norm(ex.title), `starter "${ex.title}"`);
// Strip string literals and comments so only real code is inspected.
const codeOnly = (src: string) =>
  src.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#.*$/gm, '""');

function remember(map: Map<string, string>, value: string, p: CurriculumProblem, what: string) {
  const other = map.get(value);
  if (other) failures.push(`${p.key}: ${what} duplicates ${other}`);
  else map.set(value, p.key);
}

for (const p of all) {
  if (keys.has(p.key)) failures.push(`${p.key}: duplicate key`);
  keys.add(p.key);
  const group = `${p.track}${p.grade ? ` grade ${p.grade}` : ""}`;
  counts.set(group, (counts.get(group) ?? 0) + 1);

  // Same validation as the API, converted the way the seeder would send it.
  const parsed = parseProblemInput(
    {
      title: p.title,
      description: p.description,
      inputFormat: p.inputFormat,
      outputFormat: p.outputFormat,
      level: p.level,
      tag: p.tag,
      languages: p.languages,
      starterCode: p.starterCode,
      grade: p.grade,
      lesson: p.lesson,
      track: p.track,
      curriculumKey: p.key,
      tests: p.tests,
    },
    { allowCurriculumKey: true },
  );
  if (!parsed.ok) failures.push(`${p.key}: parseProblemInput: ${parsed.error}`);

  const prefix = p.track === "c" ? "c" : `py-${p.grade}`;
  const expectedKey = `${prefix}-${String(p.lesson).padStart(2, "0")}-`;
  if (!p.key.startsWith(expectedKey))
    failures.push(`${p.key}: key must start with ${expectedKey}`);
  if (p.track === "c" && p.grade !== null)
    failures.push(`${p.key}: c track must not have a grade`);
  if (p.track === "python" && !p.grade)
    failures.push(`${p.key}: python track needs a grade`);

  if (p.tests.length < 3 || p.tests.length > 6)
    failures.push(`${p.key}: needs 3-6 tests, has ${p.tests.length}`);
  if (p.tests.filter((t) => t.isSample).length < 2)
    failures.push(`${p.key}: needs at least 2 samples`);
  if (!p.starterCode.python) failures.push(`${p.key}: missing python starter`);
  if (norm(p.starterCode.python ?? "") === norm(p.solution))
    failures.push(`${p.key}: starter equals solution`);
  if (/\b(?:import|from)\s+(?:random|time|datetime)\b/.test(codeOnly(p.solution)))
    failures.push(`${p.key}: solution must be deterministic`);
  if (p.track === "c" && !/stdin/.test(p.description))
    failures.push(`${p.key}: c description must say the check is language-neutral`);

  remember(titles, norm(p.title), p, "title");
  remember(
    testSets,
    JSON.stringify(p.tests.map((t) => [norm(t.input), norm(t.expected)]).sort()),
    p,
    "test set",
  );
  remember(solutions, norm(p.solution), p, "solution");

  p.tests.forEach((t, i) => {
    testsRun++;
    const r = spawnSync("python3", ["-I", "-c", p.solution], {
      input: t.input + "\n",
      encoding: "utf8",
      timeout: 5000,
    });
    if (r.error || r.status !== 0) {
      failures.push(
        `${p.key} test ${i + 1}: ${r.error?.message ?? r.stderr.trim()}`,
      );
    } else if (!sameOutput([r.stdout], t.expected)) {
      failures.push(
        `${p.key} test ${i + 1}: expected ${JSON.stringify(t.expected)}, got ${JSON.stringify(r.stdout)}`,
      );
    }
  });
}

// Every C topic 1-17 must keep at least one problem.
for (let lesson = 1; lesson <= 17; lesson++)
  if (!cCurriculum.some((p) => p.lesson === lesson))
    failures.push(`c topic ${lesson} has no problem`);

for (const [group, n] of [...counts].sort()) console.log(`${group}: ${n}`);
console.log(`problems: ${all.length}, tests run: ${testsRun}`);
if (failures.length) {
  console.error(`FAILED (${failures.length}):\n` + failures.join("\n"));
  process.exit(1);
}
console.log("OK");
