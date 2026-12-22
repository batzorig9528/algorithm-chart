import { test } from "node:test";
import assert from "node:assert/strict";
import { dbTest, freshDb } from "./db-helper";
import { handleSubmit, type SubmitDeps } from "../lib/server/submit";
import { createProblem, parseProblemInput } from "../lib/server/problems";
import { createUser } from "../lib/server/auth";
import {
  JudgeAbortedError,
  SandboxBusyError,
  SandboxUnavailableError,
} from "../lib/judge-python";
import { inFlightSize } from "../lib/server/rate-limit";
import { examples } from "../lib/examples";
import type { Db } from "../lib/server/db";
import type { SubmitResult } from "../types/problem";

// POST /api/problems/[id]/submit goes through handleSubmit (the route file only adds
// currentUser and the segment config), so these tests call it with a real Request.

const OK: SubmitResult = {
  passed: 1,
  total: 1,
  allPassed: true,
  loggedIn: true,
  saved: true,
  results: [],
};
const noDb = {} as Db;
let ip = 0;
const post = (
  body: unknown,
  deps: Partial<SubmitDeps> & { user?: number | null } = {},
  init: { headers?: Record<string, string>; id?: string; raw?: BodyInit } = {},
) => {
  const user = deps.user === undefined ? null : deps.user;
  return handleSubmit(
    new Request("http://localhost/api/problems/1/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": `10.0.0.${++ip}`,
        ...init.headers,
      },
      body: init.raw ?? JSON.stringify(body),
      ...(init.raw && typeof init.raw !== "string"
        ? ({ duplex: "half" } as object)
        : {}),
    }),
    init.id ?? "1",
    {
      db: noDb,
      getUser: async () => (user === null ? null : { id: user }),
      judge: (async () => OK) as SubmitDeps["judge"],
      ...deps,
    },
  );
};
const json = async (res: Response) => (await res.json()) as { error?: string };
const py = { language: "python", code: "print(1)" };

test("submit: blocks work anonymously and return the judge result", async () => {
  const res = await post({ blocks: examples[0].make() });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), OK);
});

test("submit: 400 for bad ids, languages, blocks and python code rules", async () => {
  const cases: [unknown, number | null, string?][] = [
    [{ language: "java" }, 400],
    [{ language: "c", code: "int main(){}" }, 400],
    [{ blocks: "nope" }, 400],
    [{ language: "python", code: "   " }, 400],
    [{ language: "python", code: 5 }, 400],
    [{ language: "python", code: "#".repeat(20001) }, 400],
  ];
  for (const [body, status] of cases) {
    const res = await post(body, { user: 900 });
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 60));
    assert.ok((await json(res)).error);
  }
  assert.equal((await post({}, {}, { id: "abc" })).status, 400);
  assert.equal((await post({}, {}, { raw: "{not json" })).status, 400); // unparsable body falls back to blocks and fails validation
  assert.equal(inFlightSize(), 0);
});

test("submit: 401 for anonymous python, never reaching the judge", async () => {
  let called = false;
  const res = await post(py, {
    judge: (async () => {
      called = true;
      return OK;
    }) as SubmitDeps["judge"],
  });
  assert.equal(res.status, 401);
  assert.ok((await json(res)).error);
  assert.equal(called, false);
});

test("submit: 413 for a big content-length and for a streamed body without one", async () => {
  const declared = await post(
    { blocks: [] },
    {},
    { headers: { "content-length": String(64 * 1024 + 1) } },
  );
  assert.equal(declared.status, 413);
  assert.ok((await json(declared)).error);

  // Chunked: no content-length, 80 KB arriving in pieces.
  const chunk = new TextEncoder().encode("x".repeat(8 * 1024));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ < 10) controller.enqueue(chunk);
      else controller.close();
    },
  });
  const chunked = await post({}, {}, { raw: stream });
  assert.equal(chunked.status, 413);
});

