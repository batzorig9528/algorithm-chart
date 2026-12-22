"use client";
import { RotateCcw } from "lucide-react";
import { useEditor } from "@/contexts/editor-context";

// Plain accessible code editor for a problem's Python solution.
export function PythonSolution() {
  const { code, setCode, resetCode, checking, needsLogin, openLogin } = useEditor();
  return (
    <div className="code-view python-solution">
      <div>
        <label className="code-file" htmlFor="python-solution-code">
          main.py
        </label>
        <button type="button" onClick={resetCode} disabled={checking}>
          <RotateCcw size={14} /> Анхны код руу буцаах
        </button>
      </div>
      {needsLogin && (
        <div className="python-login-notice" role="alert">
          <span>Python код шалгахын тулд нэвтэрнэ үү</span>
          <button type="button" onClick={openLogin}>
            Нэвтрэх
          </button>
        </div>
      )}
      <textarea
        id="python-solution-code"
        value={code}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        aria-describedby="python-solution-note"
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          // Tab inserts indentation; Escape then Tab leaves the field.
          if (e.key === "Escape") {
            e.currentTarget.dataset.escaped = "1";
            return;
          }
          if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.metaKey) return;
          if (e.currentTarget.dataset.escaped) {
            delete e.currentTarget.dataset.escaped;
            return;
          }
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: a, selectionEnd: b } = el;
          setCode(`${code.slice(0, a)}    ${code.slice(b)}`);
          requestAnimationFrame(() => el.setSelectionRange(a + 4, a + 4));
        }}
      />
      <p id="python-solution-note" className="python-note">
        Python-ыг сервер дээр шалгана. Эцсийн дүн серверийнх. Esc дараад Tab дарвал кодын талбараас гарна.
      </p>
    </div>
  );
}
