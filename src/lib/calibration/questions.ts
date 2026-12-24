/**
 * Calibration question bank — 12 questions per review.
 *
 * Each question judges one *area* of the agent's work rather than every
 * single claim, so grading takes a couple of minutes while reading the
 * real review page. When the admin disagrees, optional "which ones?" chips
 * capture the specifics (e.g. Typography, Research), so the brief still
 * shows which criterion keeps going wrong.
 *
 * Pure and client-safe: rendered by the calibration panel, and re-derived
 * by the brief builder from the stored report.
 */
import type { CrawlSnapshot } from "../agent/crawl-snapshot";
import {
  HOMEPAGE_ISSUE_LABEL,
  SENIORITY_LABEL,
  VERDICT_LABEL,
  type ActionCheck,
  type ProveCheck,
  type ReviewReport,
  type Verdict,
} from "../types";

/** How an answer counts in the brief. */
export type Stance = "agree" | "disagree" | "neutral";

export interface QuestionOption {
  value: string;
  label: string;
  stance: Stance;
}

export type QuestionKind = "score" | "verdict" | "check" | "choice";

/** Where in the review page a question's evidence lives. */
export interface QuestionWhere {
  /** Path under /r/[id], e.g. "" (summary), "/homepage", "/case/cs-1". */
  path: string;
  anchor?: string;
  label: string;
}

export interface Question {
  id: string;
  /** Aggregation key in the brief. Same as id now that questions are per-area. */
  group: string;
  kind: QuestionKind;
  label: string;
  help?: string;
  /** What the agent said, short — "Pass", "4/5 · cases 4, 3, 4". */
  agentValue: string;
  /** Numeric agent value for score averages in the brief. */
  agentNumeric?: number;
  options: QuestionOption[];
  /** Optional "should be" picker shown after a disagreement. */
  suggest?: QuestionOption[];
  /** Optional "which ones?" multi-select shown after a disagreement. */
  details?: QuestionOption[];
  where?: QuestionWhere;
}

export interface Section {
  id: string;
  title: string;
  questions: Question[];
}

export interface Answer {
  answer?: string;
  suggested?: string;
  details?: string[];
  note?: string;
  agentValue?: string;
}

/** Review-level problem tags + note live under `section:<id>`. */
export interface SectionAnswer {
  tags?: string[];
  note?: string;
}

export type GradeAnswers = Record<string, Answer | SectionAnswer>;

export const PROBLEM_TAGS = [
  { value: "hallucinated", label: "Hallucinated" },
  { value: "missed_evidence", label: "Missed visible evidence" },
  { value: "misread_screenshot", label: "Misread screenshot" },
  { value: "too_generic", label: "Too generic" },
  { value: "repetitive", label: "Repetitive" },
] as const;

/** The section whose footer carries the review-level tags + note. */
export const NOTES_SECTION_ID = "bottom";

export const ACTION_LABEL: Record<keyof ActionCheck, string> = {
  appeal: "Appeal",
  clarity: "Clarity",
  typography: "Typography",
  interaction: "Interaction",
  order: "Order",
  navigation: "Navigation",
};

export const PROVE_LABEL: Record<keyof ProveCheck, string> = {
  problem: "Problem",
  research: "Research",
  options: "Options",
  verification: "Verification",
  edgeCases: "Edge cases",
};

export const sectionKey = (sectionId: string) => `section:${sectionId}`;

// ---------------------------------------------------------------------------
// Option sets
// ---------------------------------------------------------------------------

const o = (value: string, label: string, stance: Stance): QuestionOption => ({
  value,
  label,
  stance,
});

const SCORE_OPTIONS = [
  o("agree", "Fair", "agree"),
  o("too_high", "Too high", "disagree"),
  o("too_low", "Too low", "disagree"),
];

const SCORE_SUGGEST = [1, 2, 3, 4, 5].map((n) => o(String(n), String(n), "neutral"));

const CHECK_OPTIONS = [
  o("agree", "Accurate", "agree"),
  o("some_wrong", "Some wrong", "disagree"),
  o("mostly_wrong", "Mostly wrong", "disagree"),
];

const VERDICT_ORDER: Verdict[] = [
  "fail",
  "weak_pass",
  "borderline",
  "pass",
  "strong_pass",
  "unable_to_evaluate",
];

const SUMMARY_CONTEXT: QuestionWhere = { path: "", anchor: "context", label: "Scores & risks" };

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function caseLink(report: ReviewReport): QuestionWhere | undefined {
  const cs = report.caseStudies?.[0];
  if (!cs) return undefined;
  return { path: `/case/${cs.id || "cs-1"}`, anchor: "case-criteria", label: "Case studies" };
}

function caseScores(report: ReviewReport, key: "uiCraft" | "uxThinking"): string {
  const xs = (report.caseStudies ?? [])
    .map((cs) => cs.scores?.[key]?.score)
    .filter((n): n is number => n != null);
  return xs.length ? ` · cases ${xs.join(", ")}` : "";
}

