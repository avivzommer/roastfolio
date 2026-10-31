"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { nanoid } from "nanoid";
import { prisma } from "../db";
import { isAdmin } from "../auth";
import { buildBrief } from "./brief";
import { parseAnswers } from "./aggregate";
import { GRADABLE_REVIEW } from "./queue";
import type { Answer, GradeAnswers } from "./questions";

/** Generous cap — a fully-noted grade is a few KB. */
const MAX_ANSWERS_BYTES = 200_000;

async function requireAdmin() {
  if (!(await isAdmin())) redirect("/admin/login");
}

/** The single open round, created lazily on first submit. Not exported:
 *  every export of a "use server" file is a public endpoint. */
async function getOrCreateOpenRound() {
  const open = await prisma.calibrationRound.findFirst({
    where: { status: "open" },
    orderBy: { openedAt: "desc" },
  });
  if (open) return open;
  return prisma.calibrationRound.create({ data: { id: nanoid(8) } });
}

function serialize(answers: GradeAnswers): { json: string; trust: string | null } {
  const json = JSON.stringify(answers);
  if (json.length > MAX_ANSWERS_BYTES) {
    throw new Error("Grade is too large to save.");
  }
  const trust = (answers.trust as Answer | undefined)?.answer ?? null;
  return { json, trust };
}

/** Autosave from the quiz page. Keeps the current status (draft or submitted). */
export async function saveGrade(
  reviewId: string,
  answers: GradeAnswers,
): Promise<{ savedAt: string }> {
  await requireAdmin();
  const { json, trust } = serialize(answers);
  await prisma.adminGrade.upsert({
    where: { reviewId },
    create: { id: nanoid(10), reviewId, answers: json, trust },
    update: { answers: json, trust },
  });
  return { savedAt: new Date().toISOString() };
}

/**
 * Marks the grade submitted, attaches it to the open round, and returns the
 * next review still waiting for a grade (newest first) so the admin can keep
 * going without bouncing back to the queue.
 */
export async function submitGrade(
  reviewId: string,
  answers: GradeAnswers,
): Promise<{ nextId: string | null }> {
  await requireAdmin();
  const { json, trust } = serialize(answers);
  const existing = await prisma.adminGrade.findUnique({
    where: { reviewId },
    select: { roundId: true, round: { select: { status: true } } },
  });
  // Re-submitting an already-closed round's grade keeps it in that round.
  const roundId =
    existing?.roundId && existing.round?.status !== "open"
      ? existing.roundId
      : (await getOrCreateOpenRound()).id;
  await prisma.adminGrade.upsert({
    where: { reviewId },
    create: {
      id: nanoid(10),
      reviewId,
      answers: json,
      trust,
      status: "submitted",
      roundId,
    },
    update: { answers: json, trust, status: "submitted", roundId },
  });
  revalidatePath("/admin/calibrate");

  const next = await prisma.review.findFirst({
    where: {
      id: { not: reviewId },
      ...GRADABLE_REVIEW,
      OR: [{ grade: null }, { grade: { status: "draft" } }],
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return { nextId: next?.id ?? null };
}

/** Freezes the open round and writes its calibration brief. */
export async function closeRound() {
  await requireAdmin();
  const round = await prisma.calibrationRound.findFirst({
    where: { status: "open" },
    include: {
      grades: {
        where: { status: "submitted" },
        include: {
          review: {
            select: {
              id: true,
              portfolioUrl: true,
              heatLevel: true,
              status: true,
              report: true,
              crawlSnapshot: true,
              promptVersion: true,
            },
          },
        },
      },
    },
  });
  if (!round || round.grades.length === 0) redirect("/admin/calibrate");

  const closedAt = new Date();
  const briefMarkdown = buildBrief({
    roundId: round.id,
    openedAt: round.openedAt,
    closedAt,
    graded: round.grades.map((g) => ({
      review: g.review,
      answers: parseAnswers(g.answers),
      trust: g.trust,
    })),
  });
  await prisma.calibrationRound.update({
    where: { id: round.id },
    data: { status: "closed", closedAt, briefMarkdown },
  });
  revalidatePath("/admin/calibrate");
  redirect(`/admin/calibrate/round/${round.id}`);
}

/** Records which PROMPT_VERSION shipped the fixes from a closed round. */
export async function markRoundApplied(formData: FormData) {
  await requireAdmin();
  const roundId = String(formData.get("roundId") ?? "");
  const version = String(formData.get("version") ?? "").trim().slice(0, 40);
  if (!roundId || !version) return;
  await prisma.calibrationRound.update({
    where: { id: roundId },
    data: { status: "applied", appliedVersion: version },
  });
  revalidatePath(`/admin/calibrate/round/${roundId}`);
  revalidatePath("/admin/calibrate");
}
