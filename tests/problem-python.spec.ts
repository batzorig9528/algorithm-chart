import { test, expect, type Page } from "@playwright/test";

// Screenshots are written only when SHOTS_DIR is set (viewport decides the width).
const shot = (name: string) =>
  `${process.env.SHOTS_DIR ?? "test-results"}/${name}-${process.env.SHOT_W ?? "default"}.png`;

// The API is stubbed so the spec needs no database; the judge itself is covered
// by tests/judge-python.test.ts and tests/problems.test.ts.
const problem = {
  id: 1,
  title: "Нийлбэр Python",
  description: "",
  inputFormat: "a, b",
  outputFormat: "a+b",
  level: "",
  tag: "",
  blocks: [],
  languages: ["blocks", "python"],
  starterCode: { python: "a = int(input())\n# энд бод\n" },
  grade: null,
  lesson: null,
  track: null,
  curriculumKey: null,
  authorName: null,
  createdAt: "2026-01-01T00:00:00Z",
  testCount: 2,
  samples: [{ input: "2\n3", expected: "5" }],
  solved: false,
};

const signedIn = { user: { id: 1, email: "a@b.mn", name: "A" } };

async function openProblem(
  page: Page,
  submit: (body: any) => any,
  me: object | null = signedIn,
) {
  await page.route("**/api/auth/me", (r) =>
    me ? r.fulfill({ json: me }) : r.fulfill({ status: 401, json: { user: null } }),
  );
  const { starterCode: _omit, ...listed } = problem;
  await page.route("**/api/problems", (r) =>
    r.fulfill({ json: { problems: [listed] } }),
  );
  await page.route("**/api/problems/1", (r) =>
    r.fulfill({ json: { problem } }),
  );
  const bodies: any[] = [];
  await page.route("**/api/problems/1/submit", async (r) => {
    const body = r.request().postDataJSON();
    bodies.push(body);
    await new Promise((res) => setTimeout(res, 300));
    const out = submit(body);
    await r.fulfill({ status: out.status ?? 200, json: out.json });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Цэс", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Бодлогын сан", exact: true })
    .click();
  await page.getByRole("button", { name: /Нийлбэр Python/ }).click();
  return bodies;
}

