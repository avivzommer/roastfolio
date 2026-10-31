import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowRight, KeyRound } from "lucide-react";
import { prisma } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { AdminHeader } from "@/components/admin/header";
import { UrlCell } from "@/components/admin/url-cell";
import { VERDICT_LABEL, type Verdict } from "@/lib/types";
import { closeRound } from "@/lib/calibration/actions";
import {
  agreementRate,
  gradeStats,
  parseAnswers,
  sectionsFor,
} from "@/lib/calibration/aggregate";
import { completion } from "@/lib/calibration/questions";
import { GRADABLE_REVIEW } from "@/lib/calibration/queue";

type Scope = "week" | "ungraded" | "all";

const SCOPES: Array<{ key: Scope; label: string }> = [
  { key: "week", label: "Last 7 days" },
  { key: "ungraded", label: "All ungraded" },
  { key: "all", label: "Everything" },
];

const card = {
  background: "var(--s-lowest)",
  borderRadius: "var(--r-xl)",
  boxShadow: "var(--e1)",
} as const;

function formatDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 24 * 60 * 60 * 1000);
}

const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);

const reviewSelect = {
  id: true,
  createdAt: true,
  portfolioUrl: true,
  heatLevel: true,
  status: true,
  report: true,
  crawlSnapshot: true,
  promptVersion: true,
  casePasswordEnc: true,
} as const;

