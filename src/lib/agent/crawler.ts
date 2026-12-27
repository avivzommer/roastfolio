/**
 * Portfolio crawler — Firecrawl-powered.
 *
 * The reviewer agent needs to *see* a portfolio the way a human does, not
 * the way `curl` does. Modern portfolios (Framer, Webflow, custom Next sites)
 * render almost nothing in raw HTML — text appears only after JS runs.
 *
 * Instead of running Playwright/Chromium inside our container (which was
 * flaky on Railway's shared CPU and added ~1.6GB to the image), we call
 * Firecrawl's hosted scrape API: they run the browser, we get back
 * markdown + links + a hosted screenshot URL.
 *
 * For password-gated case studies, Firecrawl's `actions` parameter lets us
 * script a click + type + Enter sequence to unlock the page before scraping.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import {
  CLICK_DISCOVERY_BUDGET_MS,
  CLICK_DISCOVERY_READ_SCRIPT,
  CLICK_DISCOVERY_SCRIPT,
  parseClickDiscovery,
} from "./click-discovery";

const FIRECRAWL_SCRAPE_URL = "https://api.firecrawl.dev/v2/scrape";
const MAX_CASE_STUDIES = 5;
const MAX_TEXT_CHARS = 8_000;
// Firecrawl handles its own timeouts internally; this is our outer bound.
const SCRAPE_TIMEOUT_MS = 90_000;
// Claude rejects any image with either dimension > 8000px. Full-page
// screenshots of long case studies routinely cross this. We crop the top
// portion before sending to the LLM, which keeps hero + above-the-fold
// context (where UI craft is judged) and discards infinite-scroll tails.
const MAX_SCREENSHOT_HEIGHT = 7_500;
// Claude also rejects an image whose base64 is over 10 MB (and some API
// paths cap at 5 MB). Busy, photo-heavy pages can produce PNGs past that, so
// the copy sent to the LLM is re-encoded as JPEG and scaled down until its
// raw size fits this budget (base64 adds a third, so ~4.8 MB on the wire).
const MAX_LLM_IMAGE_BYTES = 3_600_000;

export interface CrawlOptions {
  /** If set, screenshots are written here as PNG files. */
  screenshotDir?: string;
  /** Public URL prefix (e.g. /screenshots/abc). Combined with filename. */
  publicPathPrefix?: string;
  /** Optional password for gated case studies. When set, we run the
   *  click-type-Enter action sequence on each case-study scrape. */
  casePassword?: string | null;
}

export interface CrawledPage {
  url: string;
  title: string;
  text: string;
  /** Base64 image for the LLM (PNG, or JPEG when the PNG was too big). */
  screenshotBase64: string;
  /** Media type of screenshotBase64. */
  screenshotMediaType?: "image/png" | "image/jpeg";
  /** Public URL path (e.g. /screenshots/abc/homepage.png) when saved. */
  screenshotPath?: string;
}

export interface CrawledPortfolio {
  homepageUrl: string;
  homepage: CrawledPage;
  caseStudies: CrawledPage[];
  errors: string[];
}

type FirecrawlAction =
  | { type: "wait"; milliseconds: number }
  | { type: "click"; selector: string }
  | { type: "write"; text: string }
  | { type: "press"; key: string }
  | { type: "executeJavascript"; script: string };

interface FirecrawlScrapeResponse {
  success?: boolean;
  data?: {
    markdown?: string;
    links?: string[];
    screenshot?: string;
    metadata?: {
      title?: string;
      sourceURL?: string;
      url?: string;
      statusCode?: number;
    };
    actions?: {
      javascriptReturns?: unknown[];
    };
  };
  error?: string;
}

/**
 * Pattern-match a Firecrawl response to tell whether the page we got back
 * is a password gate (site-level or page-level) rather than real content.
 * Returns true when the password hasn't been applied yet and the page
 * clearly shows a "Enter password" / 401 state.
 */
