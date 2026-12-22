// Child-process side of the Python judge (see lib/judge-python.ts). Plain CommonJS on
// purpose: it is loaded by path, not bundled.
//
// It is started as `node --permission --allow-fs-read=<this file and the two Skulpt
// files> <this file> <vendorDir>` with an empty environment, so even if student code
// escaped Skulpt it could not write files, spawn processes or start workers. The Node
// permission model does NOT restrict network, CPU or memory (see judge-python.ts).
//
// One child judges exactly ONE test and exits, so nothing (module cache, random seed,
// Skulpt settings, ...) can carry hidden input from one test to the next.
//
// Protocol (newline-delimited JSON): this process answers {ready:true} after loading
// Skulpt; the parent then sends one {code, lines, maxOutputBytes, timeoutMs}; the
// answer is one {output, error?} and the process exits.
//
// Exit codes: 3 = permission model missing/too permissive (sandbox unavailable),
// 4 = protocol error, 5 = Skulpt execution limit hit (reported as a time-out).
//
// Self-termination if the parent dies: Skulpt's execution limit (below) ends Python
// loops and calls; the limit error cannot be caught by student code because creating
// it exits the process. Native-heavy constructs that never return to Skulpt's
// checks (e.g. a huge-int pow) cannot be interrupted from inside; the parent starts
// this process under an `ulimit -t` CPU limit as the kernel-level backstop.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const proc = process;
const perm = proc.permission;
// Fail closed: refuse to run unless the permission model is really on and denies
// everything dangerous.
if (
  !perm ||
  perm.has("fs.write") ||
  perm.has("child") ||
  perm.has("worker") ||
  perm.has("fs.read", "/etc/passwd") ||
  perm.has("fs.read", path.join(proc.argv[2], "package.json"))
)
  proc.exit(3);

const vendorDir = proc.argv[2];
const stdin = proc.stdin;
const stdout = proc.stdout;

global.self = global;
global.window = global;
(0, eval)(fs.readFileSync(path.join(vendorDir, "skulpt.min.js"), "utf8"));
(0, eval)(fs.readFileSync(path.join(vendorDir, "skulpt-stdlib.js"), "utf8"));
const Sk = global.Sk;
const builtinFiles = Sk.builtinFiles.files;

// Allowlist of Python builtins. Skulpt also ships JS bridges (jseval runs
// Sk.global.eval on a string, jsmillis) and file/exec helpers; everything not listed
// here is removed so student code cannot reach them.
const ALLOWED_BUILTINS = new Set(
  (
    "round len min max sum abs fabs ord chr hex oct bin dir repr isinstance hash " +
    "getattr hasattr id reduce sorted any all enumerate filter map range reversed " +
    "zip BaseException AttributeError ValueError Exception ZeroDivisionError " +
    "AssertionError ImportError IndentationError IndexError LookupError KeyError " +
    "TypeError UnicodeDecodeError UnicodeEncodeError NameError IOError " +
    "NotImplementedError SystemExit OverflowError OperationError " +
    "NegativePowerError RuntimeError RecursionError StopIteration SyntaxError " +
    "SystemError float_$rw$ int_$rw$ bool complex dict frozenset function " +
    "generator list long_$rw$ method object slice str set tuple type input " +
    "raw_input setattr quit exit print divmod format issubclass iter super_$rw$ " +
    "unichr property classmethod staticmethod ascii callable delattr next pow " +
    "EOFError"
  ).split(" "),
);
// Skulpt has no EOFError; real Python raises it when input() runs out of lines.
Sk.builtin.EOFError = function (...args) {
  if (!(this instanceof Sk.builtin.EOFError)) {
    const o = Object.create(Sk.builtin.EOFError.prototype);
    Sk.builtin.Exception.apply(o, args);
    return o;
  }
  Sk.builtin.Exception.apply(this, args);
};
Sk.abstr.setUpInheritance(
  "EOFError",
  Sk.builtin.EOFError,
  Sk.builtin.Exception,
);
Sk.builtins.EOFError = Sk.builtin.EOFError;

