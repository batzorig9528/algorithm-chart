import { test } from "node:test";
import assert from "node:assert/strict";
import {
  writeFileSync,
  mkdtempSync,
  rmSync,
  existsSync,
  statSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  runPython,
  runPythonTests,
  spawnSandbox,
  workDirHooks,
  startHooks,
  JudgeAbortedError,
  SandboxBusyError,
  SandboxUnavailableError,
  sandboxSupported,
} from "../lib/judge-python";
import { sameOutput } from "../lib/judge";
import { pythonCurriculum } from "../prisma/curriculum/python";
import { cCurriculum } from "../prisma/curriculum/c";
import {
  clientKey,
  rateLimited,
  rateLimitSize,
} from "../lib/server/rate-limit";

test("runPython prints, reads input() lines and does arithmetic", async () => {
  const run = await runPython(
    "a = int(input())\nb = int(input())\nprint(a + b)\nprint('x', a * b)",
    "3\n4",
  );
  assert.deepEqual(run, { output: ["7", "x 12"] });
  assert.deepEqual((await runPython("print(1)", "")).output, ["1"]);
});

test("runPython reports exceptions briefly and EOF on missing input", async () => {
  const zero = await runPython("print(1 / 0)", "");
  assert.match(zero.error ?? "", /ZeroDivisionError/);
  assert.ok(!(zero.error ?? "").includes("\n"));
  const eof = await runPython("input()\ninput()", "x");
  assert.match(eof.error ?? "", /EOF/);
  const syntax = await runPython("def (:", "");
  assert.ok(syntax.error);
});

test("runPython terminates infinite loops", async () => {
  const start = Date.now();
  const run = await runPython("while True: pass", "", { timeoutMs: 500 });
  assert.equal(run.timedOut, true);
  assert.ok(run.error);
  assert.ok(Date.now() - start < 6000);
});

test("runPython caps huge output", async () => {
  const run = await runPython("while True: print('hello world')", "", {
    maxOutputBytes: 1000,
    timeoutMs: 5000,
  });
  assert.ok(run.error);
  assert.ok(!run.timedOut);
  assert.ok(run.output.join("\n").length <= 1100);
});

test("runPython survives memory bombs without crashing the process", async () => {
  for (const code of ["s = 'a'\nwhile True: s = s + s", "x = [0] * 10**9"]) {
    const run = await runPython(code, "", { timeoutMs: 5000 });
    assert.ok(run.error);
  }
  assert.deepEqual((await runPython("print(2)", "")).output, ["2"]);
});

test("runPython gives no files, os or JS access", async () => {
  for (const code of [
    "import os\nprint(os.getcwd())",
    "import subprocess",
    "import js",
    "import sys\nprint(sys.modules['os'])",
    "print(open('/etc/passwd').read())",
    "print(open('package.json').read())",
    "print(__import__('os'))",
    "print(eval('1+1'))",
    "exec('print(1)')",
    "print(jsmillis())",
    "print(jseval('1+1'))",
    "print(jseval(\"process.getBuiltinModule('fs').readFileSync('.env','utf8')\"))",
    "print(jseval(\"process.getBuiltinModule('child_process').execSync('id')\"))",
    "print(globals())",
    "print(__builtins__)",
    "print(().__class__.__bases__[0].__subclasses__())",
    "print((lambda: 0).__globals__)",
    "print(getattr(str, 'constructor'))",
    "print(getattr(print, '__proto__'))",
    "import math\nprint(math.constructor)",
  ]) {
    const run = await runPython(code, "");
    assert.ok(run.error, code);
    assert.deepEqual(run.output, [], code);
  }
});

