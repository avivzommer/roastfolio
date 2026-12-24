/**
 * Reviewer orchestrator.
 *
 * Single entry point for "given a reviewId, do the whole thing":
 *   crawl → LLM → parse → save.
 *
 * Called fire-and-forget from submitReview. Errors are caught and recorded
 * on the Review row (status="failed", failureReason set) — they never throw
 * out of this function.
 *
 * Also responsible for injecting screenshot paths into the LLM report,
 * since the LLM doesn't know about file paths.
 */

import path from "node:path";
import { prisma } from "../db";
import type { Seniority } from "../types";
import { crawlPortfolio, isPasswordGatePage } from "./crawler";
import { generateReview } from "./llm";
import { PROMPT_VERSION, type HeatLevel } from "./prompt";
import { toCrawlSnapshot } from "./crawl-snapshot";
import { decryptSecret } from "../secret-box";
import { classifyError, logReviewError } from "../review-errors";
import { autoCleanupIfDue } from "../screenshot-cleanup";

function screenshotPaths(reviewId: string): {
  screenshotDir: string;
  publicPathPrefix: string;
} {
  return {
    screenshotDir: path.join(
      process.cwd(),
      "public",
      "screenshots",
      reviewId,
    ),
    publicPathPrefix: `/screenshots/${reviewId}`,
  };
}

/**
 * Fewest case studies the crawl must open before a roast runs. Defaults to 1;
 * set MIN_CASE_STUDIES=0 to allow homepage-only roasts again.
 */
function minCaseStudies(): number {
  const env = Number(process.env.MIN_CASE_STUDIES);
  return Number.isInteger(env) && env >= 0 ? env : 1;
}

