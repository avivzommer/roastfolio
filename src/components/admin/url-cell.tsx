"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink } from "lucide-react";

/**
 * Admin table cell for portfolio URLs.
 *
 * Long URLs used to stretch the table: the old inline <a> ignored
 * `max-w-xs truncate`, so a 300-char Notion/Framer link pushed every other
 * column off-screen. This cell is a fixed-max-width flex row — host stays
 * visible, the path truncates with an ellipsis, and the full URL lives in
 * the tooltip + copy button.
 *
 * `href` is where clicking the text goes (e.g. the review page). When it
 * differs from `url`, an extra icon opens the live site in a new tab.
 */
export function UrlCell({
  url,
  href,
  maxWidth = "18rem",
}: {
  url: string;
  href?: string;
  maxWidth?: string;
}) {
  const [copied, setCopied] = useState(false);
  const target = href ?? url;
  const isExternal = /^https?:\/\//.test(target);
  const { host, rest } = splitUrl(url);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard can be blocked (insecure origin); the tooltip still has it.
    }
  }

  const label = (
    <>
      <span className="max-w-[70%] shrink-0 truncate font-medium">{host}</span>
      <span
        className="min-w-0 truncate"
        style={{ color: "var(--on-surface-variant)" }}
      >
        {rest}
      </span>
    </>
  );
  const labelClass =
    "flex min-w-0 flex-1 underline-offset-4 hover:underline";

  return (
    <div
      className="group/url flex items-center gap-1.5"
      style={{ maxWidth, color: "var(--on-surface)" }}
      title={url}
    >
      {isExternal ? (
        <a href={target} target="_blank" rel="noreferrer" className={labelClass}>
          {label}
        </a>
      ) : (
        <Link href={target} className={labelClass}>
          {label}
        </Link>
      )}
      {href && href !== url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label="Open site in new tab"
          className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
        >
          <ExternalLink className="size-3.5" />
        </a>
      )}
      <button
        type="button"
        onClick={copy}
        aria-label="Copy URL"
        className="shrink-0 rounded p-0.5 opacity-0 transition-opacity group-hover/url:opacity-60 hover:!opacity-100 focus-visible:opacity-100"
      >
        {copied ? (
          <Check className="size-3.5" style={{ color: "var(--rt-strong)" }} />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>
    </div>
  );
}

function splitUrl(url: string): { host: string; rest: string } {
  const bare = url.replace(/^https?:\/\//, "").replace(/^www\./, "");
  const slash = bare.indexOf("/");
  if (slash === -1) return { host: bare, rest: "" };
  const rest = bare.slice(slash);
  return { host: bare.slice(0, slash), rest: rest === "/" ? "" : rest };
}