test("the permission model denies fs, child_process and workers even to unsafe code", async () => {
  // Not student code: a probe that tries every escape directly, run in the same
  // sandbox flags. Proves the process layer holds if the Skulpt layer ever fails.
  const dir = mkdtempSync(path.join(tmpdir(), "probe-"));
  const probe = path.join(dir, "probe.cjs");
  writeFileSync(
    probe,
    `
const result = {};
const attempt = (name, fn) => { try { fn(); result[name] = "ALLOWED"; } catch (e) { result[name] = e.code || String(e); } };
attempt("read-env", () => process.getBuiltinModule("fs").readFileSync(${JSON.stringify(path.join(process.cwd(), ".env.example"))}));
attempt("read-passwd", () => require("fs").readFileSync("/etc/passwd"));
attempt("write", () => require("fs").writeFileSync(${JSON.stringify(path.join(dir, "x"))}, "x"));
attempt("exec", () => require("child_process").execSync("id"));
attempt("spawn", () => require("child_process").spawn("id"));
attempt("worker", () => new (require("worker_threads").Worker)("1", { eval: true }));
attempt("env", () => { if (process.env.PATH || process.env.DATABASE_URL || process.env.HOME) throw new Error("env leaked"); });
process.stdout.write(JSON.stringify(result));
`,
  );
  const child = spawnSandbox(probe);
  let out = "";
  child.stdout!.on("data", (c) => (out += c));
  await new Promise((resolve) => child.on("exit", resolve));
  const result = JSON.parse(out);
  for (const key of [
    "read-env",
    "read-passwd",
    "write",
    "exec",
    "spawn",
    "worker",
  ])
    assert.equal(result[key], "ERR_ACCESS_DENIED", key);
  assert.equal(result.env, "ALLOWED"); // env was scrubbed: the check did not throw
});

test("failing programs report an error (stdin echo is masked for hidden tests by judgeSubmission)", async () => {
  for (const code of [
    "raise Exception(input())",
    "int(input())",
    "print(input())\nraise ValueError(input())",
  ]) {
    const run = await runPython(code, "SECRET-42\nSECRET-43");
    assert.ok(run.error, code);
  }
});

test("stdin lines: trailing newline is not an extra line, extra input() is EOFError", async () => {
  const run = await runPython("print(input())\nprint(input())", "a\nb\n");
  assert.deepEqual(run, { output: ["a", "b"] });
  const eof = await runPython("input()\ninput()\ninput()", "a\nb\n");
  assert.match(eof.error ?? "", /^EOFError/);
  assert.doesNotMatch(eof.error ?? "", /constructor/);
  const caught = await runPython(
    "try:\n    input()\nexcept EOFError:\n    print('eof')",
    "",
  );
  assert.deepEqual(caught.output, ["eof"]);
});

test("runPythonTests gives every test a fresh state and only the timed-out test fails", async () => {
  const state = await runPythonTests(
    "import random\nprint(random.randint(5, 5), input())",
    ["a", "b"],
  );
  assert.deepEqual(state, [{ output: ["5 a"] }, { output: ["5 b"] }]);
  const loop = await runPythonTests(
    "if input() == 'x':\n    while True: pass\nprint('ok')",
    ["y", "x", "y", "y"],
    { timeoutMs: 400 },
  );
  assert.deepEqual(loop[0], { output: ["ok"] });
  assert.equal(loop[1].timedOut, true);
  // A time-out does not change what later tests do (no stop-after-failure oracle).
  for (const r of loop.slice(2)) assert.deepEqual(r, { output: ["ok"] });
  assert.deepEqual(await runPythonTests("print(1)", []), []);
});

test("hidden stdin cannot reach a later test through sys limits or any other state", async () => {
  // Exact repro of the earlier leak: hidden inputs first, a sample last.
  const code = [
    "import sys",
    "n = int(input())",
    "try:",
    "    sys.setExecutionLimit(n)",
    "except Exception as e:",
    "    print('no knob')",
    "try:",
    "    print(sys.getExecutionLimit())",
    "except Exception as e:",
    "    print('no getter')",
  ].join("\n");
  const runs = await runPythonTests(code, ["4242424", "5353535", "7"]);
  const json = JSON.stringify(runs);
  assert.ok(!json.includes("4242424"), json);
  assert.ok(!json.includes("5353535"), json);
  assert.deepEqual(runs[2].output, ["no knob", "no getter"]);
  // And no other Python-visible mutable limit knob exists.
  const knobs = await runPython(
    [
      "import sys",
      "for n in ['setExecutionLimit','getExecutionLimit','setYieldLimit','getYieldLimit','resetTimeout','debug','setrecursionlimit']:",
      "    print(n, hasattr(sys, n))",
    ].join("\n"),
    "",
  );
  for (const line of knobs.output)
    assert.match(line, /False$/, line);
});