// Covers "Enter password", "Enter the password you received" (guymagen.com),
// "Password required/protected", and invite-only wording.
const GATE_PAGE_PHRASES =
  /enter\s+(?:the\s+|your\s+)?password|password\s*required|password\s*protected|site\s*is\s*password|this\s*case\s*study\s*is\s*password|shared\s+by\s+invitation|password\s+you\s+received/i;

function looksLikePasswordGate(
  markdown: string | undefined,
  statusCode: number | undefined,
): boolean {
  if (statusCode === 401) return true;
  if (!markdown) return true;
  // Suspiciously tiny response from a real case-study URL: it's a gate,
  // an error, or a splash. We have a password available either way, so
  // retrying with the unlock sequence is cheap and almost always worth
  // it. (avivzommer.com's per-case gates returned ~40 chars with no
  // phrase match, which the old length < 300 && hasPhrase check missed.)
  if (markdown.length < 150) return true;
  return markdown.length < 300 && GATE_PAGE_PHRASES.test(markdown);
}

/**
 * True when a crawled page is only a password gate — gate wording and little
 * else. Looser length cap than looksLikePasswordGate because a gate page can
 * carry a site header and footer around the form.
 */
export function isPasswordGatePage(markdown: string | undefined): boolean {
  if (!markdown) return false;
  return markdown.length < 700 && GATE_PAGE_PHRASES.test(markdown);
}

/**
 * Build the password-unlock action sequence. Clicks the password input,
 * types the password, presses Enter. Pressing Enter is more portable than
 * guessing a submit-button selector across Framer / Webflow / custom gates.
 */
function passwordActions(password: string): FirecrawlAction[] {
  return [
    { type: "wait", milliseconds: 1500 },
    { type: "click", selector: "input[type='password']" },
    { type: "write", text: password },
    { type: "press", key: "Enter" },
    { type: "wait", milliseconds: 2500 },
  ];
}

async function callFirecrawl(
  url: string,
  opts: { withActions?: FirecrawlAction[]; formats?: unknown[] } = {},
): Promise<FirecrawlScrapeResponse> {
  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) {
    throw new Error("FIRECRAWL_API_KEY is not set");
  }
  const body: Record<string, unknown> = {
    url,
    // Firecrawl v2 moved screenshot options inside the formats array (as an
    // object entry) and no longer accepts a top-level `screenshotOptions`
    // key. Keeping the plain-string entries for markdown + links.
    formats: opts.formats ?? [
      "markdown",
      "links",
      { type: "screenshot", fullPage: true },
    ],
    onlyMainContent: false,
    // Live fetch; portfolios change and we never want a stale snapshot.
    maxAge: 0,
    timeout: SCRAPE_TIMEOUT_MS,
  };
  if (opts.withActions && opts.withActions.length > 0) {
    body.actions = opts.withActions;
  }

  const controller = new AbortController();
  const abortTimer = setTimeout(
    () => controller.abort(),
    SCRAPE_TIMEOUT_MS + 10_000,
  );
  try {
    const res = await fetch(FIRECRAWL_SCRAPE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json()) as FirecrawlScrapeResponse;
    if (!res.ok || !json.success) {
      throw new Error(json.error ?? `firecrawl ${res.status}`);
    }
    return json;
  } finally {
    clearTimeout(abortTimer);
  }
}

/**
 * Download the hosted screenshot URL Firecrawl returns, save to disk if
 * screenshotDir is set, and return the base64 for the LLM.
 */
