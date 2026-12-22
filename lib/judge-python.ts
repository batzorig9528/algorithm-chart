import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type PythonRun = {
  output: string[];
  error?: string;
  timedOut?: boolean;
};

export type PythonOptions = {
  // Per test.
  timeoutMs?: number;
  // Whole submission: starting the children AND running every test.
  totalMs?: number;
  maxOutputBytes?: number;
  // Aborting stops the judge between tests and kills the running child.
  signal?: AbortSignal;
  // Execution order (indexes into stdins); results still come back in input order.
  // Tests left out of `order` are not run. Default: 0..n-1.
  order?: number[];
  // How long to wait for a free sandbox slot before SandboxBusyError. Production
  // keeps the default (QUEUE_WAIT_MS); tests under load inject a larger value.
  queueWaitMs?: number;
};

// The sandbox could not be started (unsupported Node, spawn denied, files missing).
// Python is never judged in-process as a fallback: callers answer 503.
export class SandboxUnavailableError extends Error {
  constructor(
    message = "Python шалгагч түр ажиллахгүй байна. Дараа дахин оролдоно уу.",
  ) {
    super(message);
  }
}
// Every sandbox slot stayed busy for too long.
export class SandboxBusyError extends Error {
  constructor() {
    super("Сервер завгүй байна. Түр хүлээгээд дахин оролдоно уу.");
  }
}
// The caller gave up (client disconnected); nothing to answer.
export class JudgeAbortedError extends Error {
  constructor() {
    super("Шалгалт цуцлагдлаа.");
  }
}

// Server-side Python judge. Student code runs in Skulpt inside a separate Node child
// process started with the permission model:
//   node --permission --allow-fs-read=<sandbox script + 2 Skulpt files> ...
// with NO --allow-fs-write / --allow-child-process / --allow-worker, an empty
// environment and an empty working directory. EVERY TEST GETS A FRESH CHILD (about
// 100-250 ms start), so no state can carry hidden test input to a later test. One
// submission holds one concurrency slot for all its tests. Python also gets no JS
// bridge: the sandbox script removes Skulpt's jseval/jsmillis/open/... builtins and
// the sys.set/getExecutionLimit knobs.
//
// Termination layers, outermost first:
//  1. the parent kills the child (SIGKILL) at the per-test time-out;
//  2. the child's Skulpt execution limit (per-test time-out + 1 s) exits the child
//     even if the parent died - it covers Python loops, comprehensions and calls,
//     and it cannot be caught by student code;
//  3. the child runs under `ulimit -t` (RLIMIT_CPU, POSIX): the kernel kills it after
//     a few CPU seconds even inside a native-heavy construct Skulpt never checks
//     (e.g. a huge-int pow). Skipped on Windows;
//  4. the parent SIGKILLs all live children on exit / SIGTERM / SIGINT.
// Only a parent that dies by SIGKILL AND a child stuck in a native call is left to
// layer 3, so an orphan lives at most a few CPU seconds.
//
// SECURITY: network egress is NOT restricted by Node's permission model. Student code
// cannot reach sockets (no JS bridge), but if it ever escaped Skulpt it could connect
// anywhere. Block egress at the platform level (firewall / security group; in
// particular the cloud metadata address 169.254.169.254) - do not rely on this file.
// Other residual risks: memory is bounded only by --max-old-space-size and the
// time-outs. Hidden tests return no error detail at all (see judgeSubmission), so the
// only remaining oracle is TIMING: a test that loops until the per-test cap (2 s)
// takes visibly longer than a wrong answer. That channel is inherent to running
// student code; it is bounded by the 2 s per-test cap, the submission budget, the
// 20/min and one-in-flight per-user limits (and sign-in being required), not removed.
//
// Platform: POSIX only (macOS / Linux). Windows has no `ulimit` backstop and is not
// supported for production; it still works for development without layer 3.
//
// Requires Node >= 22.13 (`--permission`); see sandboxSupported(). Otherwise the
// judge answers 503 instead of running unsandboxed.
const SANDBOX_FILE = "lib/judge-python-sandbox.cjs";
const VENDOR_DIR = "public/pygame/light/vendor";
const VENDOR_FILES = ["skulpt.min.js", "skulpt-stdlib.js"];
const MAX_CONCURRENT = 3;
const QUEUE_WAIT_MS = 5000;
const START_TIMEOUT_MS = 8000;
// JUDGE_DEBUG=1 logs, per test, how long the child took to become ready and to run,
// to tell a genuinely starved host from slow student code. Never logs code or stdin.
const debugLog = (message: string): void => {
  if (process.env.JUDGE_DEBUG === "1") console.error(`[judge-python] ${message}`);
};
// Child -> parent messages are single lines: {output: string[], error?}. A line may
// hold maxOutputBytes of text, and JSON escaping can multiply bytes (control chars
// become \u00XX), so allow a generous factor; counted per line in bytes.
const MESSAGE_FACTOR = 8;
const MESSAGE_SLACK_BYTES = 4096;
// CPU-seconds backstop beyond the per-test time-out (startup + Skulpt load).
const CPU_MARGIN_S = 3;
const EXIT_UNSUPPORTED = 3;
const EXIT_TIME_LIMIT = 5;

