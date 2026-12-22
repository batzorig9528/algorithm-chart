"use client";
import { ChevronDown, ChevronUp, Send, Terminal, Trash2 } from "lucide-react";
import { useRef, useEffect, useState } from "react";
import { useEditor } from "@/contexts/editor-context";
import { IconButton } from "@/components/ui/icon-button";

export function ExecutionConsole() {
  const {
    logs,
    setLogs,
    status,
    pendingInput,
    inputValue,
    setInputValue,
    submitInput,
    language,
    solveLanguages,
  } = useEditor();
  const python = language === "python" && solveLanguages.length > 0;
  const consoleEnd = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  // New output or an input prompt reopens a collapsed console.
  useEffect(() => {
    if (logs.length > 0 || pendingInput) setOpen(true);
  }, [logs.length, pendingInput]);
  useEffect(() => {
    consoleEnd.current?.scrollIntoView({ block: "nearest" });
  }, [logs, pendingInput]);
  return (
    <section className={`console-panel ${open ? "" : "collapsed"}`}>
      <div className="console-header">
        <div>
          <Terminal size={16} />
          <strong>Консол</strong>
          {logs.filter((l) => l.type === "output").length > 0 && (
            <b className="console-count">
              {logs.filter((l) => l.type === "output").length}
            </b>
          )}
        </div>
        <div className="console-actions">
          <IconButton title="Консол цэвэрлэх" onClick={() => setLogs([])}>
            <Trash2 size={14} />
          </IconButton>
          <IconButton
            title={open ? "Консол хаах" : "Консол нээх"}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </IconButton>
        </div>
      </div>
      <div className="console-content" aria-live="polite" hidden={!open}>
        {logs.length === 0 ? (
          <div className="console-empty">
            <p>
              {python ? (
                <>
                  <b>Шалгах</b> товчийг дарж үр дүнг энд харна.
                </>
              ) : (
                <>
                  <b>Ажиллуулах</b> товчийг дарж үр дүнг энд харна.
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="console-logs">
            {logs.map((log, i) => (
              <div className={`log-line ${log.type}`} key={i}>
                <span>
                  {log.type === "output"
                    ? "›"
                    : log.type === "input"
                      ? "←"
                      : log.type === "success"
                        ? "✓"
                        : log.type === "error"
                          ? "!"
                          : "·"}
                </span>
                <pre>{log.text}</pre>
              </div>
            ))}
            {status === "input" && (
              <form onSubmit={submitInput} className="console-input">
                <label htmlFor="runtime-input">{pendingInput} =</label>
                <input
                  id="runtime-input"
                  key={pendingInput}
                  autoFocus
                  autoComplete="off"
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder="Утга оруулаад Enter дарна уу"
                />
                <button aria-label="Утга оруулах" type="submit">
                  <Send size={15} />
                </button>
              </form>
            )}
            <div ref={consoleEnd} />
          </div>
        )}
      </div>
    </section>
  );
}