async function persistScreenshot(
  screenshotUrl: string | undefined,
  label: string,
  options: CrawlOptions,
): Promise<{
  base64: string;
  mediaType: "image/png" | "image/jpeg";
  publicPath?: string;
}> {
  if (!screenshotUrl) return { base64: "", mediaType: "image/png" };

  const res = await fetch(screenshotUrl);
  if (!res.ok) {
    throw new Error(`screenshot download ${res.status}`);
  }
  const fullBuffer = Buffer.from(await res.arrayBuffer());

  // The full-page PNG goes to disk as-is — the review UI shows the whole
  // scrollable screenshot. For the LLM we send a cropped-to-top variant
  // because Claude's image inputs cap at 8000px per side.
  const meta = await sharp(fullBuffer).metadata();
  const needsCrop =
    typeof meta.height === "number" && meta.height > MAX_SCREENSHOT_HEIGHT;
  const llmBuffer = needsCrop
    ? await sharp(fullBuffer)
        .extract({
          left: 0,
          top: 0,
          width: meta.width ?? 1920,
          height: MAX_SCREENSHOT_HEIGHT,
        })
        .png()
        .toBuffer()
    : fullBuffer;
  if (needsCrop) {
    console.log(
      `[crawl:${label}] cropped screenshot ${meta.width}x${meta.height} → ${meta.width}x${MAX_SCREENSHOT_HEIGHT} for LLM`,
    );
  }

  let publicPath: string | undefined;
  if (options.screenshotDir) {
    await mkdir(options.screenshotDir, { recursive: true });
    const filename = `${label}.png`;
    await writeFile(join(options.screenshotDir, filename), fullBuffer);
    if (options.publicPathPrefix) {
      publicPath = `${options.publicPathPrefix}/${filename}`;
    }
  }

  const fitted = await fitForLlm(llmBuffer, label);
  return { base64: fitted.buffer.toString("base64"), mediaType: fitted.mediaType, publicPath };
}

/**
 * Keeps the LLM copy of a screenshot under MAX_LLM_IMAGE_BYTES. Small PNGs
 * pass through untouched; bigger ones become JPEGs, scaled down step by step
 * until they fit. The copy on disk is never changed here.
 */
export async function fitForLlm(
  png: Buffer,
  label: string,
): Promise<{ buffer: Buffer; mediaType: "image/png" | "image/jpeg" }> {
  if (png.length <= MAX_LLM_IMAGE_BYTES) return { buffer: png, mediaType: "image/png" };
  const meta = await sharp(png).metadata();
  const width = meta.width ?? 1920;
  const steps: { maxWidth: number; quality: number }[] = [
    { maxWidth: 1600, quality: 82 },
    { maxWidth: 1280, quality: 75 },
    { maxWidth: 1024, quality: 68 },
    { maxWidth: 800, quality: 60 },
  ];
  let out: Buffer = png;
  for (const step of steps) {
    out = await sharp(png)
      .resize({ width: Math.min(width, step.maxWidth), withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: step.quality, mozjpeg: true })
      .toBuffer();
    if (out.length <= MAX_LLM_IMAGE_BYTES) break;
  }
  console.log(
    `[crawl:${label}] screenshot ${Math.round(png.length / 1e5) / 10} MB too big for the LLM → JPEG ${Math.round(out.length / 1e5) / 10} MB`,
  );
  return { buffer: out, mediaType: "image/jpeg" };
}

async function scrapePage(
  url: string,
  label: string,
  options: CrawlOptions,
  withActions?: FirecrawlAction[],
): Promise<{
  page: CrawledPage;
  links: string[];
  statusCode?: number;
  rawMarkdown: string;
}> {
  console.log(
    `[crawl:${label}] firecrawl scrape ${url}${withActions ? " (with actions)" : ""}`,
  );
  const result = await callFirecrawl(url, { withActions });
  const data = result.data ?? {};
  const rawMarkdown = data.markdown ?? "";
  console.log(
    `[crawl:${label}] firecrawl done; status=${data.metadata?.statusCode}; markdownLen=${rawMarkdown.length}; links=${(data.links ?? []).length}`,
  );

  const text = rawMarkdown.slice(0, MAX_TEXT_CHARS);
  const title = data.metadata?.title ?? url;
  const finalUrl = data.metadata?.sourceURL ?? data.metadata?.url ?? url;

  const shot = await persistScreenshot(data.screenshot, label, options);
  console.log(`[crawl:${label}] screenshot persisted (${shot.base64.length} b64 chars)`);

  return {
    page: {
      url: finalUrl,
      title,
      text,
      screenshotBase64: shot.base64,
      screenshotMediaType: shot.mediaType,
      screenshotPath: shot.publicPath,
    },
    links: data.links ?? [],
    statusCode: data.metadata?.statusCode,
    rawMarkdown,
  };
}

