"use client";

import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";

/** Download + copy for the calibration brief. The /calibrate-agent skill
 *  looks for the newest ~/Downloads/roastfolio-brief-*.md by default. */
export function BriefActions({
  markdown,
  filename,
}: {
  markdown: string;
  filename: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        className="m3-btn m3-btn--primary"
        onClick={() => {
          const url = URL.createObjectURL(
            new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
          );
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
        }}
      >
        <Download className="size-4" />
        Download .md
      </button>
      <button
        type="button"
        className="m3-btn"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(markdown);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            // Clipboard blocked; the brief is visible below to select by hand.
          }
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