test("submit: 429 once the per-client limit is used up", async () => {
  const headers = { "x-real-ip": "203.0.113.9" };
  for (let i = 0; i < 60; i++)
    assert.equal(
      (await post({ blocks: examples[0].make() }, {}, { headers })).status,
      200,
    );
  const res = await post({ blocks: examples[0].make() }, {}, { headers });
  assert.equal(res.status, 429);
  assert.ok((await json(res)).error);
});

test("submit: python is limited to 20 per minute per user", async () => {
  for (let i = 0; i < 20; i++)
    assert.equal((await post(py, { user: 901 })).status, 200);
  const res = await post(py, { user: 901 });
  assert.equal(res.status, 429);
  assert.equal((await post(py, { user: 902 })).status, 200); // other users unaffected
});

test("submit: one python judge in flight per user, released on every path", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow = (async () => {
    await gate;
    return OK;
  }) as SubmitDeps["judge"];
  const first = post(py, { user: 910, judge: slow });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(inFlightSize(), 1);
  const second = await post(py, { user: 910 });
  assert.equal(second.status, 429);
  assert.match((await json(second)).error ?? "", /Өмнөх шалгалт дуусаагүй/);
  // Other users and blocks are not blocked by it.
  assert.equal((await post(py, { user: 911 })).status, 200);
  assert.equal(
    (await post({ blocks: examples[0].make() }, { user: 910 })).status,
    200,
  );
  release();
  assert.equal((await first).status, 200);
  assert.equal(inFlightSize(), 0);
  assert.equal((await post(py, { user: 910 })).status, 200);

  // Released after a 503, a 404, a rejection and an abort too.
  const outcomes: [SubmitDeps["judge"], number][] = [
    [
      (async () => {
        throw new SandboxUnavailableError();
      }) as SubmitDeps["judge"],
      503,
    ],
    [
      (async () => {
        throw new SandboxBusyError();
      }) as SubmitDeps["judge"],
      503,
    ],
    [
      (async () => {
        throw new JudgeAbortedError();
      }) as SubmitDeps["judge"],
      503,
    ],
    [(async () => null) as SubmitDeps["judge"], 404],
    [(async () => ({ rejected: "no" })) as unknown as SubmitDeps["judge"], 400],
  ];
  for (const [judge, status] of outcomes) {
    const res = await post(py, { user: 912, judge });
    assert.equal(res.status, status);
    assert.ok((await json(res)).error);
    assert.equal(inFlightSize(), 0);
  }
  await assert.rejects(
    post(py, {
      user: 913,
      judge: (async () => {
        throw new Error("boom");
      }) as SubmitDeps["judge"],
    }),
    /boom/,
  );
  assert.equal(inFlightSize(), 0);
});

dbTest(
  "submit: real database answers 404 and the problem's language rules",
  async () => {
    const db = await freshDb();
    const user = await createUser(db, "route@example.com", "password123");
    const blocksOnly = parseProblemInput({
      title: "Нийлбэр",
      description: "d",
      inputFormat: "i",
      outputFormat: "o",
      level: "Дунд шат",
      tests: [{ input: "1", expected: "1", isSample: true }],
    });
    assert.ok(blocksOnly.ok);
    if (!blocksOnly.ok) return;
    const problem = await createProblem(db, user.id, blocksOnly.input);
    const real = (body: unknown, id: number) =>
      handleSubmit(
        new Request("http://localhost/x", {
          method: "POST",
          headers: { "x-real-ip": `10.1.0.${++ip}` },
          body: JSON.stringify(body),
        }),
        String(id),
        { db, getUser: async () => ({ id: user.id }) },
      );
    assert.equal((await real(py, problem.id)).status, 400); // python not allowed here
    assert.equal((await real(py, 987654)).status, 404);
    assert.equal(
      (await real({ blocks: examples[0].make() }, 987654)).status,
      404,
    );
    assert.equal(inFlightSize(), 0);
  },
);
