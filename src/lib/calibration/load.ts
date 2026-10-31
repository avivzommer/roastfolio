/**
 * Server-side loader for the calibration panel that sits on top of the
 * review page. Only called after isAdmin() — it decrypts the designer's
 * case-study password.
 */
import { prisma } from "../db";
import { decryptSecret } from "../secret-box";
import { parseCrawlSnapshot, type CrawlSnapshot } from "../agent/crawl-snapshot";
import type { ReviewReport } from "../types";
import { parseAnswers } from "./aggregate";
import { GRADABLE_REVIEW } from "./queue";
import { buildSections, type GradeAnswers, type Section } from "./questions";

export interface CalibrationMeta {
  portfolioUrl: string;
  heatLevel: string;
  status: string;
  failureReason: string | null;
  promptVersion: string | null;
  password: string | null;
  /** The crawl used a password but this review predates storing it. */
  hadPasswordUnrecorded: boolean;
}

export interface CalibrationData {
  reviewId: string;
  meta: CalibrationMeta;
  snapshot: CrawlSnapshot | null;
  sections: Section[];
  initialAnswers: GradeAnswers;
  initialStatus: string | null;
  /** Reviews still waiting for a grade, excluding this one. */
  waiting: number;
}

export async function loadCalibration(reviewId: string): Promise<CalibrationData | null> {
  const [review, waiting] = await Promise.all([
    prisma.review.findUnique({ where: { id: reviewId }, include: { grade: true } }),
    prisma.review.count({
      where: {
        id: { not: reviewId },
        ...GRADABLE_REVIEW,
        OR: [{ grade: null }, { grade: { status: "draft" } }],
      },
    }),
  ]);
  if (!review) return null;

  let report: ReviewReport | null = null;
  try {
    report = review.report ? (JSON.parse(review.report) as ReviewReport) : null;
  } catch {
    report = null;
  }
  const snapshot = parseCrawlSnapshot(review.crawlSnapshot);

  return {
    reviewId: review.id,
    meta: {
      portfolioUrl: review.portfolioUrl,
      heatLevel: review.heatLevel,
      status: review.status,
      failureReason: review.failureReason,
      promptVersion: review.promptVersion,
      password: decryptSecret(review.casePasswordEnc),
      hadPasswordUnrecorded: !review.casePasswordEnc && !!snapshot?.passwordUsed,
    },
    snapshot,
    sections: buildSections({
      report,
      snapshot,
      status: review.status,
      heatLevel: review.heatLevel,
    }),
    initialAnswers: parseAnswers(review.grade?.answers),
    initialStatus: review.grade?.status ?? null,
    waiting,
  };
}
