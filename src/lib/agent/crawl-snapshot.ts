/**
 * What the crawler handed the LLM, minus the screenshot bytes (those are
 * already on disk under /screenshots/<id>/). Stored on Review.crawlSnapshot
 * so the admin can grade a review against the evidence the agent saw.
 */
import type { CrawledPortfolio } from "./crawler";

export interface CrawlSnapshotPage {
  role: "homepage" | "case_study";
  url: string;
  title: string;
  textChars: number;
  text: string;
  screenshotPath?: string;
}

export interface CrawlSnapshot {
  pages: CrawlSnapshotPage[];
  errors: string[];
  passwordUsed: boolean;
}

export function toCrawlSnapshot(
  crawl: CrawledPortfolio,
  passwordUsed: boolean,
): CrawlSnapshot {
  const page = (
    p: CrawledPortfolio["homepage"],
    role: CrawlSnapshotPage["role"],
  ): CrawlSnapshotPage => ({
    role,
    url: p.url,
    title: p.title,
    textChars: p.text.length,
    text: p.text,
    screenshotPath: p.screenshotPath,
  });
  return {
    pages: [
      page(crawl.homepage, "homepage"),
      ...crawl.caseStudies.map((p) => page(p, "case_study")),
    ],
    errors: crawl.errors,
    passwordUsed,
  };
}

export function parseCrawlSnapshot(raw: string | null): CrawlSnapshot | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CrawlSnapshot;
  } catch {
    return null;
  }
}
