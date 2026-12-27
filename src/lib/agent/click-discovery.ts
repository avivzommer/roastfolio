/**
 * Finds case studies that a portfolio opens by click instead of by link.
 *
 * Some portfolios (Vite/React single-page apps, often hash-routed like
 * chelisportfolio.com) render each project card as a <button> whose onClick
 * calls the router. Firecrawl's `links` list only holds real <a href>s, so the
 * homepage looks like it has no case studies at all.
 *
 * This script runs inside Firecrawl's browser (an `executeJavascript`
 * action). It stops the page from actually navigating (history.pushState /
 * replaceState / window.open are swapped for recorders), clicks each
 * card-like element on the page, and records where each click would have
 * gone. Results go to window.__rfCaseLinks and sessionStorage so a second,
 * synchronous action can read them back even if Firecrawl does not await the
 * async function, or if a click caused a real same-origin page load.
 */

export interface ClickedLink {
  url: string;
  text: string;
}

/** Total time the click loop may take inside the page. */
export const CLICK_DISCOVERY_BUDGET_MS = 6_000;
/** Most elements the script will click. */
const MAX_CLICKS = 14;

const STORAGE_KEY = "__rfCaseLinks";

export const CLICK_DISCOVERY_SCRIPT = `(async () => {
  const KEY = ${JSON.stringify(STORAGE_KEY)};
  const deadline = Date.now() + ${CLICK_DISCOVERY_BUDGET_MS};
  const found = [];
  const save = () => {
    window[KEY] = found;
    try { sessionStorage.setItem(KEY, JSON.stringify(found)); } catch (e) {}
  };
  let currentText = "";
  const add = (u) => {
    if (u == null) return;
    try {
      const abs = new URL(String(u), location.href).href;
      if (!found.some((f) => f.url === abs)) found.push({ url: abs, text: currentText });
      save();
    } catch (e) {}
  };
  save();
  const startHref = location.href;
  history.pushState = function (s, t, u) { add(u); };
  history.replaceState = function (s, t, u) { add(u); };
  window.open = function (u) { add(u); return null; };
  // Real links are already in Firecrawl's list; record them and stop the
  // browser leaving the page.
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (a) { add(a.href); e.preventDefault(); }
  }, true);
  document.addEventListener("submit", (e) => e.preventDefault(), true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const SKIP_TEXT = /^(menu|close|open menu|toggle|theme|dark|light|copy|copied|send|submit|play|pause|mute|unmute|next|prev|previous|back|search|subscribe|accept|decline|reject|cookie|got it|ok|cancel|login|log in|sign in|sign up|en|he|es|fr|de)$/i;
  const GOOD_TEXT = /case\\s*stud|view|project|read more|explore|learn more|see more|details/i;
  const visible = (el) => {
    const r = el.getClientRects();
    return r.length > 0 && !el.closest("[hidden],[aria-hidden='true']");
  };
  const cursorOf = (el) => {
    try { return getComputedStyle(el).cursor; } catch (e) { return ""; }
  };
  const signature = (el) => el.tagName + "|" + (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 120);

  const collect = (done) => {
    const out = [];
    const seen = new Set();
    const consider = (el) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.closest("a[href]")) return;
      if (el.closest("header,nav,footer,form,dialog,[role='dialog'],[role='navigation']")) return;
      if (el.matches("input,select,textarea,option,label,summary")) return;
      if (!visible(el)) return;
      const text = (el.textContent || "").replace(/\\s+/g, " ").trim();
      if (SKIP_TEXT.test(text)) return;
      const sig = signature(el);
      if (done.has(sig)) return;
      const hasMedia = !!el.querySelector("img,picture,video,svg image,canvas");
      const hasHeading = !!el.querySelector("h1,h2,h3,h4,h5,h6,[role='heading']");
      const goodText = GOOD_TEXT.test(text);
      // A bare icon or a one-word control is almost never a project card.
      if (!hasMedia && !hasHeading && !goodText) return;
      let rank = 0;
      if (hasHeading) rank += 2;
      if (hasMedia) rank += 1;
      if (goodText) rank += 2;
      out.push({ el, rank, text: text.slice(0, 140), sig });
    };
    document.querySelectorAll("button,[role='button'],[role='link'],[onclick],[data-href],[data-url]").forEach(consider);
    // Elements styled as clickable (cursor: pointer) whose parent is not.
    const all = document.body ? document.body.querySelectorAll("div,li,article,section,figure,span") : [];
    for (let i = 0; i < all.length && i < 4000; i++) {
      const el = all[i];
      if (cursorOf(el) !== "pointer") continue;
      if (el.parentElement && cursorOf(el.parentElement) === "pointer") continue;
      consider(el);
    }
    out.sort((a, b) => b.rank - a.rank);
    return out;
  };

  const done = new Set();
  for (let i = 0; i < ${MAX_CLICKS} && Date.now() < deadline; i++) {
    const next = collect(done)[0];
    if (!next) break;
    done.add(next.sig);
    currentText = next.text;
    const hrefBefore = location.href;
    for (const attr of ["data-href", "data-url"]) {
      const v = next.el.getAttribute(attr);
      if (v) add(v);
    }
    try { next.el.click(); } catch (e) {}
    await sleep(250);
    if (location.href !== hrefBefore) {
      // A hash change (location.hash = ...) can't be intercepted; record it
      // and send the router back to the homepage.
      add(location.href);
      try { history.go(-1); } catch (e) {}
      await sleep(350);
    }
    if (!next.el.isConnected) {
      // The app swapped the page out (a router that keeps its own state).
      // Make it re-read the unchanged address, which is the homepage.
      try { window.dispatchEvent(new PopStateEvent("popstate", { state: null })); } catch (e) {}
      try { window.dispatchEvent(new HashChangeEvent("hashchange")); } catch (e) {}
      await sleep(400);
    }
    // Close anything a click opened (a modal, a menu).
    try { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); } catch (e) {}
  }
  currentText = "";
  if (location.href !== startHref) add(location.href);
  save();
  return found;
})()`;

/** Reads what the discovery script recorded. Runs after a wait action. */
export const CLICK_DISCOVERY_READ_SCRIPT = `(() => {
  let stored = [];
  try { stored = JSON.parse(sessionStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "[]"); } catch (e) {}
  const live = Array.isArray(window[${JSON.stringify(STORAGE_KEY)}]) ? window[${JSON.stringify(STORAGE_KEY)}] : [];
  return JSON.stringify({ found: live.length >= stored.length ? live : stored, href: location.href });
})()`;

/**
 * Turns Firecrawl's javascriptReturns into a list of clicked links. Accepts
 * either the read-back script's JSON string or the discovery script's array.
 */
export function parseClickDiscovery(returns: unknown[] | undefined): ClickedLink[] {
  const out: ClickedLink[] = [];
  const push = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const r = raw as { url?: unknown; text?: unknown };
    if (typeof r.url !== "string") return;
    if (out.some((o) => o.url === r.url)) return;
    out.push({ url: r.url, text: typeof r.text === "string" ? r.text : "" });
  };
  for (const ret of returns ?? []) {
    let value: unknown = ret;
    if (value && typeof value === "object" && "value" in value) {
      value = (value as { value: unknown }).value;
    }
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (Array.isArray(value)) {
      value.forEach(push);
    } else if (value && typeof value === "object") {
      const v = value as { found?: unknown; href?: unknown };
      if (Array.isArray(v.found)) v.found.forEach(push);
      if (typeof v.href === "string") push({ url: v.href, text: "" });
    }
  }
  return out;
}