export const MIN_NODE = [22, 13] as const;

// Pure so it can be unit-tested: `--permission` exists from Node 22.13 / 23.5.
export function sandboxSupported(
  nodeVersion: string = process.versions.node,
  flags: ReadonlySet<string> = process.allowedNodeEnvironmentFlags,
): boolean {
  const [major = 0, minor = 0] = nodeVersion
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const versionOk =
    major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  return versionOk && flags.has("--permission");
}

const UNSUPPORTED_MESSAGE = `Python шалгагчид Node.js ${MIN_NODE.join(".")} буюу түүнээс дээш хувилбар шаардлагатай. Серверийн Node хувилбарыг шинэчилнэ үү.`;

let active = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(
  signal?: AbortSignal,
  queueWaitMs = QUEUE_WAIT_MS,
): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const leave = () => {
      const i = waiters.indexOf(waiter);
      if (i >= 0) waiters.splice(i, 1);
    };
    const onAbort = () => {
      clearTimeout(timer);
      leave();
      reject(new JudgeAbortedError());
    };
    const waiter = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      leave();
      reject(new SandboxBusyError());
    }, queueWaitMs);
    waiters.push(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function releaseSlot(): void {
  const waiter = waiters.shift();
  if (waiter)
    waiter(); // the slot passes straight to the next waiter
  else active -= 1;
}

// Live children, so the parent can take them down with it (layer 4 above).
const live = new Set<ChildProcess>();
let hooked = false;
function killAll(): void {
  for (const child of live) {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
  live.clear();
}
function hookProcess(): void {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => {
    killAll();
    // Only ever a directory this process created with mkdtempSync.
    if (ownedDir) {
      try {
        rmSync(/*turbopackIgnore: true*/ ownedDir, { recursive: true, force: true });
      } catch {}
    }
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handler = () => {
      killAll();
      // Adding a listener removes Node's default "die on signal"; restore it unless
      // someone else (e.g. the Next.js server) handles the signal.
      if (process.listenerCount(signal) === 1) {
        process.removeListener(signal, handler);
        process.kill(process.pid, signal);
      }
    };
    process.on(signal, handler);
  }
}

// Set ONLY when mkdtempSync succeeded: the one path this module may ever delete.
let ownedDir: string | undefined;
// Test seams: make directory creation fail, inspect the owned directory.
export const workDirHooks = {
  mkdtemp: (prefix: string): string => mkdtempSync(prefix),
  reset: (): void => {
    ownedDir = undefined;
  },
  current: (): string | undefined => ownedDir,
};
// Test seam: simulates a child that is slow to start (a starved host).
export const startHooks = { delayMs: 0 };
// The child's (empty) working directory; recreated if a tmp cleaner removed it.
// Never falls back to a shared directory such as tmpdir(): fail closed instead.
function workDir(): string {
  try {
    // A removed directory is replaced by a NEW mkdtemp one (mode 0700, unpredictable
    // name), never recreated under the old name with the default umask.
    if (!ownedDir || !existsSync(/*turbopackIgnore: true*/ ownedDir)) {
      ownedDir = workDirHooks.mkdtemp(path.join(tmpdir(), "py-judge-"));
    }
  } catch {
    throw new SandboxUnavailableError();
  }
  return ownedDir;
}

let posixShell: boolean | undefined;
const hasPosixShell = (): boolean =>
  (posixShell ??= process.platform !== "win32" && existsSync("/bin/sh"));

// `entry` is only overridden by tests that probe the permission model.
export function spawnSandbox(
  entry?: string,
  cpuSeconds = 10,
): ChildProcess {
  const root = process.cwd();
  let script: string;
  let vendorDir: string;
  let vendorFiles: string[];
  try {
    script = realpathSync(
      entry ?? path.join(/*turbopackIgnore: true*/ root, SANDBOX_FILE),
    );
    vendorDir = realpathSync(path.join(/*turbopackIgnore: true*/ root, VENDOR_DIR));
    vendorFiles = VENDOR_FILES.map((f) =>
      realpathSync(path.join(/*turbopackIgnore: true*/ vendorDir, f)),
    );
  } catch {
    throw new SandboxUnavailableError();
  }
  // --allow-fs-read takes a comma list and understands '*': a path holding either
  // could widen the grant, so refuse to start.
  if ([script, ...vendorFiles].some((f) => /[,*]/.test(f)))
    throw new SandboxUnavailableError();
  const nodeArgs = [
    "--permission",
    `--allow-fs-read=${script}`,
    ...vendorFiles.map((f) => `--allow-fs-read=${f}`),
    "--max-old-space-size=96",
    "--max-semi-space-size=4",
    "--no-experimental-fetch",
    "--no-experimental-websocket",
    script,
    vendorDir,
  ];
  // RLIMIT_CPU through the shell: a failing `ulimit` only skips this backstop.
  const posix = hasPosixShell();
  const [command, args] = posix
    ? [
        "/bin/sh",
        [
          "-c",
          `ulimit -t ${Math.max(1, Math.ceil(cpuSeconds))} 2>/dev/null; exec "$0" "$@"`,
          process.execPath,
          ...nodeArgs,
        ],
      ]
    : [process.execPath, nodeArgs];
  hookProcess();
  const child = spawn(command, args, {
    cwd: workDir(),
    env: {} as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  live.add(child);
  child.on("exit", () => live.delete(child));
  return child;
}

const TIMEOUT: PythonRun = {
  output: [],
  error: "Хугацаа хэтэрлээ.",
  timedOut: true,
};

type Message = { ready?: boolean; output?: string[]; error?: string };

// Runs one test in one fresh child. Resolves with the result; throws
// SandboxUnavailableError if the child never became ready.
async function runOne(
  code: string,
  stdin: string,
  timeoutMs: number,
  maxOutputBytes: number,
  deadline: number,
  signal?: AbortSignal,
): Promise<PythonRun> {
  let child: ChildProcess;
  const spawnedAt = Date.now();
  try {
    child = spawnSandbox(undefined, timeoutMs / 1000 + CPU_MARGIN_S);
  } catch {
    throw new SandboxUnavailableError();
  }
  const maxLineBytes = maxOutputBytes * MESSAGE_FACTOR + MESSAGE_SLACK_BYTES;
  let buffer = "";
  let lineBytes = 0;
  let exited = false;
  let exitInfo: { code: number | null; signal: string | null } | undefined;
  const inbox: Message[] = [];
  let wake: (() => void) | undefined;
  const notify = () => {
    const w = wake;
    wake = undefined;
    w?.();
  };
  const onAbort = () => {
    child.kill("SIGKILL");
    notify();
  };
  signal?.addEventListener("abort", onAbort);
  try {
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      // Bytes of the line being assembled (not cumulative over the child's life).
      let rest = chunk;
      for (;;) {
        const nl = rest.indexOf("\n");
        const part = nl < 0 ? rest : rest.slice(0, nl);
        lineBytes += Buffer.byteLength(part);
        if (lineBytes > maxLineBytes) {
          child.kill("SIGKILL");
          buffer = "";
          return;
        }
        buffer += part;
        if (nl < 0) break;
        try {
          inbox.push(JSON.parse(buffer));
        } catch {
          child.kill("SIGKILL");
        }
        buffer = "";
        lineBytes = 0;
        rest = rest.slice(nl + 1);
      }
      notify();
    });
    child.stdin!.on("error", () => {});
    child.on("error", () => {
      exited = true;
      notify();
    });
    // 'close' (not 'exit'): it fires only after stdout has been fully read, so a
    // result written just before the child exited is never lost.
    child.on("close", (exitCode, exitSignal) => {
      exited = true;
      exitInfo = { code: exitCode, signal: exitSignal };
      notify();
    });

    // Next message from the child, or null on exit / time-out / abort.
    const nextMessage = async (ms: number): Promise<Message | null> => {
      const until = Date.now() + ms;
      for (;;) {
        if (signal?.aborted) throw new JudgeAbortedError();
        const message = inbox.shift();
        if (message) return message;
        const left = until - Date.now();
        if (exited || left <= 0) return null;
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
      }
    };

    if (startHooks.delayMs > 0)
      await new Promise((r) => setTimeout(r, startHooks.delayMs));
    const ready = await nextMessage(
      Math.min(START_TIMEOUT_MS, Math.max(0, deadline - Date.now())),
    );
    if (!ready?.ready) {
      if (Date.now() >= deadline) {
        console.error("Python judge budget exhausted while starting a child");
        return TIMEOUT; // budget gone while starting
      }
      if (exitInfo?.code === EXIT_UNSUPPORTED)
        throw new SandboxUnavailableError(UNSUPPORTED_MESSAGE);
      throw new SandboxUnavailableError();
    }

    // The per-test time limit (here and in the child, Sk.execStart) starts NOW, when
    // the child reported ready - a slow spawn under load never counts against the
    // student's 2 s; it only eats the submission budget (`deadline`).
    const readyAt = Date.now();
    debugLog(`ready after ${readyAt - spawnedAt} ms`);
    // Drop the trailing empty element: "a\nb\n" holds two lines, so a third
    // input() raises EOFError like real Python.
    const lines = stdin.split("\n");
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    try {
      child.stdin!.write(
        JSON.stringify({ code, lines, maxOutputBytes, timeoutMs }) + "\n",
      );
    } catch {}

    const message = await nextMessage(
      Math.max(0, Math.min(timeoutMs, deadline - Date.now())),
    );
    debugLog(
      `run ${Date.now() - readyAt} ms (limit ${timeoutMs}), ${
        message ? "result" : exited ? `exit ${exitInfo?.code}/${exitInfo?.signal}` : "killed at limit"
      }`,
    );
    if (message && Array.isArray(message.output))
      return {
        output: message.output,
        ...(typeof message.error === "string" ? { error: message.error } : {}),
      };
    if (exited) {
      if (exitInfo?.code === EXIT_TIME_LIMIT) return TIMEOUT;
      const oom =
        exitInfo?.signal === "SIGABRT" ||
        exitInfo?.code === 134 ||
        exitInfo?.code === 133;
      return {
        output: [],
        error: oom
          ? "Санах ой хэтэрлээ."
          : "Python ажиллуулахад алдаа гарлаа.",
      };
    }
    return TIMEOUT;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    child.kill("SIGKILL");
    live.delete(child);
  }
}

// Runs `code` once per stdin text, each in its own fresh sandbox child, and returns
// one result per input. Throws SandboxUnavailableError / SandboxBusyError /
// JudgeAbortedError. A time-out or crash fails only that test, so a hidden test
// cannot tell later tests anything by making the run stop; tests the shared budget
// has no time left for fail as timed out.
export async function runPythonTests(
  code: string,
  stdins: string[],
  {
    timeoutMs = 2000,
    totalMs = 10000,
    maxOutputBytes = 64 * 1024,
    signal,
    order,
    queueWaitMs,
  }: PythonOptions = {},
): Promise<PythonRun[]> {
  if (stdins.length === 0) return [];
  if (!sandboxSupported())
    throw new SandboxUnavailableError(UNSUPPORTED_MESSAGE);
  if (signal?.aborted) throw new JudgeAbortedError();
  await acquireSlot(signal, queueWaitMs); // waits at most QUEUE_WAIT_MS, then SandboxBusyError
  // Starting the children counts inside the budget, so a submission holds its slot
  // for at most totalMs (+ the kill grace); worst case with the queue wait is
  // QUEUE_WAIT_MS + totalMs.
  const deadline = Date.now() + totalMs;
  try {
    const results: PythonRun[] = stdins.map(() => TIMEOUT);
    let ran = 0;
    const planned = order ?? [...stdins.keys()];
    for (const i of planned) {
      if (signal?.aborted) throw new JudgeAbortedError();
      if (Date.now() >= deadline) break; // the rest stay TIMEOUT
      results[i] = await runOne(
        code,
        stdins[i],
        timeoutMs,
        maxOutputBytes,
        deadline,
        signal,
      );
      ran += 1;
    }
    // Operators need to know when tests were failed for lack of time (a starved
    // host), not because the student was wrong. Counts only: no code, no inputs.
    if (ran < planned.length)
      console.error(
        `Python judge budget exhausted: ${planned.length - ran} of ${planned.length} tests not run (budget ${totalMs} ms)`,
      );
    return results;
  } finally {
    releaseSlot();
  }
}

// Convenience for one run (tests, tools).
export async function runPython(
  code: string,
  stdin: string,
  options: PythonOptions = {},
): Promise<PythonRun> {
  return (await runPythonTests(code, [stdin], options))[0];
}