test("a total budget fails the tests that did not get to run", async () => {
  const runs = await runPythonTests("while True: pass", ["a", "b", "c", "d"], {
    timeoutMs: 300,
    totalMs: 700,
  });
  assert.equal(runs.length, 4);
  for (const r of runs) assert.equal(r.error, "Хугацаа хэтэрлээ.");
});

test("a correct program printing 64KB per test passes across 30 tests", async () => {
  const line = "я".repeat(32); // 2 bytes per char
  const code = `for i in range(1000):\n    print('${line}')`; // ~65 KB with newlines
  const stdins = Array.from({ length: 30 }, () => "");
  const runs = await runPythonTests(code, stdins, {
    totalMs: 60000,
    maxOutputBytes: 80 * 1024,
  });
  assert.equal(runs.length, 30);
  for (const r of runs) {
    assert.equal(r.error, undefined);
    assert.equal(r.output.length, 1000);
  }
});

test("sandboxSupported gates on Node >= 22.13 and the permission flag", () => {
  const flags = new Set(["--permission"]);
  assert.equal(sandboxSupported("22.13.0", flags), true);
  assert.equal(sandboxSupported("22.19.0", flags), true);
  assert.equal(sandboxSupported("24.0.1", flags), true);
  assert.equal(sandboxSupported("22.12.9", flags), false);
  assert.equal(sandboxSupported("20.18.0", flags), false);
  assert.equal(sandboxSupported("22.13.0", new Set()), false);
  assert.equal(sandboxSupported("garbage", flags), false);
  assert.ok(new SandboxUnavailableError().message.length > 0);
});

test("the child ends itself on the execution limit, even for an uncatchable-looking loop", async () => {
  // Parent plays dead: it only waits for the child to exit by itself.
  for (const code of [
    "while True: pass",
    "def f(): pass\nwhile True: f()",
    "def f(n):\n    return f(n + 1) if n < 0 else 0\nwhile True: f(0)",
    "x = [0 for i in iter(int, 1) if i]",
    "while True:\n    try:\n        while True: pass\n    except:\n        pass",
  ]) {
    const child = spawnSandbox(undefined, 20);
    let out = "";
    child.stdout!.on("data", (c) => (out += c));
    const exited = new Promise<{ code: number | null; signal: string | null }>(
      (resolve) => child.on("exit", (code, signal) => resolve({ code, signal })),
    );
    await new Promise((r) => child.stdout!.once("data", r)); // ready
    child.stdin!.write(
      JSON.stringify({ code, lines: [], maxOutputBytes: 1000, timeoutMs: 300 }) +
        "\n",
    );
    const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
    const info = await exited;
    clearTimeout(timer);
    // Every program above loops forever, so only the Skulpt limit (exit 5) ends it.
    assert.equal(info.code, 5, `${code}: ${JSON.stringify(info)} ${out}`);
    assert.notEqual(info.signal, "SIGKILL", code);
  }
});