/**
 * One extra Firecrawl call (links only, no screenshot) that clicks the
 * homepage's project cards inside the browser and returns where they lead.
 * See click-discovery.ts.
 */
async function discoverClickedLinks(
  homepageUrl: string,
  unlock: FirecrawlAction[],
) {
  console.log(`[crawl] no case-study links; clicking project cards on ${homepageUrl}`);
  const result = await callFirecrawl(homepageUrl, {
    formats: ["links"],
    withActions: [
      ...unlock,
      { type: "wait", milliseconds: 1500 },
      { type: "executeJavascript", script: CLICK_DISCOVERY_SCRIPT },
      { type: "wait", milliseconds: CLICK_DISCOVERY_BUDGET_MS + 1000 },
      { type: "executeJavascript", script: CLICK_DISCOVERY_READ_SCRIPT },
    ],
  });
  return parseClickDiscovery(result.data?.actions?.javascriptReturns);
}

export async function crawlPortfolio(
  url: string,
  options: CrawlOptions = {},
): Promise<CrawledPortfolio> {
  const errors: string[] = [];

  console.log(`[crawl] starting; url=${url}; hasPassword=${!!options.casePassword}`);

  // ---------- Homepage (1 credit; also gives us the link list) ----------
  // First try without actions. If the response looks like a site-level
  // password gate and we have a password, retry with the unlock sequence.
  let home = await scrapePage(url, "homepage", options);
  let siteWasGated = false;
  if (
    options.casePassword &&
    looksLikePasswordGate(home.rawMarkdown, home.statusCode)
  ) {
    console.log(
      `[crawl] homepage appears site-level gated — retrying with password`,
    );
    siteWasGated = true;
    home = await scrapePage(
      url,
      "homepage",
      options,
      passwordActions(options.casePassword),
    );
  }
  const homepage = home.page;
  const homepageUrl = homepage.url;

  // ---------- Case study discovery ----------
  let caseStudyUrls = pickCaseStudyUrls(home.links, homepageUrl, homepage.text);
  console.log(`[crawl] found ${caseStudyUrls.length} candidate case-study url(s) from homepage`);

  // Index-page fallback. Some portfolios list case studies on a second-level
  // index like /works, /projects, /portfolio. If the homepage only produced
  // 0-1 candidates AND the single candidate (or any homepage link) matches an
  // index-page name, scrape that index too and merge its outbound links.
  if (caseStudyUrls.length <= 1) {
    const indexUrl = findIndexPageUrl(home.links, homepageUrl);
    if (indexUrl) {
      console.log(
        `[crawl] few candidates from homepage; crawling index page ${indexUrl} for case-study links`,
      );
      try {
        const indexScrape = await scrapePage(
          indexUrl,
          "index-scan",
          options,
          // When the whole site is gated, the index page also needs the
          // password unlock before we can see its links.
          options.casePassword
            ? passwordActions(options.casePassword)
            : undefined,
        );
        const subUrls = pickCaseStudyUrls(
          indexScrape.links,
          homepageUrl,
          indexScrape.rawMarkdown,
        );
        console.log(`[crawl] index page yielded ${subUrls.length} extra candidate(s)`);
        // Dedupe while preserving order and keeping the original homepage
        // candidate first (in case it IS a real case study).
        const seen = new Set<string>();
        const merged: string[] = [];
        for (const u of [...caseStudyUrls, ...subUrls]) {
          const key = normalizeUrl(u);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(u);
        }
        caseStudyUrls = merged;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[crawl] index page scan failed: ${msg.slice(0, 140)}`);
      }
    }
  }
  // Click fallback. Some portfolios open case studies with a click handler
  // (a <button> that calls the router) and have no <a href> to follow, so
  // the link list is empty. One more scrape clicks the project cards and
  // records where each would have gone.
  if (caseStudyUrls.length === 0) {
    try {
      const clicked = await discoverClickedLinks(
        homepageUrl,
        siteWasGated && options.casePassword
          ? passwordActions(options.casePassword)
          : [],
      );
      const fakeMarkdown = clicked
        .map((c) => `[${c.text.replace(/[\[\]]/g, " ")}](${c.url})`)
        .join("\n");
      caseStudyUrls = pickCaseStudyUrls(
        clicked.map((c) => c.url),
        homepageUrl,
        fakeMarkdown,
      );
      console.log(
        `[crawl] click discovery: ${clicked.length} click target(s), ${caseStudyUrls.length} candidate(s)`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[crawl] click discovery failed: ${msg.slice(0, 140)}`);
    }
  }

  console.log(
    `[crawl] final candidate list: ${caseStudyUrls.length} url(s): ${caseStudyUrls.slice(0, MAX_CASE_STUDIES).join(", ")}`,
  );

  // Password-targeting strategy:
  //   - If site was gated at the root → every case study is behind the same
  //     gate (Firecrawl starts a fresh browser per scrape, so no cookie
  //     carries over). Apply unlock on ALL case studies.
  //   - Otherwise → only apply unlock on URLs the homepage markdown labeled
  //     "Password required" (the Framer per-case-study pattern). This avoids
  //     the "Element not found" error when the click action targets a public
  //     page with no password input.
  const gatedUrls = options.casePassword && !siteWasGated
    ? detectGatedUrls(homepage.text)
    : new Set<string>();
  if (options.casePassword) {
    console.log(
      `[crawl] gated urls (will unlock with password): ${siteWasGated ? "all (site-gated)" : gatedUrls.size}`,
    );
  }

  // ---------- Case studies ----------
  const caseStudies: CrawledPage[] = [];
  const unlockActions = options.casePassword
    ? passwordActions(options.casePassword)
    : undefined;

  for (let i = 0; i < Math.min(caseStudyUrls.length, MAX_CASE_STUDIES); i++) {
    const csUrl = caseStudyUrls[i];
    const label = `cs-${i + 1}`;
    // Pages known-gated up front (homepage flagged them, or whole site is
    // gated) go straight through with the unlock actions. Everything else
    // gets a cheap first pass; if that pass comes back looking like a gate
    // AND we have a password, we retry with the unlock sequence.
    const knownGated =
      !!unlockActions && (siteWasGated || gatedUrls.has(normalizeUrl(csUrl)));
    console.log(
      `[crawl] case-study ${i + 1}/${Math.min(caseStudyUrls.length, MAX_CASE_STUDIES)}: ${csUrl}${knownGated ? " (unlocking)" : ""}`,
    );
    try {
      let cs = await scrapePage(
        csUrl,
        label,
        options,
        knownGated ? unlockActions : undefined,
      );
      // Fallback: homepage didn't advertise this URL as gated, but the
      // response looks like a password gate (empty page, 401, or an
      // "enter password" phrase). This is how avivzommer.com's per-case
      // gates presented — the homepage listing had no "Password required"
      // label, so detectGatedUrls() came back empty and we scraped the
      // gate page itself. Retry once with the unlock sequence.
      if (
        !knownGated &&
        unlockActions &&
        looksLikePasswordGate(cs.rawMarkdown, cs.statusCode)
      ) {
        console.log(
          `[crawl:${label}] response looks like a password gate (len=${cs.rawMarkdown.length}, status=${cs.statusCode}) — retrying with password`,
        );
        cs = await scrapePage(csUrl, label, options, unlockActions);
      }
      caseStudies.push(cs.page);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Could not capture ${csUrl}: ${msg.slice(0, 140)}`);
      console.warn(`[crawl] ${label} failed: ${msg.slice(0, 140)}`);
    }
  }

  return {
    homepageUrl,
    homepage,
    caseStudies,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Link scoring — pure logic, no browser needed. Used to filter the homepage's
// outgoing links down to probable case-study URLs.
// ---------------------------------------------------------------------------

/**
 * Pure scoring function — exposed so we can test it without any network.
 * Returns higher numbers for links more likely to be case studies.
 */
export function scoreCandidate(input: {
  path: string;
  text: string;
  hasImage: boolean;
  hasHeading: boolean;
  inFooter: boolean;
  inNav: boolean;
  inMain: boolean;
}): number {
  let score = 0;

  // URL-path signals (high confidence on convention-following sites).
  if (/case[\s\-_/]?stud/i.test(input.path)) score += 6;
  if (/\/project[s]?(\/|$)/i.test(input.path)) score += 5;
  // Match /work, /works, and nested paths like /works/agora-xyz. Earlier
  // version missed the plural+subpath case (/\/work(\/|$)/ fails on /works/)
  // which caused the Lior Shagan review to only find the index page, not
  // the individual case studies inside it.
  if (/\/works?(\/|$)/i.test(input.path)) score += 4;
  if (/portfolio/i.test(input.path)) score += 3;

  // Root-level slug — catches Framer/Webflow sites where case studies live
  // at /gusto, /therabody, etc. with no descriptive prefix.
  const segments = input.path.split("/").filter(Boolean);
  if (
    segments.length === 1 &&
    segments[0].length >= 3 &&
    segments[0].length <= 40
  ) {
    score += 2;
  }

  // Link-text signals.
  const lowText = input.text.toLowerCase();
  if (/case\s*stud/i.test(lowText)) score += 4;
  if (/view\s+(project|work|case|study)/i.test(lowText)) score += 3;
  if (/(read|learn|explore|view)\s+more/i.test(lowText)) score += 2;

  // Card-pattern signals (only when we have DOM context — Firecrawl doesn't).
  if (input.hasImage && input.hasHeading) score += 4;
  else if (input.hasImage || input.hasHeading) score += 2;

  // DOM context (same).
  if (input.inFooter) score -= 4;
  if (input.inMain) score += 1;

  if (input.text.length >= 2 && input.text.length <= 80) score += 1;

  return score;
}

const NEGATIVE_PATH =
  /^\/(?:about|contact|services?|pricing|blog|sign[-_]?in|sign[-_]?up|login|logout|cart|checkout|privacy|terms|tos|legal|faq|help|home|press|news|company|jobs|careers|hire|search|book|schedule|index|resume|cv|downloads?|store|thank[-_]?you|confirmation|unsubscribe|404|500)(?:\/|$)/i;
const FILE_EXT =
  /\.(pdf|png|jpe?g|svg|webp|gif|zip|mp4|mov|webm|avi|css|js|woff2?|ttf|otf)$/i;
const MIN_SCORE = 3;

/**
 * Filter + rank Firecrawl's `links` array down to probable case-study URLs.
 * Same scoring heuristic as the old crawler, minus the DOM context (we
 * only know the URL + whatever text appears nearby in the markdown).
 */
export function pickCaseStudyUrls(
  rawLinks: string[],
  homepageUrl: string,
  markdown: string,
): string[] {
  const baseHost = new URL(homepageUrl).host;
  const homepagePath = new URL(homepageUrl).pathname.replace(/\/$/, "") || "/";

  const seen = new Set<string>();
  const scored: Array<{ url: string; score: number }> = [];

  for (const raw of rawLinks) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }

    // Only same-host, non-asset, non-anchor links. A hash route (#/work/x,
    // used by single-page apps with a hash router) is a page, not an anchor,
    // so it is judged by its route path.
    if (u.host !== baseHost) continue;
    const route = hashRoute(u);
    if (u.hash && !route) continue;
    const pagePath = route ?? u.pathname;
    if (FILE_EXT.test(pagePath)) continue;
    if (NEGATIVE_PATH.test(pagePath)) continue;
    const normalizedPath = u.pathname.replace(/\/$/, "") || "/";
    const normalizedRoute = route ? route.replace(/\/$/, "") || "/" : null;
    if (
      normalizedPath === homepagePath &&
      (normalizedRoute === null || normalizedRoute === "/")
    ) {
      continue;
    }

    // Dedupe by normalized URL (host + path + hash route, no query).
    const key = `${u.host}${normalizedPath}${normalizedRoute ? `#${normalizedRoute}` : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // Find the link's text from the markdown — look for [text](url) pairs.
    // Not perfect, but gives us something to score.
    const linkText = extractLinkText(markdown, raw);

    const score = scoreCandidate({
      path: pagePath,
      text: linkText,
      // Firecrawl's response gives us URLs but not nearby DOM — set these
      // false and rely on path + text signals, which are the strongest ones.
      hasImage: false,
      hasHeading: false,
      inFooter: false,
      inNav: false,
      inMain: true, // default-neutral assumption
    });

    if (score >= MIN_SCORE) {
      scored.push({ url: raw, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.url);
}

/**
 * Find the text label of a markdown link given its URL. Returns empty string
 * if the link isn't in the markdown or has no visible text.
 */
function extractLinkText(markdown: string, url: string): string {
  // Escape regex special chars in the URL.
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\[([^\\]]+)\\]\\(${escaped}\\)`);
  const match = markdown.match(re);
  return match?.[1]?.replace(/\s+/g, " ").trim().slice(0, 140) ?? "";
}

const GATE_PHRASES = /password\s*required|protected\s*content|enter\s*password|this\s*case\s*study\s*is\s*password/i;

/**
 * Return the set of URLs on the homepage that look password-gated.
 * We parse `[text block](url)` entries and check whether the text block
 * contains telltale phrases ("Password required", etc.). Returned URLs are
 * normalized (trailing slash removed, hash stripped) so the per-case-study
 * check matches reliably.
 */
export function detectGatedUrls(homepageMarkdown: string): Set<string> {
  const gated = new Set<string>();
  // Match [label text](url) across the whole markdown. The label can span
  // newlines in Firecrawl's output (bracketed card-style blocks), so use
  // non-greedy with [\s\S].
  const linkRe = /\[([\s\S]*?)\]\((https?:\/\/[^\s)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(homepageMarkdown)) !== null) {
    const label = m[1];
    const url = m[2];
    if (GATE_PHRASES.test(label)) {
      gated.add(normalizeUrl(url));
    }
  }
  return gated;
}

const INDEX_PATHS =
  /^\/(?:works?|projects?|portfolio|showcase|designs?|case[\s_\-]?stud(?:y|ies)?)\/?$/i;

/**
 * Return the most likely "work index" page on the same host — the thing a
 * designer would call /works, /projects, /portfolio, etc. Returns undefined
 * when no index-looking page appears in the link set.
 */
export function findIndexPageUrl(
  rawLinks: string[],
  homepageUrl: string,
): string | undefined {
  const baseHost = new URL(homepageUrl).host;
  const homepagePath = new URL(homepageUrl).pathname.replace(/\/$/, "") || "/";
  for (const raw of rawLinks) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.host !== baseHost) continue;
    const route = hashRoute(u);
    if (u.hash && !route) continue;
    const normalizedPath = u.pathname.replace(/\/$/, "") || "/";
    if (!route && normalizedPath === homepagePath) continue;
    if (INDEX_PATHS.test(route ?? u.pathname)) {
      return raw;
    }
  }
  return undefined;
}

/**
 * The route of a hash-router URL ("#/work/x" or "#!/work/x" → "/work/x"),
 * without its query. Null for a plain in-page anchor (#about) or no hash.
 */
export function hashRoute(u: URL): string | null {
  const m = u.hash.match(/^#!?(\/[^?]*)/);
  return m ? m[1] : null;
}

/**
 * Canonicalize a URL for Set comparisons: no trailing slash, no plain anchor.
 * A hash route is kept, since it names a different page.
 */
function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/$/, "") || "/";
    const route = hashRoute(u);
    const routePart = route ? `#${route.replace(/\/$/, "") || "/"}` : "";
    return `${u.origin}${path}${routePart === "#/" ? "" : routePart}`;
  } catch {
    return raw;
  }
}