test("solve a problem in Python: draft, tabs, submit, errors", async ({
  page,
}) => {
  const ok = {
    json: {
      passed: 1,
      total: 2,
      allPassed: false,
      loggedIn: false,
      saved: false,
      results: [
        { index: 0, sample: true, passed: false, input: "2\n3", expected: "5", got: "6" },
        { index: 1, sample: false, passed: true },
      ],
    },
  };
  let mode: "ok" | "limit" = "ok";
  const bodies = await openProblem(page, () =>
    mode === "ok" ? ok : { status: 429, json: { error: "x" } },
  );
  const tabs = page.getByRole("tablist", { name: "Бодлогыг бодох хэл" });
  await expect(tabs.getByRole("tab")).toHaveText(["Блок", "Python"]);
  await expect(tabs.getByRole("tab", { name: "Блок" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await tabs.getByRole("tab", { name: "Блок" }).press("ArrowRight");
  const editor = page.getByRole("textbox", { name: "main.py" });
  await expect(editor).toHaveValue("a = int(input())\n# энд бод\n");
  await expect(page.getByRole("tabpanel")).toBeVisible();
  await expect(
    page.getByText("Python-ыг сервер дээр шалгана. Эцсийн дүн серверийнх."),
  ).toBeVisible();

  await editor.fill("print(6)");
  const check = page.getByRole("button", { name: /Шалгах|Шалгаж байна/ });
  await check.click();
  await expect(check).toBeDisabled();
  await expect(page.locator(".log-line.error").first()).toContainText(
    "оролт: 2, 3 · хүлээгдсэн: 5 · гарсан: 6",
  );
  await expect(page.locator(".log-line.success")).toContainText("Нууц тест 2 ✓");
  expect(bodies).toEqual([{ language: "python", code: "print(6)" }]);

  mode = "limit";
  await check.click();
  await expect(page.locator(".log-line.error")).toHaveText(
    /Хэт олон оролдлого байна\. Түр хүлээгээд дахин оролдоно уу\./,
  );

  // Switching tabs keeps the draft; so does reopening after a reload.
  await tabs.getByRole("tab", { name: "Блок" }).click();
  await expect(editor).toHaveCount(0);
  await tabs.getByRole("tab", { name: "Python" }).click();
  await expect(editor).toHaveValue("print(6)");
  await page.reload();
  await page.getByRole("button", { name: "Цэс", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Бодлогын сан", exact: true })
    .click();
  await page.getByRole("button", { name: /Нийлбэр Python/ }).click();
  await page.getByRole("tab", { name: "Python" }).click();
  await expect(editor).toHaveValue("print(6)");
  await page.getByRole("button", { name: "Анхны код руу буцаах" }).click();
  await expect(editor).toHaveValue("a = int(input())\n# энд бод\n");
});

test("blocks submit keeps the original request shape", async ({ page }) => {
  const bodies = await openProblem(page, () => ({
    json: {
      passed: 2,
      total: 2,
      allPassed: true,
      loggedIn: false,
      saved: false,
      results: [],
    },
  }));
  await page.getByRole("button", { name: /Шалгах/ }).click();
  await expect(page.locator(".log-line.success")).toContainText("Бүх тест давлаа");
  expect(bodies[0]).toEqual({ language: "blocks", blocks: [] });
});

const bad = {
  passed: 0,
  total: 2,
  allPassed: false,
  loggedIn: true,
  saved: false,
  results: [
    { index: 0, sample: true, passed: false, input: "2\n3", expected: "5", got: "6" },
    { index: 1, sample: false, passed: false, error: "Алдаа гарлаа" },
  ],
};

async function toPython(page: Page) {
  await page.getByRole("tab", { name: "Python" }).click();
  return page.getByRole("textbox", { name: "main.py" });
}

test("signed out: notice, login action, disabled check, editing allowed", async ({
  page,
}) => {
  const bodies = await openProblem(page, () => ({ json: bad }), null);
  const editor = await toPython(page);
  await expect(page.locator(".python-login-notice")).toContainText(
    "Python код шалгахын тулд нэвтэрнэ үү",
  );
  await expect(page.getByRole("button", { name: "Шалгах" })).toBeDisabled();
  await editor.fill("print(1)");
  await expect(editor).toHaveValue("print(1)");
  await page.screenshot({ path: shot("signed-out") });
  await page.getByRole("button", { name: "Нэвтрэх" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(bodies).toEqual([]);
});

test("signed in: hidden failures show no details", async ({ page }) => {
  await openProblem(page, () => ({ json: bad }));
  const editor = await toPython(page);
  await expect(page.locator(".python-login-notice")).toHaveCount(0);
  await editor.fill("print(6)");
  await page.getByRole("button", { name: "Шалгах" }).click();
  const lines = page.locator(".log-line.error");
  await expect(lines.first()).toContainText("гарсан: 6");
  await expect(lines.nth(1)).toHaveText(/^!\s*Нууц тест 2 ✗$/);
  await expect(page.getByText("Алдаа гарлаа")).toHaveCount(0);
  await page.screenshot({ path: shot("signed-in-wrong") });
});

for (const [status, text, name] of [
  [503, /түр хүлээгээд дахин оролдоно уу/, "503"],
  [413, /Хүсэлт хэт том байна/, "413"],
] as const) {
  test(`${status} shows a friendly message and keeps the code`, async ({
    page,
  }) => {
    await openProblem(page, () => ({ status, json: { error: "raw" } }));
    const editor = await toPython(page);
    await editor.fill("print(7)");
    const check = page.getByRole("button", { name: /Шалгах|Шалгаж байна/ });
    await check.click();
    await expect(check).toBeDisabled();
    await expect(page.locator(".log-line.error")).toHaveText(text);
    await expect(page.locator(".log-line.error")).not.toContainText("raw");
    await expect(editor).toHaveValue("print(7)");
    await expect(check).toBeEnabled();
    if (status === 503) await page.screenshot({ path: shot("503") });
  });
}

test("401 on submit shows the login notice and keeps the code", async ({
  page,
}) => {
  await openProblem(page, () => ({
    status: 401,
    json: { error: "Python код шалгахын тулд нэвтэрнэ үү." },
  }));
  const editor = await toPython(page);
  await editor.fill("print(8)");
  await page.getByRole("button", { name: "Шалгах" }).click();
  await expect(page.locator(".python-login-notice")).toContainText("нэвтэрнэ үү");
  await expect(page.getByRole("button", { name: "Шалгах" })).toBeDisabled();
  await expect(editor).toHaveValue("print(8)");
});
