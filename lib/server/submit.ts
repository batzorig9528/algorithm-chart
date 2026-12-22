import { NextResponse } from "next/server";
import type { Db } from "@/lib/server/db";
import {
  JUDGED_LANGUAGES,
  MAX_CODE_LENGTH,
  judgeSubmission,
  type Submission,
} from "@/lib/server/problems";
import { validateProject } from "@/lib/flow";
import { clientKey, rateLimited, tryEnter } from "@/lib/server/rate-limit";
import {
  JudgeAbortedError,
  SandboxBusyError,
  SandboxUnavailableError,
} from "@/lib/judge-python";
import { RATE_LIMIT_MESSAGE } from "@/lib/problem-language";
import { PROBLEM_LANGUAGES, type ProblemLanguage } from "@/types/problem";

const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status });

const MAX_BODY_BYTES = 64 * 1024;
const TOO_MANY = RATE_LIMIT_MESSAGE;
const STILL_RUNNING =
  "Өмнөх шалгалт дуусаагүй байна. Дууссаны дараа дахин оролдоно уу.";

// Reads the body but gives up once it exceeds MAX_BODY_BYTES, so a missing or lying
// content-length cannot make us buffer a huge request.
async function readJson(request: Request): Promise<unknown | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      void reader.cancel();
      throw new RangeError("too large");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

export type SubmitDeps = {
  db: Db;
  getUser: () => Promise<{ id: number } | null>;
  // Tests replace the judge to simulate sandbox failures.
  judge?: typeof judgeSubmission;
};

// Judging happens on the server, not in the browser, so a solve can't be faked.
// Body: { language?: "blocks" (default) | "python", blocks?, code? }.
// Statuses: 400 bad input, 401 python needs a signed-in user, 404, 413 body too
// large, 429 rate limited or a previous Python judge of this user still running,
// 503 Python sandbox unavailable or busy. Errors are always { error: <Mongolian> }.
//
// Order: cheap checks (id, content-length, generic 60/min limit) run before the body
// is read. The Python limits (20/min and 1 in flight per user) need the language,
// which is only known after the body (at most 64 KB) is read, so they come right
// after the parse and before any judging.
export async function handleSubmit(
  request: Request,
  rawId: string,
  { db, getUser, judge = judgeSubmission }: SubmitDeps,
): Promise<Response> {
  const id = Number(rawId);
  if (!Number.isInteger(id)) return bad("Бодлогын дугаар буруу байна.");

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return fail("Хүсэлт хэт том байна.", 413);
  const user = await getUser();
  const who = user ? `u${user.id}` : clientKey(request.headers);
  if (rateLimited(`submit:${who}`, 60, 60_000)) return fail(TOO_MANY, 429);

  let body: {
    language?: unknown;
    blocks?: unknown;
    code?: unknown;
  } | null;
  try {
    body = (await readJson(request)) as typeof body;
  } catch {
    return fail("Хүсэлт хэт том байна.", 413);
  }

  const language = (body?.language ?? "blocks") as ProblemLanguage;
  if (!PROBLEM_LANGUAGES.includes(language)) return bad("Хэл буруу байна.");
  if (!JUDGED_LANGUAGES.includes(language))
    return bad("Энэ хэлийг одоогоор шалгах боломжгүй байна.");

  let submission: Submission;
  let release: (() => void) | null = null;
  if (language === "blocks") {
    if (!validateProject({ title: "", blocks: body?.blocks }))
      return bad("Алгоритм буруу байна.");
    submission = {
      language,
      blocks: body?.blocks as Extract<
        Submission,
        { blocks: unknown }
      >["blocks"],
    };
  } else {
    // Python runs real student code in sandbox processes: signed-in users only,
    // a tighter per-user rate limit and one judge at a time per user.
    if (!user) return fail("Python код шалгахын тулд нэвтэрнэ үү.", 401);
    if (typeof body?.code !== "string" || !body.code.trim())
      return bad("Код хоосон байна.");
    if (body.code.length > MAX_CODE_LENGTH) return bad("Код хэт урт байна.");
    if (rateLimited(`python:${user.id}`, 20, 60_000))
      return fail(TOO_MANY, 429);
    release = tryEnter(`python:${user.id}`);
    if (!release) return fail(STILL_RUNNING, 429);
    submission = { language, code: body.code };
  }

  try {
    const result = await judge(db, id, submission, user?.id ?? null, {
      signal: request.signal,
    });
    if (!result) return fail("Бодлого олдсонгүй.", 404);
    if ("rejected" in result) return bad(result.rejected);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof SandboxUnavailableError) {
      // So operators see why users get 503 (message only, never student code).
      console.error("Python sandbox unavailable:", e.message);
      return fail(e.message, 503);
    }
    if (e instanceof SandboxBusyError) return fail(e.message, 503);
    // The client left; nobody reads this response.
    if (e instanceof JudgeAbortedError) return fail(e.message, 503);
    throw e;
  } finally {
    release?.(); // every path: success, 4xx/5xx, throw and abort
  }
}