function checkSummary(
  report: ReviewReport,
  pick: "actionCheck" | "proveCheck",
): string | null {
  let pass = 0;
  let fail = 0;
  let unknown = 0;
  let any = false;
  for (const cs of report.caseStudies ?? []) {
    const check = cs[pick];
    if (!check) continue;
    any = true;
    for (const v of Object.values(check) as Array<{ verdict: string }>) {
      if (v.verdict === "pass") pass++;
      else if (v.verdict === "fail") fail++;
      else unknown++;
    }
  }
  if (!any) return null;
  return `${pass} pass · ${fail} fail${unknown ? ` · ${unknown} can't tell` : ""}`;
}

function accessQuestion(snapshot: CrawlSnapshot | null, reviewed: number): Question {
  const crawled = snapshot?.pages.filter((p) => p.role === "case_study").length;
  return {
    id: "access.sawSite",
    group: "access.sawSite",
    kind: "choice",
    label: "Did it read the right pages?",
    help: "Open the site yourself. Did the agent reach the real work and pick the best case studies?",
    agentValue: snapshot
      ? `${crawled} crawled · ${reviewed} reviewed`
      : `${reviewed} reviewed`,
    options: [
      o("agree", "Yes", "agree"),
      o("missed_case_studies", "Missed / wrong case studies", "disagree"),
      o("blocked_gate", "Blocked by a gate", "disagree"),
      o("site_broken", "Site broken for me too", "neutral"),
    ],
  };
}

export const TRUST_QUESTION: Question = {
  id: "trust",
  group: "trust",
  kind: "choice",
  label: "Would you trust this review as-is?",
  agentValue: "—",
  options: [
    o("yes", "Yes", "agree"),
    o("mostly", "Mostly", "neutral"),
    o("no", "No", "disagree"),
  ],
};