function lockBuiltins() {
  for (const key of Object.keys(Sk.builtins))
    if (!ALLOWED_BUILTINS.has(key)) delete Sk.builtins[key];
  for (const key of ["jseval", "jsmillis", "eval_", "execfile", "reload"])
    delete Sk.builtin[key];
}
// Python can never see the host: no process, no network globals.
for (const key of [
  "process",
  "fetch",
  "WebSocket",
  "XMLHttpRequest",
  "EventSource",
  "WebAssembly",
  "SharedArrayBuffer",
  "Atomics",
])
  try {
    delete global[key];
  } catch {}
// `require` is module-local and not visible to Skulpt's indirect global eval.

let out = "";
let bytes = 0;
let overflow = false;
let maxOutputBytes = 65536;
let lines = [];
let next = 0;
let execLimitMs = 3000;

class OutputLimit {}

// Execution limit: Skulpt's generated code checks it at every loop iteration and
// function entry. Student code could otherwise swallow the TimeLimitError with a bare
// `except:` and loop on, so building the error ends the process instead.
const EXIT_TIME_LIMIT = 5;
Sk.builtin.TimeLimitError = function TimeLimitError() {
  proc.exit(EXIT_TIME_LIMIT);
};

// Python must not be able to touch the limits (sys.setExecutionLimit(n) was a channel
// that carried state, and the limit itself must stay ours): strip those from sys.
const SYS_FILE = "src/builtin/sys.js";
builtinFiles[SYS_FILE] =
  builtinFiles[SYS_FILE] +
  ";var __sysOriginal=$builtinmodule;$builtinmodule=function(){var m=__sysOriginal();" +
  [
    "getExecutionLimit",
    "setExecutionLimit",
    "resetTimeout",
    "getYieldLimit",
    "setYieldLimit",
    "debug",
  ]
    .map((k) => `delete m.${k};`)
    .join("") +
  "return m};";

function configure() {
  Sk.configure({
    __future__: Sk.python3,
    execLimit: execLimitMs,
    output(text) {
      if (overflow) return;
      bytes += Buffer.byteLength(text);
      if (bytes > maxOutputBytes) {
        overflow = true;
        throw new OutputLimit();
      }
      out += text;
    },
    read(file) {
      if (!Object.hasOwn(builtinFiles, file)) throw "File not found: " + file;
      return builtinFiles[file];
    },
    inputfun() {
      if (next >= lines.length)
        throw new Sk.builtin.EOFError("EOF when reading a line");
      return lines[next++];
    },
    inputfunTakesPrompt: false,
  });
  lockBuiltins();
}

function shorten(e) {
  let text = String(e && e.toString ? e.toString() : e).split("\n")[0];
  if (text.length > 200) text = text.slice(0, 200) + "...";
  return text;
}

function send(message, then) {
  stdout.write(JSON.stringify(message) + "\n", then);
}

function runTest(message) {
  maxOutputBytes = message.maxOutputBytes;
  lines = message.lines;
  execLimitMs = message.timeoutMs + 1000;
  configure();
  Sk.execStart = Date.now();
  return Sk.misceval
    .asyncToPromise(() =>
      Sk.importMainWithBody("main", false, message.code, true),
    )
    .then(
      () => ({}),
      (e) =>
        e instanceof OutputLimit || overflow
          ? { error: "Гаралт хэт урт байна." }
          : { error: shorten(e) },
    )
    .then((r) => {
      const output = out.length ? out.replace(/\n$/, "").split("\n") : [];
      send({ output, ...r }, () => proc.exit(0));
    });
}

let buffer = "";
let started = false;
stdin.setEncoding("utf8");
stdin.on("data", (chunk) => {
  buffer += chunk;
  const i = buffer.indexOf("\n");
  if (i < 0 || started) return;
  started = true;
  let message;
  try {
    message = JSON.parse(buffer.slice(0, i));
  } catch {
    proc.exit(4);
  }
  void runTest(message);
});
stdin.on("end", () => proc.exit(0));
send({ ready: true });
