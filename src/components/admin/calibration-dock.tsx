"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  ClipboardCheck,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  MessageSquarePlus,
  X,
} from "lucide-react";
import { saveGrade, submitGrade } from "@/lib/calibration/actions";
import type { CalibrationData } from "@/lib/calibration/load";
import {
  NOTES_SECTION_ID,
  PROBLEM_TAGS,
  completion,
  accessStopped,
  accessOnly,
  sectionKey,
  stanceOf,
  type Answer,
  type GradeAnswers,
  type Question,
  type SectionAnswer,
  type Stance,
} from "@/lib/calibration/questions";

type SaveState = "idle" | "saving" | "saved" | "error";

const OPEN_KEY = "rf-calibrate-open";

const STANCE_STYLE: Record<Stance, { bg: string; c: string }> = {
  agree: { bg: "var(--rt-strong-bg)", c: "var(--rt-strong)" },
  disagree: { bg: "var(--rt-needswork-bg)", c: "var(--rt-needswork)" },
  neutral: { bg: "var(--s-highest)", c: "var(--on-surface)" },
};

/** "Agree with the rest" skips the bottom-line question — that one is a judgment call. */
const BULK_SKIP = new Set(["trust"]);

/**
 * Admin calibration layer on top of the review page.
 *
 * Wraps the review chrome (from the /r/[id] layout) so the panel survives
 * tab changes between Summary, Homepage and each case study — the admin
 * reads the review exactly as the designer sees it and answers ~12
 * questions alongside. Tablet and up: a sticky column on the right. Phone:
 * a bottom sheet. Closed: a small pill in the bottom-left corner (the
 * designer-facing feedback button owns bottom-right).
 *
 * Opens automatically when the URL carries `?calibrate=1` (links from the
 * Calibrate queue), and remembers open/closed per browser after that.
 */
