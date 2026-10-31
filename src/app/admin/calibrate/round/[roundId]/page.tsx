import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { AdminHeader } from "@/components/admin/header";
import { markRoundApplied } from "@/lib/calibration/actions";
import { PROMPT_VERSION } from "@/lib/agent/prompt";
import { BriefActions } from "./brief-actions";

const card = {
  background: "var(--s-lowest)",
  borderRadius: "var(--r-xl)",
  boxShadow: "var(--e1)",
} as const;

export default async function CalibrationRoundPage({
  params,
}: {
  params: Promise<{ roundId: string }>;
}) {
  if (!(await isAdmin())) {
    redirect("/admin/login");
  }
  const { roundId } = await params;
  const round = await prisma.calibrationRound.findUnique({
    where: { id: roundId },
    include: { _count: { select: { grades: true } } },
  });
  if (!round) notFound();

  const closedDay = (round.closedAt ?? round.openedAt).toISOString().slice(0, 10);
  const filename = `roastfolio-brief-${closedDay}-${round.id}.md`;

  return (
    <>
      <AdminHeader
        section="calibrate"
        title="Admin · Calibration brief"
        subtitle={`Round ${round.id} · ${round._count.grades} graded`}
      />
      <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
        <Link
          href="/admin/calibrate"
          className="mb-6 inline-flex items-center gap-1.5 text-[13px] font-semibold"
          style={{ color: "var(--on-surface-variant)" }}
        >
          <ArrowLeft className="size-3.5" />
          Back to queue
        </Link>

        {!round.briefMarkdown ? (
          <section className="p-6" style={card}>
            <p className="text-sm" style={{ color: "var(--on-surface-variant)" }}>
              This round is still open. Close it from the queue to build the brief.
            </p>
          </section>
        ) : (
          <>
            <section className="mb-6 flex flex-col gap-5 p-6" style={card}>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-[11px] font-bold tracking-wider uppercase" style={{ color: "var(--on-surface-variant)" }}>
                    Next step
                  </div>
                  <p className="mt-1 text-[14px]" style={{ color: "var(--on-surface)" }}>
                    Download the brief, then run <code>/calibrate-agent</code> in Claude Code from the <code>web</code> folder.
                  </p>
                </div>
                <BriefActions markdown={round.briefMarkdown} filename={filename} />
              </div>

              <form
                action={markRoundApplied}
                className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center"
                style={{ borderColor: "var(--outline-variant)" }}
              >
                <input type="hidden" name="roundId" value={round.id} />
                <label className="text-[13px] font-semibold" style={{ color: "var(--on-surface)" }} htmlFor="version">
                  {round.status === "applied" ? "Applied in prompt version" : "Fixes shipped in prompt version"}
                </label>
                <input
                  id="version"
                  name="version"
                  defaultValue={round.appliedVersion ?? PROMPT_VERSION}
                  className="h-10 flex-1 rounded-full px-4 font-mono text-[13px] outline-none sm:max-w-[14rem]"
                  style={{ background: "var(--s-low)", border: "1px solid var(--outline-variant)", color: "var(--on-surface)" }}
                />
                <button type="submit" className="m3-btn">
                  {round.status === "applied" ? "Update" : "Mark applied"}
                </button>
              </form>
            </section>

            <section className="p-6" style={card}>
              <pre
                className="overflow-x-auto text-[12.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
                style={{ color: "var(--on-surface)" }}
              >
                {round.briefMarkdown}
              </pre>
            </section>
          </>
        )}
      </main>
    </>
  );
}
