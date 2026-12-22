"use client";
import { useRef } from "react";
import { useEditor } from "@/contexts/editor-context";
import {
  LANGUAGE_LABELS,
  nextTab,
  type SolveLanguage,
} from "@/lib/problem-language";

// «Блок | Python» switcher for an opened problem. Both solutions are kept.
export function LanguageTabs() {
  const { problemDetail, solveLanguages, language, setLanguage, unjudgedOnly } =
    useEditor();
  const refs = useRef<Partial<Record<SolveLanguage, HTMLButtonElement | null>>>(
    {},
  );
  if (!problemDetail) return null;
  if (unjudgedOnly)
    return (
      <p className="language-note" role="status">
        Энэ бодлогын кодыг шалгах боломж одоогоор байхгүй.
      </p>
    );
  if (solveLanguages.length < 2) return null;
  return (
    <div
      className="language-tabs"
      role="tablist"
      aria-label="Бодлогыг бодох хэл"
    >
      {solveLanguages.map((l) => (
        <button
          key={l}
          ref={(el) => {
            refs.current[l] = el;
          }}
          type="button"
          role="tab"
          id={`language-tab-${l}`}
          aria-selected={language === l}
          aria-controls="language-panel"
          tabIndex={language === l ? 0 : -1}
          className={language === l ? "active" : ""}
          onClick={() => setLanguage(l)}
          onKeyDown={(e) => {
            const next = nextTab(solveLanguages, language, e.key);
            if (!next) return;
            e.preventDefault();
            setLanguage(next);
            refs.current[next]?.focus();
          }}
        >
          {LANGUAGE_LABELS[l]}
        </button>
      ))}
    </div>
  );
}