test("children die with a SIGKILLed parent (Skulpt limit and CPU limit backstop)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "orphan-"));
  const script = path.join(dir, "parent.mts");
  const sandbox = path.resolve("lib/judge-python.ts");
  writeFileSync(
    script,
    `
import { spawnSandbox } from ${JSON.stringify(sandbox)};
const codes = JSON.parse(process.argv[2]);
const pids = [];
for (const code of codes) {
  const child = spawnSandbox(undefined, 4);
  child.stdout!.once("data", () => {
    child.stdin!.write(JSON.stringify({ code, lines: [], maxOutputBytes: 1000, timeoutMs: 1000 }) + "\\n");
  });
  pids.push(child.pid);
}
console.log(JSON.stringify(pids));
setInterval(() => {}, 1000);
`,
  );
  try {
    // A Python loop (Skulpt limit) and a native-heavy huge pow (CPU backstop).
    const codes = ["while True: pass", "print(7 ** (10 ** 9))"];
    const parent = spawn(
      process.execPath,
      ["--import", "tsx", script, JSON.stringify(codes)],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] },
    );
    const pids = await new Promise<number[]>((resolve, reject) => {
      let buf = "";
      parent.stdout!.on("data", (c) => {
        buf += c;
        if (buf.includes("\n")) resolve(JSON.parse(buf));
      });
      parent.on("exit", () => reject(new Error("parent exited early")));
    });
    assert.equal(pids.length, 2);
    await new Promise((r) => setTimeout(r, 1500)); // both children are running
    for (const pid of pids) assert.doesNotThrow(() => process.kill(pid, 0));
    parent.kill("SIGKILL");
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const start = Date.now();
    while (pids.some(alive) && Date.now() - start < 12000)
      await new Promise((r) => setTimeout(r, 200));
    const left = pids.filter(alive);
    for (const pid of left) process.kill(pid, "SIGKILL"); // never leave strays
    assert.deepEqual(left, [], "orphaned sandbox children survived");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the sandbox queue is capped and then answers busy", async () => {
  const hold = () =>
    runPython("while True: pass", "", { timeoutMs: 7000, totalMs: 7000 });
  const held = [hold(), hold(), hold()];
  await new Promise((r) => setTimeout(r, 300));
  const start = Date.now();
  await assert.rejects(runPython("print(1)", ""), SandboxBusyError);
  assert.ok(Date.now() - start < 6500);
  await Promise.all(held);
  assert.deepEqual((await runPython("print(1)", "")).output, ["1"]);
});

test("a work dir that cannot be created fails closed and never removes tmpdir", async () => {
  const marker = path.join(tmpdir(), `py-judge-marker-${process.pid}`);
  writeFileSync(marker, "x");
  const original = workDirHooks.mkdtemp;
  workDirHooks.reset();
  workDirHooks.mkdtemp = () => {
    throw new Error("disk full");
  };
  try {
    assert.throws(() => spawnSandbox(), SandboxUnavailableError);
    await assert.rejects(runPython("print(1)", ""), SandboxUnavailableError);
    assert.ok(existsSync(tmpdir()));
    assert.ok(existsSync(marker));
  } finally {
    workDirHooks.mkdtemp = original;
    rmSync(marker, { force: true });
  }
  assert.deepEqual((await runPython("print(3)", "")).output, ["3"]); // recovers
});

// Load-robust: the queue wait and per-test limit are injected (production constants
// stay), so a busy CI host cannot turn this into a "server busy" failure.
test("100 quick runs all return their result (no lost output on exit)", { timeout: 300_000 }, async () => {
  const runs = await Promise.all(
    Array.from({ length: 100 }, () =>
      runPython("print(1)", "", {
        queueWaitMs: 240_000,
        timeoutMs: 20_000,
        totalMs: 120_000,
      }),
    ),
  );
  for (const r of runs) assert.deepEqual(r, { output: ["1"] });
});

test("a slow child start does not count against the per-test time limit", async () => {
  // Simulates a starved host: the child becomes ready 900 ms late, the limit is
  // 500 ms and the program takes far less. It must still pass (limit runs from ready).
  startHooks.delayMs = 900;
  try {
    const run = await runPython("print(7)", "", {
      timeoutMs: 500,
      totalMs: 20_000,
    });
    assert.deepEqual(run, { output: ["7"] });
  } finally {
    startHooks.delayMs = 0;
  }
});

test("a work dir removed by a tmp cleaner is replaced by a fresh mkdtemp dir", async () => {
  await runPython("print(1)", "");
  const before = workDirHooks.current();
  assert.ok(before);
  rmSync(before, { recursive: true, force: true });
  assert.deepEqual((await runPython("print(2)", "")).output, ["2"]);
  const after = workDirHooks.current();
  assert.ok(after && after !== before, "a new directory, not the old name");
  assert.ok(existsSync(after));
  assert.equal(statSync(after).mode & 0o777, 0o700);
  assert.ok(!existsSync(before));
});

