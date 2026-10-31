/**
 * Calibration brief — the markdown handed to the /calibrate-agent skill
 * when a round closes. Self-contained: stats, the evidence behind every
 * disagreement, and a clear split between systematic patterns (fix) and
 * one-offs (watch).
 */
import {
  SYSTEMATIC_MIN_COUNT,
  SYSTEMATIC_MIN_RATE,
  agreementRate,
  disagreeRate,
  gradeStats,
  isSystematic,
  rollup,
  sectionNotes,
  sectionsFor,
  tagCounts,
  type GradedReview,
  type GroupRollup,
} from "./aggregate";
import { PROBLEM_TAGS, type Answer } from "./questions";

const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);
const avg = (xs: number[]) =>
  xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : "—";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const day = (d: Date) => d.toISOString().slice(0, 10);

function directionText(r: GroupRollup): string {
  return Object.entries(r.directions)
    .sort((a, b) => b[1] - a[1])
    .map(([label, n]) => `${label} ×${n}`)
    .join(", ");
}

function detailText(r: GroupRollup): string {
  const entries = Object.entries(r.details).sort((a, b) => b[1] - a[1]);
  return entries.length
    ? ` Which: ${entries.map(([label, n]) => `${label} ×${n}`).join(", ")}.`
    : "";
}

function scoreText(r: GroupRollup): string {
  if (!r.agentScores.length) return "";
  return ` (agent avg ${avg(r.agentScores)}, you ${avg(r.suggestedScores)})`;
}

export function buildBrief(args: {
  roundId: string;
  openedAt: Date;
  closedAt: Date;
  graded: GradedReview[];
}): string {
  const { roundId, openedAt, closedAt, graded } = args;
  const groups = rollup(graded);
  const systematic = groups.filter(isSystematic);
  const oneOffs = groups.filter((g) => g.disagree > 0 && !isSystematic(g));
  const tags = tagCounts(graded);

  // Agreement per prompt version.
  const byVersion = new Map<string, { agree: number; disagree: number; n: number }>();
  for (const g of graded) {
    const v = g.review.promptVersion ?? "unversioned";
    const s = gradeStats(sectionsFor(g.review), g.answers);
    const acc = byVersion.get(v) ?? { agree: 0, disagree: 0, n: 0 };
    acc.agree += s.agree;
    acc.disagree += s.disagree;
    acc.n++;
    byVersion.set(v, acc);
  }

  const trust = { yes: 0, mostly: 0, no: 0 } as Record<string, number>;
  for (const g of graded) if (g.trust) trust[g.trust] = (trust[g.trust] ?? 0) + 1;

  const L: string[] = [];
  L.push(`# Roastfolio calibration brief — round ${roundId}`);
  L.push("");
  L.push(`- Round: ${day(openedAt)} → ${day(closedAt)}`);
  L.push(`- Reviews graded: ${graded.length}`);
  L.push(
    `- Would trust as-is: yes ${trust.yes} · mostly ${trust.mostly} · no ${trust.no}`,
  );
  L.push(
    `- Prompt versions: ${[...byVersion.entries()]
      .map(
        ([v, s]) =>
          `\`${v}\` (${s.n} review${s.n === 1 ? "" : "s"}, ${pct(agreementRate(s))} agreement)`,
      )
      .join(", ")}`,
  );
  L.push(
    `- Systematic = at least ${SYSTEMATIC_MIN_COUNT} disagreements and ≥${Math.round(
      SYSTEMATIC_MIN_RATE * 100,
    )}% disagreement on a criterion.`,
  );

  L.push("", "## 1. Systematic patterns (fix these)", "");
  if (!systematic.length) {
    L.push("_None this round. Nothing crossed the threshold._");
  }
  for (const g of systematic) {
    L.push(
      `### \`${g.group}\` — ${g.label}`,
      "",
      `Disagreed ${g.disagree}/${g.agree + g.disagree} (${pct(disagreeRate(g))}): ${directionText(g)}${scoreText(g)}.${detailText(g)}`,
      "",
    );
    for (const d of g.items) {
      L.push(
        `- **${d.portfolioUrl}** (${d.heatLevel}, review \`${d.reviewId}\`): agent said **${d.question.agentValue}** → you: **${d.answerLabel}**${d.suggested ? ` (should be ${d.suggested})` : ""}${d.details?.length ? ` — which: ${d.details.join(", ")}` : ""}`,
      );
      if (d.note) L.push(`  - Your note: ${oneLine(d.note)}`);
    }
    L.push("");
  }

  L.push("", "## 2. Agreement by criterion", "");
  L.push("| Criterion | Agree | Disagree | Disagree % | Direction |");
  L.push("|---|---:|---:|---:|---|");
  for (const g of groups) {
    L.push(
      `| \`${g.group}\` ${g.label} | ${g.agree} | ${g.disagree} | ${pct(disagreeRate(g))} | ${directionText(g)}${scoreText(g)}${detailText(g)} |`,
    );
  }

  L.push("", "## 3. Problem tags", "");
  const tagEntries = Object.entries(tags).sort((a, b) => b[1] - a[1]);
  if (!tagEntries.length) L.push("_No tags used._");
  for (const [t, n] of tagEntries) {
    const label = PROBLEM_TAGS.find((p) => p.value === t)?.label ?? t;
    L.push(`- ${label}: ${n}`);
  }

  L.push("", "## 4. Crawler / access issues (crawler fixes, not prompt fixes)", "");
  let accessCount = 0;
  for (const g of graded) {
    const saw = g.answers["access.sawSite"] as Answer | undefined;
    const failed = g.answers["access.failureCorrect"] as Answer | undefined;
    const problems: string[] = [];
    if (saw?.answer && saw.answer !== "agree") {
      problems.push(saw.answer.replace(/_/g, " "));
    }
    if (failed?.answer === "wrong") problems.push("failed but the site works");
    if (!problems.length) continue;
    accessCount++;
    const note = [saw?.note, failed?.note].filter(Boolean).join(" / ");
    L.push(
      `- **${g.review.portfolioUrl}** (\`${g.review.id}\`): ${problems.join("; ")}${note ? ` — ${oneLine(note)}` : ""}`,
    );
  }
  if (!accessCount) L.push("_None._");

  L.push("", "## 5. Review notes", "");
  let noteCount = 0;
  for (const g of graded) {
    for (const s of sectionNotes(g)) {
      noteCount++;
      L.push(
        `- **${g.review.portfolioUrl}** → ${s.section.title}${s.tags.length ? ` [${s.tags.join(", ")}]` : ""}${s.note ? `: ${oneLine(s.note)}` : ""}`,
      );
    }
  }
  if (!noteCount) L.push("_None._");

  L.push("", "## 6. One-offs (watch, don't fix yet)", "");
  if (!oneOffs.length) L.push("_None._");
  for (const g of oneOffs) {
    L.push(`- \`${g.group}\` ${g.label}: ${g.disagree}× (${directionText(g)})`);
    for (const d of g.items) {
      if (d.note) L.push(`  - ${d.portfolioUrl}: ${oneLine(d.note)}`);
    }
  }

  L.push("");
  return L.join("\n");
}
