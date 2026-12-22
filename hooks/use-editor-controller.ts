"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  block,
  flatten,
  splitForBounds,
  splitNames,
  validateProject,
  type Block,
  type Kind,
  type Project,
} from "@/lib/flow";
import type { Problem, SubmitResult } from "@/types/problem";
import { defaultValues } from "@/lib/editor-defaults";
import { pythonCode } from "@/lib/python";
import { parseExpression, parseTarget, targetName } from "@/lib/expression";
import { downloadText } from "@/lib/download";
import {
  insertProjectBlock,
  updateProjectBlock,
  removeProjectBlock,
} from "@/lib/project-tree";
import {
  defaultSolveLanguage,
  draftKey,
  resultLines,
  solveTabs,
  starterFor,
  submitBody,
  submitErrorMessage,
  type SolveLanguage,
} from "@/lib/problem-language";
import { useAuth } from "@/contexts/auth-context";
import type { AuthUser } from "@/types/auth";
import type { Slot, EditorModal, BlockDraft } from "@/types/editor";
import { useProject } from "./use-project";
import { useExecution } from "./use-execution";

export function useEditorController() {
  const router = useRouter();
  const { user, ready: authReady, openModal } = useAuth();
  // A 401 means the session ended; remembered per user object so a new login clears it.
  const [expiredFor, setExpiredFor] = useState<AuthUser | null | undefined>();
  const projectState = useProject();
  const {
    project,
    ready,
    storageError,
    savedProject,
    hasChanges,
    canUndo,
    canRedo,
    applyProject,
    undoProject,
    redoProject,
  } = projectState;
  const execution = useExecution(project.blocks);
  const { busy, reset, variables } = execution;
  const [selected, setSelected] = useState<string | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [tab, setTab] = useState<"flow" | "code">("flow");
  const [draft, setDraft] = useState<BlockDraft | null>(null);
  const [formError, setFormError] = useState("");
  const [problemDraft, setProblemDraft] = useState({
    title: "",
    description: "",
  });
  const [zoom, setZoom] = useState(100);
  const [modal, setModal] = useState<EditorModal>(null);
  const [sidebar, setSidebar] = useState(true);
  const [toast, setToast] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkCount, setCheckCount] = useState(0);
  // The opened library problem in full (incl. starter code) and the student's
  // chosen solving language; the Python draft lives next to the blocks.
  const problemId = project.problemId;
  const [problemDetail, setProblemDetail] = useState<Problem | null>(null);
  const [language, setLanguage] = useState<SolveLanguage>("blocks");
  const [code, setCodeState] = useState("");
  const initialisedFor = useRef<number | null>(null);
  const detail = problemDetail?.id === problemId ? problemDetail : null;
  const solveLanguages = detail ? solveTabs(detail.languages) : [];
  const activeLanguage: SolveLanguage = solveLanguages.includes(language)
    ? language
    : (solveLanguages[0] ?? "blocks");
  const unjudgedOnly = !!detail && solveLanguages.length === 0;
  const needsLogin =
    activeLanguage === "python" &&
    !!detail &&
    authReady &&
    (!user || expiredFor === user);
  const generated = useMemo(() => {
    try {
      return { code: pythonCode(project.blocks), error: "" };
    } catch (error) {
      return {
        code: "",
        error:
          error instanceof Error
            ? error.message
            : "Код үүсгэх боломжгүй байна.",
      };
    }
  }, [project.blocks]);
  const allBlocks = flatten(project.blocks);
  const variableNames = [
    ...new Set([
      ...allBlocks.flatMap((b) =>
        b.kind === "declare"
          ? splitNames(b.name)
          : b.kind === "function"
            ? splitNames(b.expression)
            : b.kind === "call"
              ? [targetName(b.result || "")]
              : ["assign", "input", "for"].includes(b.kind)
                ? [targetName(b.name)]
                : [],
      ),
      ...Object.keys(variables),
    ]),
  ].filter(Boolean);

  useEffect(() => {
    if (!problemId) {
      setProblemDetail(null);
      initialisedFor.current = null;
      return;
    }
    let cancelled = false;
    fetch(`/api/problems/${problemId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => !cancelled && setProblemDetail(data?.problem ?? null))
      .catch(() => !cancelled && setProblemDetail(null));
    return () => {
      cancelled = true;
    };
  }, [problemId, checkCount]);
  // Once per opened problem: pick the default tab and restore the saved draft.
  useEffect(() => {
    if (!detail || initialisedFor.current === detail.id) return;
    initialisedFor.current = detail.id;
    setLanguage(defaultSolveLanguage(detail.languages) ?? "blocks");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(draftKey(detail.id, "python"));
    } catch {
      /* Starter code is used when storage is unavailable. */
    }
    setCodeState(saved ?? starterFor(detail, "python"));
  }, [detail]);
  function setCode(next: string) {
    setCodeState(next);
    if (!problemId) return;
    try {
      localStorage.setItem(draftKey(problemId, "python"), next);
    } catch {
      /* The draft stays in memory. */
    }
  }
  function resetCode() {
    if (!problemId) return;
    try {
      localStorage.removeItem(draftKey(problemId, "python"));
    } catch {
      /* Ignore. */
    }
    setCodeState(starterFor(detail, "python"));
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  function commit(next: Project) {
    if (busy || !ready) return;
    applyProject(next);
    reset();
  }
  function openProblem(isNew: boolean) {
    setProblemDraft(
      isNew
        ? { title: "", description: "" }
        : { title: project.title, description: project.description || "" },
    );
    setFormError("");
    setModal(isNew ? "new" : "problem");
  }
  function editBlock(b: Block) {
    if (busy) {
      setToast("Засахын өмнө ажиллуулалтыг зогсооно уу.");
      return;
    }
    setSelected(b.id);
    setDraft({ block: structuredClone(b) });
    setFormError("");
    setModal("block");
    setSlot(null);
  }
  function insert(kind: Kind, targetSlot?: Slot) {
    if (busy) return;
    const created = block(kind, ...defaultValues[kind]);
    if (kind === "declare") created.type = "int";
    setDraft({
      block: created,
      slot: targetSlot ||
        slot || {
          parent: null,
          branch: "children",
          index: project.blocks.length,
        },
    });
    setFormError("");
    setModal("block");
    setSlot(null);
  }
  function saveBlock(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const b = {
      ...draft.block,
      name: draft.block.name.trim(),
      expression: draft.block.expression.trim(),
      result: draft.block.result?.trim(),
    };
    const validName = (n: string) =>
      /^[A-Za-z_]\w*$/.test(n) && !["true", "false"].includes(n);
    const nameError =
      "Нэр латин үсэг эсвэл _-ээр эхэлнэ. true, false нэр ашиглахгүй.";
    try {
      if (b.kind === "declare") {
        const names = splitNames(b.name);
        if (!names.length || !names.every(validName))
          throw new Error(nameError);
        if (new Set(names).size !== names.length)
          throw new Error("Нэг нэрийг давхар зарласан байна.");
        if (b.expression) parseExpression(b.expression);
        else if (!b.type) throw new Error("Эхний утгаа бичнэ үү.");
      } else if (["assign", "input", "for"].includes(b.kind)) {
        if (!validName(b.kind === "for" ? b.name : targetName(b.name)))
          throw new Error(nameError);
        if (b.kind !== "for") parseTarget(b.name);
      } else if (b.kind === "function") {
        const params = splitNames(b.expression);
        if (!validName(b.name) || !params.every(validName))
          throw new Error(nameError);
        if (new Set(params).size !== params.length)
          throw new Error("Нэг параметрийг давхар бичсэн байна.");
        if (
          allBlocks.some(
            (o) => o.kind === "function" && o.id !== b.id && o.name === b.name,
          )
        )
          throw new Error(`“${b.name}” нэртэй функц аль хэдийн байна.`);
      } else if (b.kind === "call") {
        const fn = allBlocks.find(
          (o) => o.kind === "function" && o.name === b.name,
        );
        if (!fn)
          throw new Error(
            `“${b.name}” функц олдсонгүй. Эхлээд Функц блок нэмнэ үү.`,
          );
        const args = (
          parseExpression(`[${b.expression}]`) as { items: unknown[] }
        ).items.length;
        if (args !== splitNames(fn.expression).length)
          throw new Error(
            `“${fn.name}” функц ${splitNames(fn.expression).length} утга авна.`,
          );
        if (b.result) {
          parseTarget(b.result);
          if (!validName(targetName(b.result))) throw new Error(nameError);
        }
      }
      if (b.kind === "for") {
        const [start, end, step] = splitForBounds(b.expression);
        if (!start || !end)
          throw new Error("Эхлэх болон төгсөх утгаа бичнэ үү.");
        parseExpression(start);
        parseExpression(end);
        if (step) parseExpression(step);
      } else if (
        !["input", "declare", "function", "call"].includes(b.kind) &&
        !(b.kind === "return" && !b.expression)
      )
        parseExpression(b.expression);
      commit(
        draft.slot
          ? insertProjectBlock(project, b, draft.slot)
          : updateProjectBlock(project, b.id, {
              name: b.name,
              expression: b.expression,
              type: b.type,
              result: b.result,
            }),
      );
      setSelected(b.id);
      setModal(null);
      setDraft(null);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Утгаа шалгана уу.",
      );
    }
  }

  function remove(id: string) {
    commit(removeProjectBlock(project, id));
    setSelected(null);
  }
  function undo() {
    if (!canUndo || busy) return;
    undoProject();
    setSelected(null);
    reset();
  }
  function redo() {
    if (!canRedo || busy) return;
    redoProject();
    setSelected(null);
    reset();
  }
  function download() {
    downloadText(
      JSON.stringify(project, null, 2),
      `${project.title || "algorithm"}.flow.json`,
      "application/json",
    );
    setToast("Алгоритм татагдлаа");
  }
  function downloadPython() {
    if (generated.error) return;
    downloadText(
      generated.code,
      `${project.title || "algorithm"}.py`,
      "text/x-python;charset=utf-8",
    );
    setToast("Python файл татагдлаа");
  }
  async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || busy) return;
    try {
      if (file.size > 500000) throw new Error();
      const value = JSON.parse(await file.text());
      if (!validateProject(value)) throw new Error();
      commit(value);
      setSelected(null);
      setToast("Алгоритм нээгдлээ");
    } catch {
      setToast("Файл тохирохгүй байна. .flow.json файл сонгоно уу.");
    }
    e.target.value = "";
  }
  function loadProblem(problem: Problem) {
    if (busy || !ready) return;
    commit({
      title: problem.title,
      description: problem.description,
      problemId: problem.id,
      blocks: problem.blocks,
    });
    setSelected(null);
    setModal(null);
    setZoom(100);
    setTab("flow");
    router.push("/editor");
  }
  // Sends the solution (blocks or Python) to the server judge and prints each test's outcome in the console.
  async function check() {
    if (!problemId || busy || checking || unjudgedOnly || needsLogin) return;
    setChecking(true);
    execution.setLogs([{ type: "system", text: "Тестүүдээр шалгаж байна..." }]);
    try {
      const res = await fetch(`/api/problems/${problemId}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submitBody(activeLanguage, project.blocks, code)),
      });
      const data: SubmitResult & { error?: string } = await res
        .json()
        .catch(() => ({}) as SubmitResult & { error?: string });
      if (!res.ok) {
        if (res.status === 401) setExpiredFor(user);
        execution.setLogs([
          { type: "error", text: submitErrorMessage(res.status, data.error) },
        ]);
        return;
      }
      execution.setLogs(resultLines(data));
      setCheckCount((c) => c + 1);
    } catch {
      execution.setLogs([{ type: "error", text: "Сүлжээний алдаа гарлаа." }]);
    } finally {
      setChecking(false);
    }
  }
  function restoreSavedProject() {
    if (!savedProject || busy || !ready) return;
    commit(savedProject);
    setSelected(null);
    setSlot(null);
    setTab("flow");
    setToast("Өмнөх ажил нээгдлээ");
  }
  function saveProblem(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !ready) return;
    if (!problemDraft.title.trim()) {
      setFormError("Бодлогын нэрээ бичнэ үү.");
      return;
    }
    commit({
      title: problemDraft.title.trim(),
      description: problemDraft.description.trim(),
      blocks: modal === "new" ? [] : project.blocks,
    });
    setSelected(null);
    setModal(null);
    setTab("flow");
    router.push("/editor");
  }
  return {
    ...execution,
    hasChanges,
    hasSavedProject: savedProject !== null,
    restoreSavedProject,
    project,
    ready,
    storageError,
    canUndo,
    canRedo,
    selected,
    setSelected,
    slot,
    setSlot,
    tab,
    setTab,
    draft,
    setDraft,
    formError,
    problemDraft,
    setProblemDraft,
    zoom,
    setZoom,
    modal,
    setModal,
    sidebar,
    setSidebar,
    toast,
    setToast,
    generated,
    allBlocks,
    variableNames,
    commit,
    openProblem,
    editBlock,
    insert,
    saveBlock,
    remove,
    undo,
    redo,
    download,
    downloadPython,
    importFile,
    loadProblem,
    check,
    checking,
    checkCount,
    problemDetail: detail,
    solveLanguages,
    language: activeLanguage,
    setLanguage,
    unjudgedOnly,
    needsLogin,
    openLogin: () => openModal("login"),
    code,
    setCode,
    resetCode,
    saveProblem,
  };
}
