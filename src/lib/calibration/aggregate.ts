/**
 * Aggregation over graded reviews: per-review stats for the queue, and
 * per-criterion agreement for the calibration brief.
 */
import type { ReviewReport } from "../types";
import { parseCrawlSnapshot } from "../agent/crawl-snapshot";
import {
  allQuestions,
  buildSections,
  sectionKey,
  stanceOf,
  type Answer,
  type GradeAnswers,
  type Question,
  type Section,
  type SectionAnswer,
} from "./questions";

/** Minimum disagreements AND rate for a criterion to count as systematic. */
export const SYSTEMATIC_MIN_COUNT = 3;
export const SYSTEMATIC_MIN_RATE = 0.3;

export interface GradedReview {
  review: {
    id: string;
    portfolioUrl: string;
    heatLevel: string;
    status: string;
    report: string | null;
    crawlSnapshot: string | null;
    promptVersion: string | null;
  };
  answers: GradeAnswers;
  trust: string | null;
}

export function parseAnswers(raw: string | null | undefined): GradeAnswers {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as GradeAnswers;
  } catch {
    return {};
  }
}

export function sectionsFor(review: GradedReview["review"]): Section[] {
  let report: ReviewReport | null = null;
  try {
    report = review.report ? (JSON.parse(review.report) as ReviewReport) : null;
  } catch {
    report = null;
  }
  return buildSections({
    report,
    snapshot: parseCrawlSnapshot(review.crawlSnapshot),
    status: review.status,
    heatLevel: review.heatLevel,
  });
}

export interface GradeStats {
  agree: number;
  disagree: number;
  answered: number;
  total: number;
}

export function gradeStats(sections: Section[], answers: GradeAnswers): GradeStats {
  const stats: GradeStats = { agree: 0, disagree: 0, answered: 0, total: 0 };
  for (const q of allQuestions(sections)) {
    stats.total++;
    const stance = stanceOf(q, (answers[q.id] as Answer | undefined)?.answer);
    if (!stance) continue;
    stats.answered++;
    if (stance === "agree") stats.agree++;
    if (stance === "disagree") stats.disagree++;
  }
  return stats;
}

/** agree / (agree + disagree); null when nothing was judged. */
export function agreementRate(s: Pick<GradeStats, "agree" | "disagree">): number | null {
  const judged = s.agree + s.disagree;
  return judged > 0 ? s.agree / judged : null;
}

// ---------------------------------------------------------------------------
// Per-criterion rollup
// ---------------------------------------------------------------------------

export interface Disagreement {
  reviewId: string;
  portfolioUrl: string;
  heatLevel: string;
  question: Question;
  answerLabel: string;
  suggested?: string;
  details?: string[];
  note?: string;
}

export interface GroupRollup {
  group: string;
  label: string;
  agree: number;
  disagree: number;
  /** Count per disagreeing answer label, e.g. { "Too high": 5 }. */
  directions: Record<string, number>;
  /** Count per "which ones?" pick, e.g. { "Typography": 3 }. */
  details: Record<string, number>;
  agentScores: number[];
  suggestedScores: number[];
  items: Disagreement[];
}

export function rollup(graded: GradedReview[]): GroupRollup[] {
  const groups = new Map<string, GroupRollup>();
  for (const g of graded) {
    for (const q of allQuestions(sectionsFor(g.review))) {
      const a = g.answers[q.id] as Answer | undefined;
      const stance = stanceOf(q, a?.answer);
      if (!stance || stance === "neutral") continue;
      let r = groups.get(q.group);
      if (!r) {
        r = {
          group: q.group,
          label: q.label,
          agree: 0,
          disagree: 0,
          directions: {},
          details: {},
          agentScores: [],
          suggestedScores: [],
          items: [],
        };
        groups.set(q.group, r);
      }
      if (q.agentNumeric != null) r.agentScores.push(q.agentNumeric);
      if (stance === "agree") {
        r.agree++;
        if (q.kind === "score" && q.agentNumeric != null) {
          r.suggestedScores.push(q.agentNumeric);
        }
        continue;
      }
      r.disagree++;
      const answerLabel =
        q.options.find((opt) => opt.value === a?.answer)?.label ?? a?.answer ?? "";
      r.directions[answerLabel] = (r.directions[answerLabel] ?? 0) + 1;
      for (const d of a?.details ?? []) {
        const label = q.details?.find((opt) => opt.value === d)?.label ?? d;
        r.details[label] = (r.details[label] ?? 0) + 1;
      }
      if (q.kind === "score" && q.agentNumeric != null) {
        // No explicit pick → assume one step off in the stated direction.
        const implied =
          a?.answer === "too_high" ? q.agentNumeric - 1 : q.agentNumeric + 1;
        r.suggestedScores.push(a?.suggested ? Number(a.suggested) : implied);
      }
      r.items.push({
        reviewId: g.review.id,
        portfolioUrl: g.review.portfolioUrl,
        heatLevel: g.review.heatLevel,
        question: q,
        answerLabel,
        suggested: a?.suggested,
        details: a?.details?.map(
          (d) => q.details?.find((opt) => opt.value === d)?.label ?? d,
        ),
        note: a?.note,
      });
    }
  }
  return [...groups.values()].sort(
    (a, b) => disagreeRate(b) - disagreeRate(a) || b.disagree - a.disagree,
  );
}

export function disagreeRate(r: Pick<GroupRollup, "agree" | "disagree">): number {
  const n = r.agree + r.disagree;
  return n > 0 ? r.disagree / n : 0;
}

export function isSystematic(r: GroupRollup): boolean {
  return r.disagree >= SYSTEMATIC_MIN_COUNT && disagreeRate(r) >= SYSTEMATIC_MIN_RATE;
}

export function tagCounts(graded: GradedReview[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const g of graded) {
    for (const [key, value] of Object.entries(g.answers)) {
      if (!key.startsWith("section:")) continue;
      for (const t of (value as SectionAnswer).tags ?? []) {
        counts[t] = (counts[t] ?? 0) + 1;
      }
    }
  }
  return counts;
}

export function sectionNotes(
  g: GradedReview,
): Array<{ section: Section; tags: string[]; note?: string }> {
  return sectionsFor(g.review)
    .map((section) => {
      const sa = (g.answers[sectionKey(section.id)] ?? {}) as SectionAnswer;
      return { section, tags: sa.tags ?? [], note: sa.note?.trim() || undefined };
    })
    .filter((s) => s.tags.length > 0 || s.note);
}