test("a queued waiter leaves the queue when its request is aborted", async () => {
  const hold = () =>
    runPython("while True: pass", "", { timeoutMs: 1500, totalMs: 1500 });
  const held = [hold(), hold(), hold()];
  await new Promise((r) => setTimeout(r, 300));
  const ac = new AbortController();
  const waiting = runPython("print(1)", "", { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(waiting, JudgeAbortedError);
  await Promise.all(held);
  assert.deepEqual((await runPython("print(1)", "")).output, ["1"]);
});

test("execution order only changes when tests run, not where results land", async () => {
  const runs = await runPythonTests("print(input())", ["a", "b", "c"], {
    order: [2, 0, 1],
  });
  assert.deepEqual(runs.map((r) => r.output[0]), ["a", "b", "c"]);
});

test("python rate-limit keys survive a flood of anonymous keys", () => {
  rateLimited("python:77", 1, 60_000, 0);
  for (let i = 0; i < 12_000; i++) rateLimited(`ip:flood${i}`, 5, 60_000, 1);
  assert.equal(rateLimited("python:77", 1, 60_000, 2), true);
});

test("rateLimited is capped and evicts the oldest keys", () => {
  for (let i = 0; i < 12_000; i++) rateLimited(`cap${i}`, 5, 60_000, i);
  assert.ok(rateLimitSize() <= 20_000); // two maps, each capped at 10_000
});

test("clientKey prefers x-real-ip, then the last x-forwarded-for entry", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(clientKey(h({ "x-real-ip": "1.1.1.1" })), "ip:1.1.1.1");
  assert.equal(
    clientKey(h({ "x-forwarded-for": "6.6.6.6, 2.2.2.2" })),
    "ip:2.2.2.2",
  );
  assert.notEqual(
    clientKey(h({ "user-agent": "a" })),
    clientKey(h({ "user-agent": "b" })),
  );
});

test("rateLimited allows max hits per window then resets", () => {
  assert.equal(rateLimited("k", 2, 1000, 0), false);
  assert.equal(rateLimited("k", 2, 1000, 1), false);
  assert.equal(rateLimited("k", 2, 1000, 2), true);
  assert.equal(rateLimited("other", 2, 1000, 2), false);
  assert.equal(rateLimited("k", 2, 1000, 1500), false);
});

// Guards against Skulpt drift. One fresh child per test, so the default run checks a
// deterministic subset per problem (all samples + the first hidden test); the full
// CPython check of every test stays in `npm run verify:curriculum`. Set
// RUN_FULL_CURRICULUM=1 to run every test under Skulpt too.
// Limits are injected generously so a loaded host cannot fail a correct solution.
test("all curriculum reference solutions pass under server Skulpt", { timeout: 900_000 }, async () => {
  const problems = [...pythonCurriculum, ...cCurriculum];
  assert.ok(problems.length > 0);
  const full = process.env.RUN_FULL_CURRICULUM === "1";
  const failures: string[] = [];
  let nextIndex = 0;
  const worker = async () => {
    for (let p = problems[nextIndex++]; p; p = problems[nextIndex++]) {
      const hidden = p.tests.findIndex((t) => !t.isSample);
      const picked = p.tests
        .map((t, i) => i)
        .filter((i) => full || p.tests[i].isSample || i === hidden);
      const runs = await runPythonTests(
        p.solution,
        picked.map((i) => p.tests[i].input),
        {
          totalMs: 120_000,
          timeoutMs: 10_000,
          queueWaitMs: 300_000,
        },
      );
      for (const [n, i] of picked.entries()) {
        const run = runs[n];
        if (run.error || !sameOutput(run.output, p.tests[i].expected))
          failures.push(`${p.key}#${i}: ${run.error ?? run.output.join("|")}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  assert.deepEqual(failures, []);
});