export function CalibrationShell({
  data,
  children,
}: {
  data: CalibrationData | null;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let initial = false;
    try {
      initial =
        new URLSearchParams(window.location.search).get("calibrate") === "1" ||
        localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      initial = false;
    }
    // Reading the URL / storage is a browser-only effect; sync it once on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (initial) setOpen(true);
  }, []);

  const toggle = useCallback((next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // Storage blocked — the panel still works for this page view.
    }
  }, []);

  // The designer-facing "Give feedback" button sits where the panel's
  // Submit button is; hide it while calibrating (see globals.css).
  useEffect(() => {
    if (!data || !open) return;
    document.body.dataset.calibrating = "1";
    return () => {
      delete document.body.dataset.calibrating;
    };
  }, [data, open]);

  if (!data) return <>{children}</>;

  return (
    <div
      className={
        open
          ? "md:grid md:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_400px]"
          : undefined
      }
    >
      <div className="min-w-0">{children}</div>
      {open ? (
        <CalibrationPanel key={data.reviewId} data={data} onClose={() => toggle(false)} />
      ) : (
        <button
          type="button"
          onClick={() => toggle(true)}
          className="fixed bottom-7 left-7 z-[45] inline-flex h-12 items-center gap-2 rounded-full px-5 text-[14px] font-bold"
          style={{
            background: "var(--m3-primary)",
            color: "var(--m3-on-primary)",
            boxShadow: "var(--e2)",
          }}
        >
          <ClipboardCheck className="size-4" />
          Calibrate
          <span className="tabular-nums opacity-70">
            {Math.round(completion(data.sections, data.initialAnswers) * 100)}%
          </span>
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

function CalibrationPanel({
  data,
  onClose,
}: {
  data: CalibrationData;
  onClose: () => void;
}) {
  const { reviewId, meta, snapshot, sections, initialStatus } = data;
  const router = useRouter();
  const [answers, setAnswers] = useState<GradeAnswers>(data.initialAnswers);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [submitting, startSubmit] = useTransition();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const firstRender = useRef(true);

  const questions = sections.flatMap((s) => s.questions);
  const answeredCount = questions.filter(
    (q) => (answers[q.id] as Answer | undefined)?.answer,
  ).length;
  const trustAnswered = !!(answers.trust as Answer | undefined)?.answer;
  // When the agent read the wrong pages, nothing past Access can be judged:
  // hide the rest and let the grade go in without "Would you trust it?".
  const stopped = accessStopped(answers);
  const canSubmit = trustAnswered || stopped;
  const shownSections = stopped ? sections.filter((s) => s.id === "access") : sections;

  // Debounced autosave — every change persists as a draft.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setSaveState("saving");
    const t = setTimeout(() => {
      saveGrade(reviewId, answers)
        .then(() => setSaveState("saved"))
        .catch(() => setSaveState("error"));
    }, 600);
    return () => clearTimeout(t);
  }, [answers, reviewId]);

  const setAnswer = useCallback((q: Question, patch: Partial<Answer>) => {
    setAnswers((prev) => {
      const current = (prev[q.id] ?? {}) as Answer;
      const next: Answer = { ...current, ...patch, agentValue: q.agentValue };
      // Switching back to an agreeing answer drops stale "should be" / "which" picks.
      if (patch.answer && stanceOf(q, patch.answer) !== "disagree") {
        delete next.suggested;
        delete next.details;
      }
      return { ...prev, [q.id]: next };
    });
  }, []);

  // Functional update so quick successive chip clicks never drop one.
  const toggleDetail = useCallback((q: Question, value: string) => {
    setAnswers((prev) => {
      const current = (prev[q.id] ?? {}) as Answer;
      const set = new Set(current.details ?? []);
      if (set.has(value)) set.delete(value);
      else set.add(value);
      return { ...prev, [q.id]: { ...current, details: [...set], agentValue: q.agentValue } };
    });
  }, []);

  const setNotes = useCallback((patch: Partial<SectionAnswer>) => {
    setAnswers((prev) => {
      const key = sectionKey(NOTES_SECTION_ID);
      return { ...prev, [key]: { ...((prev[key] ?? {}) as SectionAnswer), ...patch } };
    });
  }, []);

  function agreeRest() {
    setAnswers((prev) => {
      const next = { ...prev };
      for (const q of questions) {
        if (BULK_SKIP.has(q.id)) continue;
        if ((next[q.id] as Answer | undefined)?.answer) continue;
        const agree = q.options.find((opt) => opt.stance === "agree");
        if (agree) next[q.id] = { answer: agree.value, agentValue: q.agentValue };
      }
      return next;
    });
  }

  function submit() {
    setSubmitError(null);
    startSubmit(async () => {
      try {
        const { nextId } = await submitGrade(
          reviewId,
          stopped ? accessOnly(answers) : answers,
        );
        router.push(nextId ? `/r/${nextId}?calibrate=1` : "/admin/calibrate");
      } catch {
        setSubmitError("Couldn't submit. Your draft is saved — try again.");
      }
    });
  }

  const notes = (answers[sectionKey(NOTES_SECTION_ID)] ?? {}) as SectionAnswer;
  const tags = new Set(notes.tags ?? []);

  return (
    <aside
      aria-label="Calibrate this review"
      className="fixed inset-x-0 bottom-0 z-50 flex max-h-[60vh] flex-col md:sticky md:top-0 md:z-auto md:h-screen md:max-h-none"
      style={{
        background: "var(--s-lowest)",
        borderLeft: "1px solid var(--outline-variant)",
        borderTop: "1px solid var(--outline-variant)",
        boxShadow: "0 -12px 40px -20px rgba(0,0,0,.35)",
      }}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 px-5 py-3"
        style={{ borderBottom: "1px solid var(--outline-variant)" }}
      >
        <Link
          href="/admin/calibrate"
          aria-label="Back to calibration queue"
          className="flex size-8 items-center justify-center rounded-full hover:bg-[var(--s-container)]"
          style={{ color: "var(--on-surface-variant)" }}
        >
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-bold" style={{ color: "var(--on-surface)" }}>
            Calibrate
          </div>
          <div className="text-[11.5px]" style={{ color: "var(--on-surface-variant)" }}>
            {answeredCount}/{questions.length} answered · {data.waiting} more waiting
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close calibration panel"
          className="flex size-8 items-center justify-center rounded-full hover:bg-[var(--s-container)]"
          style={{ color: "var(--on-surface-variant)" }}
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <SiteBlock meta={meta} snapshot={snapshot} />

        {!stopped && (
        <button
          type="button"
          onClick={agreeRest}
          className="mt-4 inline-flex h-9 w-full items-center justify-center gap-2 rounded-full text-[13px] font-semibold"
          style={{ background: "var(--s-container)", color: "var(--on-surface)" }}
        >
          <CheckCheck className="size-4" />
          Agree with the rest
        </button>
        )}

        {shownSections.map((s) => (
          <section key={s.id} className="mt-5">
            <h3
              className="mb-2 text-[10.5px] font-bold tracking-wider uppercase"
              style={{ color: "var(--on-surface-variant)" }}
            >
              {s.title}
            </h3>
            <ul className="flex flex-col gap-2">
              {s.questions.map((q) => (
                <QuestionCard
                  key={q.id}
                  q={q}
                  reviewId={reviewId}
                  answer={answers[q.id] as Answer | undefined}
                  onAnswer={setAnswer}
                  onToggleDetail={toggleDetail}
                />
              ))}
            </ul>
          </section>
        ))}

        {stopped && (
          <p className="mt-3 text-[12.5px]" style={{ color: "var(--on-surface-variant)" }}>
            The agent didn&apos;t read the right pages, so there&apos;s nothing else to grade. Add a note if it helps, then submit.
          </p>
        )}

        {/* Review-level tags + note */}
        <section className="mt-5 pb-2">
          <h3
            className="mb-2 text-[10.5px] font-bold tracking-wider uppercase"
            style={{ color: "var(--on-surface-variant)" }}
          >
            Anything else? (optional)
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {PROBLEM_TAGS.map((t) => {
              const on = tags.has(t.value);
              return (
                <button
                  key={t.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    const next = new Set(tags);
                    if (on) next.delete(t.value);
                    else next.add(t.value);
                    setNotes({ tags: [...next] });
                  }}
                  className="rounded-full px-2.5 py-1 text-[12px] font-semibold"
                  style={
                    on
                      ? { background: "var(--rt-needswork-bg)", color: "var(--rt-needswork)" }
                      : { background: "var(--s-container)", color: "var(--on-surface-variant)" }
                  }
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <textarea
            value={notes.note ?? ""}
            onChange={(e) => setNotes({ note: e.target.value })}
            placeholder="What should the agent learn from this review?"
            rows={3}
            maxLength={2000}
            className="mt-2 w-full resize-y rounded-[12px] px-3 py-2 text-[13px] outline-none focus:ring-2"
            style={{
              background: "var(--s-low)",
              border: "1px solid var(--outline-variant)",
              color: "var(--on-surface)",
            }}
          />
        </section>
      </div>

      {/* Footer */}
      <div className="px-5 py-3" style={{ borderTop: "1px solid var(--outline-variant)" }}>
        <div className="mb-2 h-1 w-full overflow-hidden rounded-full" style={{ background: "var(--s-high)" }}>
          <div
            style={{
              width: `${Math.round(completion(sections, answers) * 100)}%`,
              height: "100%",
              background: "var(--rt-strong-dot)",
            }}
          />
        </div>
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-[12px]" style={{ color: submitError ? "var(--rt-needswork)" : "var(--on-surface-variant)" }}>
            {submitError ??
              (!canSubmit
                ? "Answer “Would you trust it?” to submit."
                : saveState === "saving"
                  ? "Saving…"
                  : saveState === "error"
                    ? "Save failed — keep this tab open"
                    : saveState === "saved"
                      ? "Draft saved"
                      : initialStatus === "submitted"
                        ? "Submitted"
                        : "")}
          </span>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit || submitting}
            className="inline-flex h-10 items-center rounded-full px-5 text-[13.5px] font-bold"
            style={{
              background: "var(--m3-primary)",
              color: "var(--m3-on-primary)",
              opacity: !canSubmit || submitting ? 0.45 : 1,
              cursor: !canSubmit || submitting ? "not-allowed" : "pointer",
            }}
          >
            {submitting ? "Submitting…" : initialStatus === "submitted" ? "Resubmit & next" : "Submit & next"}
          </button>
        </div>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Question card
// ---------------------------------------------------------------------------

function QuestionCard({
  q,
  reviewId,
  answer,
  onAnswer,
  onToggleDetail,
}: {
  q: Question;
  reviewId: string;
  answer: Answer | undefined;
  onAnswer: (q: Question, patch: Partial<Answer>) => void;
  onToggleDetail: (q: Question, value: string) => void;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const stance = stanceOf(q, answer?.answer);
  const showNote = noteOpen || !!answer?.note;

  return (
    <li className="rounded-[14px] px-3.5 py-3" style={{ background: "var(--s-low)", border: "1px solid var(--outline-variant)" }}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold leading-snug" style={{ color: "var(--on-surface)" }}>
            {q.label}
          </div>
          {q.help && (
            <div className="mt-0.5 text-[11.5px] leading-snug" style={{ color: "var(--on-surface-variant)" }}>
              {q.help}
            </div>
          )}
        </div>
        {q.where && (
          <Link
            href={`/r/${reviewId}${q.where.path}${q.where.anchor ? `#${q.where.anchor}` : ""}`}
            className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-semibold whitespace-nowrap underline-offset-4 hover:underline"
            style={{ color: "var(--on-surface-variant)" }}
            title={`Show ${q.where.label} in the review`}
          >
            Show
            <ArrowUpRight className="size-3" />
          </Link>
        )}
      </div>

      <div
        className="mt-2 inline-block rounded-full px-2 py-0.5 text-[11px] font-bold"
        style={{ background: "var(--s-highest)", color: "var(--on-surface)" }}
      >
        Agent: {q.agentValue}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {q.options.map((opt) => {
          const selected = answer?.answer === opt.value;
          const tone = STANCE_STYLE[opt.stance];
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={selected}
              onClick={() => onAnswer(q, { answer: opt.value })}
              className="h-8 rounded-full px-3 text-[12.5px] font-semibold"
              style={
                selected
                  ? { background: tone.bg, color: tone.c, boxShadow: `inset 0 0 0 1.5px ${tone.c}` }
                  : { background: "var(--s-lowest)", color: "var(--on-surface)", boxShadow: "inset 0 0 0 1px var(--outline-variant)" }
              }
            >
              {opt.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setNoteOpen((v) => !v)}
          aria-label="Add a note"
          title="Add a note"
          className="flex size-8 items-center justify-center rounded-full"
          style={{ color: stance === "disagree" ? "var(--rt-needswork)" : "var(--on-surface-variant)" }}
        >
          <MessageSquarePlus className="size-4" />
        </button>
      </div>

      {stance === "disagree" && q.suggest && (
        <ChipRow
          label="Should be:"
          options={q.suggest}
          isOn={(v) => answer?.suggested === v}
          onToggle={(v) => onAnswer(q, { suggested: answer?.suggested === v ? undefined : v })}
        />
      )}
      {stance === "disagree" && q.details && (
        <ChipRow
          label="Which ones?"
          options={q.details}
          isOn={(v) => !!answer?.details?.includes(v)}
          onToggle={(v) => onToggleDetail(q, v)}
        />
      )}

      {showNote && (
        <textarea
          value={answer?.note ?? ""}
          onChange={(e) => onAnswer(q, { note: e.target.value })}
          placeholder="Why? What did it miss or get wrong?"
          rows={2}
          maxLength={1000}
          autoFocus={noteOpen && !answer?.note}
          className="mt-2.5 w-full resize-y rounded-[10px] px-3 py-2 text-[13px] outline-none focus:ring-2"
          style={{ background: "var(--s-lowest)", border: "1px solid var(--outline-variant)", color: "var(--on-surface)" }}
        />
      )}
    </li>
  );
}

function ChipRow({
  label,
  options,
  isOn,
  onToggle,
}: {
  label: string;
  options: Question["options"];
  isOn: (value: string) => boolean;
  onToggle: (value: string) => void;
}) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      <span className="text-[11.5px] font-semibold" style={{ color: "var(--on-surface-variant)" }}>
        {label}
      </span>
      {options.map((s) => {
        const on = isOn(s.value);
        return (
          <button
            key={s.value}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(s.value)}
            className="h-7 min-w-7 rounded-full px-2.5 text-[12px] font-semibold"
            style={
              on
                ? { background: "var(--m3-primary)", color: "var(--m3-on-primary)" }
                : { background: "var(--s-lowest)", color: "var(--on-surface)", boxShadow: "inset 0 0 0 1px var(--outline-variant)" }
            }
          >
            {s.label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Site block — URL, password, what the agent read
// ---------------------------------------------------------------------------

function SiteBlock({
  meta,
  snapshot,
}: {
  meta: CalibrationData["meta"];
  snapshot: CalibrationData["snapshot"];
}) {
  return (
    <div className="rounded-[14px] p-3.5" style={{ background: "var(--s-container)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={meta.portfolioUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold"
          style={{ background: "var(--m3-primary)", color: "var(--m3-on-primary)" }}
        >
          <ExternalLink className="size-3.5" />
          Open site
        </a>
        <PasswordChip password={meta.password} unrecorded={meta.hadPasswordUnrecorded} />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]" style={{ color: "var(--on-surface-variant)" }}>
        <span className="capitalize">Heat: {meta.heatLevel}</span>
        <span>·</span>
        <span className="font-mono">{meta.promptVersion ?? "prompt unversioned"}</span>
      </div>
      {meta.failureReason && (
        <p className="mt-2 text-[12px] [overflow-wrap:anywhere]" style={{ color: "var(--rt-needswork)" }}>
          {meta.failureReason}
        </p>
      )}

      <details className="group mt-2.5">
        <summary
          className="flex cursor-pointer list-none items-center justify-between text-[12.5px] font-semibold"
          style={{ color: "var(--on-surface)" }}
        >
          What the agent read
          <span className="flex items-center gap-1 text-[11.5px] font-normal" style={{ color: "var(--on-surface-variant)" }}>
            {snapshot ? `${snapshot.pages.length} page${snapshot.pages.length === 1 ? "" : "s"}` : "not recorded"}
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
          </span>
        </summary>
        {!snapshot ? (
          <p className="mt-2 text-[12px]" style={{ color: "var(--on-surface-variant)" }}>
            This review ran before crawl snapshots were saved.
          </p>
        ) : (
          <div className="mt-2 flex flex-col gap-1.5">
            {snapshot.pages.map((p, i) => (
              <details key={`${p.url}-${i}`} className="rounded-[10px] px-2.5 py-1.5" style={{ background: "var(--s-lowest)" }}>
                <summary className="flex cursor-pointer items-center gap-2 text-[12px]" style={{ color: "var(--on-surface)" }}>
                  <span className="shrink-0 font-semibold">{p.role === "homepage" ? "Home" : `Page ${i}`}</span>
                  <span className="min-w-0 flex-1 truncate" title={p.url} style={{ color: "var(--on-surface-variant)" }}>
                    {p.title || p.url}
                  </span>
                  <span className="shrink-0 tabular-nums" style={{ color: "var(--on-surface-variant)" }}>
                    {p.textChars.toLocaleString()}
                  </span>
                </summary>
                <pre
                  className="mt-1.5 max-h-60 overflow-auto text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
                  style={{ color: "var(--on-surface)" }}
                >
                  {p.text || "(no text extracted)"}
                </pre>
              </details>
            ))}
            {snapshot.errors.length > 0 && (
              <ul className="list-disc pl-5 text-[11.5px]" style={{ color: "var(--rt-developing)" }}>
                {snapshot.errors.map((e, i) => (
                  <li key={i} className="[overflow-wrap:anywhere]">{e}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </details>
    </div>
  );
}

function PasswordChip({ password, unrecorded }: { password: string | null; unrecorded: boolean }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!password) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px]" style={{ color: "var(--on-surface-variant)" }}>
        <KeyRound className="size-3.5" />
        {unrecorded ? "Password used, not stored" : "No password"}
      </span>
    );
  }
  return (
    <span
      className="inline-flex h-9 items-center gap-0.5 rounded-full pr-1 pl-3 text-[12.5px]"
      style={{ background: "var(--rt-developing-bg)", color: "var(--rt-developing)" }}
    >
      <KeyRound className="size-3.5" />
      <span className="ml-1 max-w-[9rem] truncate font-mono">{shown ? password : "••••••••"}</span>
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? "Hide password" : "Show password"}
        className="rounded-full p-1.5 hover:bg-black/5"
      >
        {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
      </button>
      <button
        type="button"
        aria-label="Copy password"
        className="rounded-full p-1.5 hover:bg-black/5"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(password);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          } catch {
            setShown(true);
          }
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </span>
  );
}