export function buildSections(args: {
  report: ReviewReport | null;
  snapshot: CrawlSnapshot | null;
  status: string;
  heatLevel: string;
}): Section[] {
  const { report: r, snapshot, status, heatLevel } = args;

  if (!r || status === "failed") {
    return [
      {
        id: "access",
        title: "Access",
        questions: [
          accessQuestion(snapshot, 0),
          {
            id: "access.failureCorrect",
            group: "access.failureCorrect",
            kind: "choice",
            label: "Was failing this review the right call?",
            agentValue: "Failed",
            options: [
              o("agree", "Yes, nothing to review", "agree"),
              o("wrong", "No — the site works", "disagree"),
            ],
          },
        ],
      },
      { id: NOTES_SECTION_ID, title: "Bottom line", questions: [TRUST_QUESTION] },
    ];
  }

  const csWhere = caseLink(r);
  const craft: Question[] = [
    {
      id: "craft.ui",
      group: "craft.ui",
      kind: "score",
      label: "UI craft scores",
      help: "Visual execution: hierarchy, spacing, typography, consistency.",
      agentValue: `${r.scores?.uiCraft ?? "—"}/5${caseScores(r, "uiCraft")}`,
      agentNumeric: r.scores?.uiCraft,
      options: SCORE_OPTIONS,
      suggest: SCORE_SUGGEST,
      where: SUMMARY_CONTEXT,
    },
    {
      id: "craft.ux",
      group: "craft.ux",
      kind: "score",
      label: "UX thinking scores",
      help: "Flows, edge cases, decisions backed by user understanding.",
      agentValue: `${r.scores?.uxThinking ?? "—"}/5${caseScores(r, "uxThinking")}`,
      agentNumeric: r.scores?.uxThinking,
      options: SCORE_OPTIONS,
      suggest: SCORE_SUGGEST,
      where: SUMMARY_CONTEXT,
    },
  ];
  const action = checkSummary(r, "actionCheck");
  if (action) {
    craft.push({
      id: "checks.action",
      group: "checks.action",
      kind: "check",
      label: "UI checks (ACTION)",
      help: "Pass/fail per case study on Appeal, Clarity, Typography, Interaction, Order, Navigation.",
      agentValue: action,
      options: CHECK_OPTIONS,
      details: (Object.keys(ACTION_LABEL) as (keyof ActionCheck)[]).map((k) =>
        o(k, ACTION_LABEL[k], "neutral"),
      ),
      where: csWhere,
    });
  }
  const prove = checkSummary(r, "proveCheck");
  if (prove) {
    craft.push({
      id: "checks.prove",
      group: "checks.prove",
      kind: "check",
      label: "UX checks (PROVE)",
      help: "Pass/fail per case study on Problem, Research, Options, Verification, Edge cases.",
      agentValue: prove,
      options: CHECK_OPTIONS,
      details: (Object.keys(PROVE_LABEL) as (keyof ProveCheck)[]).map((k) =>
        o(k, PROVE_LABEL[k], "neutral"),
      ),
      where: csWhere,
    });
  }

  const issuesFound = r.homepage
    ? Object.values(r.homepage.issues ?? {}).filter((i) => i?.present).length
    : 0;

  return [
    {
      id: "access",
      title: "Access",
      questions: [accessQuestion(snapshot, r.caseStudies?.length ?? 0)],
    },
    {
      id: "verdict",
      title: "The verdict",
      questions: [
        {
          id: "overall.verdict",
          group: "overall.verdict",
          kind: "verdict",
          label: "Verdict",
          agentValue: VERDICT_LABEL[r.verdict] ?? r.verdict,
          options: [
            o("agree", "Agree", "agree"),
            o("too_harsh", "Too harsh", "disagree"),
            o("too_generous", "Too generous", "disagree"),
          ],
          suggest: VERDICT_ORDER.map((v) => o(v, VERDICT_LABEL[v], "neutral")),
          where: SUMMARY_CONTEXT,
        },
        {
          id: "overall.seniority",
          group: "overall.seniority",
          kind: "verdict",
          label: "Seniority it reads as",
          agentValue: SENIORITY_LABEL[r.inferredSeniority] ?? r.inferredSeniority,
          options: [
            o("agree", "Agree", "agree"),
            o("too_high", "More junior", "disagree"),
            o("too_low", "More senior", "disagree"),
          ],
          where: SUMMARY_CONTEXT,
        },
      ],
    },
    { id: "craft", title: "Craft & thinking", questions: craft },
    {
      id: "content",
      title: "What it told the designer",
      questions: [
        ...(r.homepage
          ? [
              {
                id: "homepage",
                group: "homepage",
                kind: "check" as const,
                label: "Homepage evaluation",
                help: "Its two homepage scores and the common-mistake checks.",
                agentValue: `${r.homepage.overallScore}/5 · ${issuesFound} issue${issuesFound === 1 ? "" : "s"} found`,
                agentNumeric: r.homepage.overallScore,
                options: [
                  o("agree", "Accurate", "agree"),
                  o("missed", "Missed issues", "disagree"),
                  o("false_alarm", "False alarms", "disagree"),
                ],
                details: [
                  o("scores", "Scores", "neutral"),
                  ...(Object.keys(HOMEPAGE_ISSUE_LABEL) as (keyof typeof HOMEPAGE_ISSUE_LABEL)[]).map(
                    (k) => o(k, HOMEPAGE_ISSUE_LABEL[k], "neutral"),
                  ),
                ],
                where: { path: "/homepage", anchor: "homepage-criteria", label: "Homepage" },
              },
            ]
          : []),
        {
          id: "risks",
          group: "risks",
          kind: "choice",
          label: "Review risks",
          agentValue: `${r.redFlags?.length ?? 0} flagged`,
          options: [
            o("agree", "All real", "agree"),
            o("not_real", "Some not real", "disagree"),
            o("wrong_severity", "Wrong severity", "disagree"),
            o("missed", "Missed a big one", "disagree"),
          ],
          where: SUMMARY_CONTEXT,
        },
        {
          id: "advice",
          group: "advice",
          kind: "choice",
          label: "Growth lever & action plan",
          help: "“The one thing to work on” and its three next steps.",
          agentValue: `${r.priorityActionPlan?.length ?? 0} actions`,
          options: [
            o("agree", "Right focus", "agree"),
            o("generic", "Too generic", "disagree"),
            o("wrong_focus", "Wrong focus", "disagree"),
          ],
          where: { path: "", label: "The move" },
        },
      ],
    },
    {
      id: NOTES_SECTION_ID,
      title: "Bottom line",
      questions: [
        {
          id: "writing.tone",
          group: "writing.tone",
          kind: "choice",
          label: `Tone fits "${heatLevel}"?`,
          agentValue: heatLevel,
          options: [
            o("agree", "Yes", "agree"),
            o("too_soft", "Too soft", "disagree"),
            o("too_harsh", "Too harsh", "disagree"),
          ],
        },
        TRUST_QUESTION,
      ],
    },
  ];
}

export function allQuestions(sections: Section[]): Question[] {
  return sections.flatMap((s) => s.questions);
}

export function stanceOf(q: Question, answer: string | undefined): Stance | null {
  if (!answer) return null;
  return q.options.find((opt) => opt.value === answer)?.stance ?? null;
}

/**
 * Access answers that leave nothing else to judge: the agent read the wrong
 * pages, hit a gate, or the site is broken. The rest of the grade is skipped.
 */
export const ACCESS_STOP_ANSWERS = new Set([
  "missed_case_studies",
  "blocked_gate",
  "site_broken",
]);

export function accessStopped(answers: GradeAnswers): boolean {
  const a = (answers["access.sawSite"] as Answer | undefined)?.answer;
  return !!a && ACCESS_STOP_ANSWERS.has(a);
}

/** Only the parts of a grade that still count once access stopped it. */
export function accessOnly(answers: GradeAnswers): GradeAnswers {
  const out: GradeAnswers = {};
  for (const [k, v] of Object.entries(answers)) {
    if (k.startsWith("access.") || k === sectionKey(NOTES_SECTION_ID)) out[k] = v;
  }
  return out;
}

/** Share of questions answered, 0–1. */
export function completion(sections: Section[], answers: GradeAnswers): number {
  if (accessStopped(answers)) return 1;
  const qs = allQuestions(sections);
  if (qs.length === 0) return 0;
  const done = qs.filter((q) => (answers[q.id] as Answer | undefined)?.answer).length;
  return done / qs.length;
}
