"use client";
import { useMemo, useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
import { useEditor } from "@/contexts/editor-context";
import { LANGUAGE_LABELS } from "@/lib/problem-language";
import { useProblems } from "@/components/problems/use-problems";
import {
  DEFAULT_FILTER,
  availableGrades,
  curriculumLabel,
  filterAndSortProblems,
  type ProblemFilter,
  type TrackFilter,
} from "@/lib/problem-filter";

const TRACKS: { value: TrackFilter; label: string }[] = [
  { value: "all", label: "Бүгд" },
  { value: "python", label: "Python" },
  { value: "c", label: "C" },
  { value: "blocks", label: "Блок" },
];

export function ProblemLibrary() {
  const { ready, openProblem, loadProblem, busy } = useEditor();
  const { problems, loading, error } = useProblems();
  const [filter, setFilter] = useState<ProblemFilter>(DEFAULT_FILTER);
  const grades = useMemo(() => availableGrades(problems), [problems]);
  const showGrades =
    filter.track !== "c" &&
    filter.track !== "blocks" &&
    (grades.length > 0 || filter.grade !== null);
  const visible = useMemo(
    () => filterAndSortProblems(problems, filter),
    [problems, filter],
  );

  return (
    <main className="content-page">
      <section className="content-card">
        <h1>Бодлогын сан</h1>
        <button
          disabled={busy || !ready}
          className="button custom-problem-button"
          onClick={() => openProblem(true)}
        >
          <Plus size={16} />
          Өөрийн бодлого үүсгэх
          <ArrowRight size={15} />
        </button>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {loading && <p>Ачаалж байна...</p>}
        {!loading && !error && (
          <div className="problem-filters">
            <div className="chip-row" role="group" aria-label="Хэл / чиглэл">
              {TRACKS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className="filter-chip"
                  aria-pressed={filter.track === t.value}
                  onClick={() =>
                    // C and Блок problems have no grade: drop it so the
                    // filter can never end up as a dead "C + grade" pair.
                    setFilter((f) => ({
                      track: t.value,
                      grade:
                        t.value === "c" || t.value === "blocks" ? null : f.grade,
                    }))
                  }
                >
                  {t.label}
                </button>
              ))}
            </div>
            {showGrades && (
              <div className="chip-row" role="group" aria-label="Анги">
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={filter.grade === null}
                  onClick={() => setFilter((f) => ({ ...f, grade: null }))}
                >
                  Бүх анги
                </button>
                {grades.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className="filter-chip"
                    aria-pressed={filter.grade === g}
                    onClick={() => setFilter((f) => ({ ...f, grade: g }))}
                  >
                    {g}-р анги
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!loading && !error && problems.length === 0 && (
          <p>Одоогоор бодлого байхгүй байна.</p>
        )}
        {!loading && !error && problems.length > 0 && visible.length === 0 && (
          <p>Энэ шүүлтүүрт тохирох бодлого олдсонгүй.</p>
        )}
        <div className="example-grid">
          {visible.map((ex, i) => {
            const label = curriculumLabel(ex);
            return (
              <button
                disabled={busy || !ready}
                className="example-card"
                key={ex.id}
                onClick={() => loadProblem(ex)}
              >
                <span className={`example-number number-${i % 3}`}>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="example-level">
                  {ex.solved ? "✓ Бодсон" : ex.level}
                </span>
                <h3>{ex.title}</h3>
                {label && <span className="curriculum-label">{label}</span>}
                <p>{ex.description}</p>
                <span className="lang-badges">
                  {ex.languages.map((l) => (
                    <span className={`lang-badge lang-${l}`} key={l}>
                      {LANGUAGE_LABELS[l]}
                    </span>
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </main>
  );
}