export default async function AdminCalibratePage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string }>;
}) {
  if (!(await isAdmin())) {
    redirect("/admin/login");
  }

  const { scope: rawScope } = await searchParams;
  const scope: Scope =
    rawScope === "ungraded" || rawScope === "all" ? rawScope : "week";
  const weekAgo = daysAgo(7);

  const [rows, openRound, rounds, submittedGrades, ungradedThisWeek] =
    await Promise.all([
      prisma.review.findMany({
        where: {
          ...GRADABLE_REVIEW,
          ...(scope === "week" ? { createdAt: { gte: weekAgo } } : {}),
          ...(scope === "ungraded"
            ? { OR: [{ grade: null }, { grade: { status: "draft" } }] }
            : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: { ...reviewSelect, grade: true },
      }),
      prisma.calibrationRound.findFirst({
        where: { status: "open" },
        include: { _count: { select: { grades: true } } },
      }),
      prisma.calibrationRound.findMany({
        where: { status: { not: "open" } },
        orderBy: { openedAt: "desc" },
        take: 20,
        include: {
          grades: {
            where: { status: "submitted" },
            include: { review: { select: reviewSelect } },
          },
        },
      }),
      prisma.adminGrade.findMany({
        where: { status: "submitted" },
        include: { review: { select: reviewSelect } },
      }),
      prisma.review.count({
        where: {
          ...GRADABLE_REVIEW,
          createdAt: { gte: weekAgo },
          OR: [{ grade: null }, { grade: { status: "draft" } }],
        },
      }),
    ]);

  // Agreement per prompt version, across every submitted grade. This is how
  // you see whether last round's prompt change actually helped.
  const byVersion = new Map<string, { agree: number; disagree: number; n: number }>();
  for (const g of submittedGrades) {
    const v = g.review.promptVersion ?? "unversioned";
    const s = gradeStats(sectionsFor(g.review), parseAnswers(g.answers));
    const acc = byVersion.get(v) ?? { agree: 0, disagree: 0, n: 0 };
    acc.agree += s.agree;
    acc.disagree += s.disagree;
    acc.n++;
    byVersion.set(v, acc);
  }

  const gradedInRound = openRound?._count.grades ?? 0;

  return (
    <>
      <AdminHeader
        section="calibrate"
        title="Admin · Calibrate"
        subtitle="Grade the agent, then improve it in batches"
      />

      <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 sm:py-12">
        {/* Round banner */}
        <section className="mb-8 p-6" style={card}>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div
                className="text-[11px] font-bold tracking-wider uppercase"
                style={{ color: "var(--on-surface-variant)" }}
              >
                Current round
              </div>
              <div
                className="mt-1 text-[18px] font-bold tracking-tight"
                style={{ color: "var(--on-surface)" }}
              >
                {openRound
                  ? `Open since ${formatDate(openRound.openedAt)} · ${gradedInRound} graded`
                  : "No round open yet"}
              </div>
              <p
                className="mt-1 text-[13px]"
                style={{ color: "var(--on-surface-variant)" }}
              >
                {openRound
                  ? ungradedThisWeek > 0
                    ? `${ungradedThisWeek} review${ungradedThisWeek === 1 ? "" : "s"} from the last 7 days still ungraded. Anything you don't grade rolls into the next round.`
                    : "Every review from the last 7 days is graded."
                  : "A round opens when you submit your first grade."}
              </p>
            </div>
            <form action={closeRound}>
              <button
                type="submit"
                className="m3-btn m3-btn--primary"
                disabled={gradedInRound === 0}
                style={gradedInRound === 0 ? { opacity: 0.45, cursor: "not-allowed" } : undefined}
              >
                Close round & build brief
              </button>
            </form>
          </div>
          <ol
            className="mt-5 grid gap-2 text-[13px] sm:grid-cols-3"
            style={{ color: "var(--on-surface-variant)" }}
          >
            <li>
              <b style={{ color: "var(--on-surface)" }}>1. Grade.</b> Open each
              review, check the live site, answer the quiz.
            </li>
            <li>
              <b style={{ color: "var(--on-surface)" }}>2. Close the round.</b>{" "}
              Builds a calibration brief from every grade.
            </li>
            <li>
              <b style={{ color: "var(--on-surface)" }}>3. Improve.</b> Download
              the brief and run <code>/calibrate-agent</code> in Claude Code.
            </li>
          </ol>
        </section>

        {/* Scope toggle */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {SCOPES.map((s) => (
            <Link
              key={s.key}
              href={s.key === "week" ? "/admin/calibrate" : `/admin/calibrate?scope=${s.key}`}
              className="m3-btn"
              style={
                s.key === scope
                  ? { background: "var(--m3-primary)", color: "var(--m3-on-primary)" }
                  : undefined
              }
            >
              {s.label}
            </Link>
          ))}
        </div>

        {/* Queue */}
        <div className="overflow-x-auto" style={card}>
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b" style={{ borderColor: "var(--outline-variant)" }}>
                <Th>Date</Th>
                <Th>Portfolio</Th>
                <Th>Heat</Th>
                <Th>Verdict</Th>
                <Th>Prompt</Th>
                <Th>Grade</Th>
                <Th align="right"> </Th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="py-10 text-center text-sm"
                    style={{ color: "var(--on-surface-variant)" }}
                  >
                    {scope === "week" ? (
                      <>
                        No reviews in the last 7 days.{" "}
                        <Link
                          href="/admin/calibrate?scope=ungraded"
                          className="underline underline-offset-4"
                        >
                          See all ungraded
                        </Link>
                        .
                      </>
                    ) : (
                      "Nothing here."
                    )}
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  let verdict: Verdict | null = null;
                  try {
                    verdict = row.report
                      ? (JSON.parse(row.report) as { verdict: Verdict }).verdict
                      : null;
                  } catch {
                    verdict = null;
                  }
                  const answers = parseAnswers(row.grade?.answers);
                  const done =
                    row.grade?.status === "draft"
                      ? completion(sectionsFor(row), answers)
                      : 0;
                  return (
                    <tr
                      key={row.id}
                      className="border-b transition-colors hover:bg-[var(--s-low)]"
                      style={{ borderColor: "var(--outline-variant)" }}
                    >
                      <Td>
                        <span
                          className="tabular-nums whitespace-nowrap"
                          style={{ color: "var(--on-surface-variant)" }}
                        >
                          {formatDate(row.createdAt)}
                        </span>
                      </Td>
                      <Td>
                        <div className="flex items-center gap-1.5">
                          <UrlCell
                            url={row.portfolioUrl}
                            href={`/r/${row.id}?calibrate=1`}
                          />
                          {row.casePasswordEnc && (
                            <KeyRound
                              className="size-3.5 shrink-0"
                              style={{ color: "var(--rt-developing-dot)" }}
                              aria-label="Has a case-study password"
                            />
                          )}
                        </div>
                      </Td>
                      <Td>
                        <span className="text-xs capitalize" style={{ color: "var(--on-surface-variant)" }}>
                          {row.heatLevel}
                        </span>
                      </Td>
                      <Td>
                        <span className="text-[13px] font-semibold" style={{ color: "var(--on-surface)" }}>
                          {verdict ? VERDICT_LABEL[verdict] : row.status}
                        </span>
                      </Td>
                      <Td>
                        <span className="font-mono text-[11px] whitespace-nowrap" style={{ color: "var(--on-surface-variant)" }}>
                          {row.promptVersion ?? "—"}
                        </span>
                      </Td>
                      <Td>
                        <GradeChip status={row.grade?.status ?? null} done={done} />
                      </Td>
                      <Td align="right">
                        <Link
                          href={`/r/${row.id}?calibrate=1`}
                          className="inline-flex items-center gap-1 text-[13px] font-semibold"
                          style={{ color: "var(--on-surface)" }}
                        >
                          {row.grade?.status === "submitted" ? "Review" : "Grade"}
                          <ArrowRight className="size-3.5" />
                        </Link>
                      </Td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Past rounds + agreement by prompt version */}
        <section className="mt-10 grid gap-5 lg:grid-cols-[2fr_1fr]">
          <div className="overflow-x-auto" style={card}>
            <h2
              className="px-5 pt-5 text-[14px] font-bold tracking-wide"
              style={{ color: "var(--on-surface)" }}
            >
              Past rounds
            </h2>
            {rounds.length === 0 ? (
              <p className="px-5 py-5 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                No closed rounds yet.
              </p>
            ) : (
              <table className="mt-2 w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="border-b" style={{ borderColor: "var(--outline-variant)" }}>
                    <Th>Closed</Th>
                    <Th>Graded</Th>
                    <Th>Agreement</Th>
                    <Th>Status</Th>
                    <Th align="right"> </Th>
                  </tr>
                </thead>
                <tbody>
                  {rounds.map((r) => {
                    const total = r.grades.reduce(
                      (acc, g) => {
                        const s = gradeStats(sectionsFor(g.review), parseAnswers(g.answers));
                        return { agree: acc.agree + s.agree, disagree: acc.disagree + s.disagree };
                      },
                      { agree: 0, disagree: 0 },
                    );
                    return (
                      <tr key={r.id} className="border-b last:border-b-0" style={{ borderColor: "var(--outline-variant)" }}>
                        <Td>
                          <span className="tabular-nums whitespace-nowrap" style={{ color: "var(--on-surface-variant)" }}>
                            {r.closedAt ? formatDate(r.closedAt) : "—"}
                          </span>
                        </Td>
                        <Td>{r.grades.length}</Td>
                        <Td>{pct(agreementRate(total))}</Td>
                        <Td>
                          <span className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                            {r.status === "applied"
                              ? `Applied · ${r.appliedVersion}`
                              : "Brief ready"}
                          </span>
                        </Td>
                        <Td align="right">
                          <Link
                            href={`/admin/calibrate/round/${r.id}`}
                            className="inline-flex items-center gap-1 text-[13px] font-semibold"
                            style={{ color: "var(--on-surface)" }}
                          >
                            Brief <ArrowRight className="size-3.5" />
                          </Link>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="p-5" style={card}>
            <h2 className="text-[14px] font-bold tracking-wide" style={{ color: "var(--on-surface)" }}>
              Agreement by prompt version
            </h2>
            <p className="mt-1 text-[12px]" style={{ color: "var(--on-surface-variant)" }}>
              Share of graded claims you agreed with. Should rise after each fix.
            </p>
            {byVersion.size === 0 ? (
              <p className="mt-4 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                No submitted grades yet.
              </p>
            ) : (
              <ul className="mt-4 flex flex-col gap-2">
                {[...byVersion.entries()]
                  .sort((a, b) => b[0].localeCompare(a[0]))
                  .map(([v, s]) => (
                    <li
                      key={v}
                      className="flex items-center justify-between rounded-[var(--r-md)] px-3 py-2"
                      style={{ background: "var(--s-low)" }}
                    >
                      <span className="font-mono text-xs" style={{ color: "var(--on-surface)" }}>
                        {v}
                      </span>
                      <span className="text-xs font-semibold tabular-nums" style={{ color: "var(--on-surface-variant)" }}>
                        {pct(agreementRate(s))} · {s.n} review{s.n === 1 ? "" : "s"}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </section>
      </main>
    </>
  );
}

function GradeChip({ status, done }: { status: string | null; done: number }) {
  const tone =
    status === "submitted"
      ? { bg: "var(--rt-strong-bg)", c: "var(--rt-strong)", label: "Submitted" }
      : status === "draft"
        ? { bg: "var(--rt-developing-bg)", c: "var(--rt-developing)", label: `Draft ${Math.round(done * 100)}%` }
        : { bg: "var(--s-container)", c: "var(--on-surface-variant)", label: "Not started" };
  return (
    <span
      className="rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wider whitespace-nowrap uppercase"
      style={{ background: tone.bg, color: tone.c }}
    >
      {tone.label}
    </span>
  );
}

function Th({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className="px-5 py-4 text-[11px] font-bold tracking-wider uppercase"
      style={{ color: "var(--on-surface-variant)", textAlign: align }}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <td className="px-5 py-4 align-middle" style={{ textAlign: align }}>
      {children}
    </td>
  );
}
