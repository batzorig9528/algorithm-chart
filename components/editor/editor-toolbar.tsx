"use client";
import {
  CheckCircle2,
  Code2,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  SkipForward,
  Undo2,
  Workflow,
} from "lucide-react";
import { useEditor } from "@/contexts/editor-context";
import { IconButton } from "@/components/ui/icon-button";

export function EditorToolbar() {
  const {
    canUndo,
    canRedo,
    tab,
    setTab,
    undo,
    redo,
    status,
    busy,
    reset,
    start,
    pause,
    project,
    check,
    checking,
    language,
    solveLanguages,
    unjudgedOnly,
    needsLogin,
  } = useEditor();
  const solvingPython = language === "python" && solveLanguages.length > 0;

  return (
    <div className="editor-toolbar">
      <div
        className="view-tabs"
        style={solvingPython ? { visibility: "hidden" } : undefined}
        aria-hidden={solvingPython}
      >
        <button
          className={tab === "flow" ? "active" : ""}
          onClick={() => setTab("flow")}
        >
          <Workflow size={15} />
          Блок схем
        </button>
        <button
          className={tab === "code" ? "active" : ""}
          onClick={() => setTab("code")}
        >
          <Code2 size={16} />
          Python
        </button>
      </div>
      <div className="run-tools">
        <div className="history-tools">
          <IconButton title="Буцаах" disabled={!canUndo || busy} onClick={undo}>
            <Undo2 size={16} />
          </IconButton>
          <IconButton
            title="Дахин хийх"
            disabled={!canRedo || busy}
            onClick={redo}
          >
            <Redo2 size={16} />
          </IconButton>
        </div>
        <span className="tool-divider" />
        <IconButton title="Дахин эхлэх" onClick={reset}>
          <RotateCcw size={16} />
        </IconButton>
        <button
          className="button step-button"
          disabled={solvingPython || status === "running" || status === "input"}
          onClick={() => start(false)}
        >
          <SkipForward size={15} />
          Алхмаар
        </button>
        {project.problemId && (
          <button
            className="button check-button"
            disabled={busy || checking || unjudgedOnly || needsLogin}
            title={needsLogin ? "Python код шалгахын тулд нэвтэрнэ үү" : undefined}
            onClick={check}
          >
            <CheckCircle2 size={15} />
            {checking ? "Шалгаж байна..." : "Шалгах"}
          </button>
        )}
        {status === "running" ? (
          <button className="button run-button" onClick={pause}>
            <Pause size={14} />
            Түр зогсоох
          </button>
        ) : (
          <button
            className="button run-button"
            disabled={solvingPython || status === "input"}
            onClick={() => start(true)}
          >
            <Play size={14} fill="currentColor" />
            {status === "paused" ? "Үргэлжлүүлэх" : "Ажиллуулах"}
          </button>
        )}
      </div>
    </div>
  );
}