export async function runAgent(reviewId: string): Promise<void> {
  const start = Date.now();
  let phase = "load";

  console.log(`[agent] ${reviewId} starting`);

  try {
    const row = await prisma.review.findUnique({ where: { id: reviewId } });
    if (!row) {
      console.warn(`[agent] no review row ${reviewId}; aborting`);
      return;
    }
    console.log(`[agent] ${reviewId} loaded row url=${row.portfolioUrl}`);

    // Free old screenshots before writing new ones (at most daily, or now if
    // the volume is nearly full). Best-effort: never blocks the roast.
    await autoCleanupIfDue();

    phase = "crawl";
    console.log(`[agent] ${reviewId} phase=crawl starting`);
    const casePassword =
      row.casePassword ?? decryptSecret(row.casePasswordEnc);
    const providedPassword = !!casePassword;
    const crawl = await crawlPortfolio(row.portfolioUrl, {
      ...screenshotPaths(reviewId),
      casePassword,
    });
    console.log(
      `[agent] ${reviewId} phase=crawl done; caseStudies=${crawl.caseStudies.length}; errors=${crawl.errors.length}`,
    );

    // Record what the agent is about to read, so the admin can grade the
    // review against the same evidence. Saved before the LLM phase so failed
    // reviews keep it too.
    await prisma.review
      .update({
        where: { id: reviewId },
        data: {
          crawlSnapshot: JSON.stringify(toCrawlSnapshot(crawl, providedPassword)),
          promptVersion: PROMPT_VERSION,
        },
      })
      .catch((err) => {
        console.warn(`[agent] ${reviewId} failed to save crawlSnapshot:`, err);
      });

    // Clear the legacy plain-text password the moment it has served its
    // purpose. The encrypted copy (casePasswordEnc) stays for admin grading.
    if (row.casePassword) {
      await prisma.review
        .update({ where: { id: reviewId }, data: { casePassword: null } })
        .catch((err) => {
          console.warn(
            `[agent] ${reviewId} failed to clear casePassword:`,
            err,
          );
        });
    }

    // Don't spend an LLM call when the crawl found too little to review: a
    // password gate, a nearly empty page, or fewer case studies than the
    // minimum (by default, none at all). A roast built on the homepage alone
    // reads as a verdict on work the agent never saw.
    const noCaseStudies = crawl.caseStudies.length === 0;
    const homepageGated = isPasswordGatePage(crawl.homepage.text);
    const homepageEmpty = crawl.homepage.text.length < 40;
    const tooFewCaseStudies = crawl.caseStudies.length < minCaseStudies();
    if ((noCaseStudies && (homepageGated || homepageEmpty)) || tooFewCaseStudies) {
      const userMessage =
        noCaseStudies && homepageGated
          ? providedPassword
            ? "We couldn't get past the password on this page. Double-check the password, or submit your portfolio's homepage instead."
            : "This link opens a password-protected page, so there was nothing we could read. Submit your portfolio's homepage instead, or tick “My portfolio needs a password” and add it."
          : noCaseStudies && homepageEmpty
            ? "We couldn't find any readable content at this link. Make sure it's your portfolio's homepage and that it's publicly accessible."
            : "We couldn't open enough of your case studies to give a fair roast. Make sure each project links to its own page that anyone can open, then try again.";
      // "gated" = locked and no password given: nobody, including the admin,
      // can review it, so the calibration queue skips these.
      const failureKind =
        noCaseStudies && homepageGated && !providedPassword ? "gated" : "user";
      await prisma.review.update({
        where: { id: reviewId },
        data: {
          status: "failed",
          failureReason: userMessage,
          failureKind,
        },
      });
      // Still worth logging — a run of these in a week can hint at a crawler
      // regression rather than real portfolios being bad.
      void logReviewError({
        reviewId,
        phase: "crawl",
        kind: "user",
        message: userMessage,
        portfolioUrl: row.portfolioUrl,
      });
      console.warn(
        `[agent] ${reviewId} empty crawl after ${Date.now() - start}ms`,
      );
      return;
    }

    phase = "llm";
    console.log(`[agent] ${reviewId} phase=llm starting`);
    // Older rows may not have heatLevel — fall back to "honest".
    const heatLevel: HeatLevel =
      (row.heatLevel as HeatLevel | undefined) ?? "honest";
    const result = await generateReview({
      portfolioUrl: row.portfolioUrl,
      targetSeniority: row.targetSeniority as Seniority,
      heatLevel,
      crawl,
      providedPassword,
    });

    // Inject screenshot paths the LLM doesn't know about.
    if (result.report.homepage) {
      result.report.homepage.screenshotPath =
        crawl.homepage.screenshotPath ?? "";
    }
    for (const cs of result.report.caseStudies) {
      const matched = crawl.caseStudies.find((c) => c.url === cs.url);
      cs.screenshotPath = matched?.screenshotPath ?? "";
    }

    phase = "save";
    await prisma.review.update({
      where: { id: reviewId },
      data: {
        status: "completed",
        report: JSON.stringify(result.report),
        costCents: result.costCents,
      },
    });

    console.log(
      `[agent] ${reviewId} ${result.isMock ? "MOCK" : "real"} in ${
        Date.now() - start
      }ms; cost=${result.costCents}¢; cs=${crawl.caseStudies.length}→${
        result.report.caseStudies.length
      }; errors=${crawl.errors.length}`,
    );
  } catch (err) {
    const { kind, message } = classifyError(err, phase);
    console.error(
      `[agent] ${reviewId} FAILED in phase=${phase} after ${
        Date.now() - start
      }ms (${kind}):`,
      message,
    );

    // Load the portfolio URL for the error log; may fail if the row itself
    // is unreachable, which we tolerate.
    const row = await prisma.review
      .findUnique({
        where: { id: reviewId },
        select: { portfolioUrl: true },
      })
      .catch(() => null);

    void logReviewError({
      reviewId,
      phase,
      kind,
      message: `${phase}: ${message}`,
      portfolioUrl: row?.portfolioUrl,
    });

    // Store a technical reason for admin visibility, plus the kind so the
    // user-facing processing page can swap in friendlier copy for "system"
    // failures that aren't the designer's fault.
    await prisma.review
      .update({
        where: { id: reviewId },
        data: {
          status: "failed",
          failureReason: `${phase}: ${message}`.slice(0, 500),
          failureKind: kind,
          // Also wipe the legacy plain-text password on failure.
          casePassword: null,
        },
      })
      .catch(() => {});
  }
}
