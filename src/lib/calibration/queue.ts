import type { Prisma } from "../../../generated/prisma/client";

/**
 * Reviews the admin can actually grade. Skips two kinds nobody can review:
 * pages locked behind a password the designer didn't provide
 * (failureKind "gated"), and reports where the agent itself had nothing to
 * evaluate. Other failures stay in, so a wrongly-failed crawl can still be
 * flagged.
 *
 * Written as positive ORs with explicit nulls: a plain NOT over nullable
 * columns would also drop rows where the column is NULL.
 */
export const GRADABLE_REVIEW: Prisma.ReviewWhereInput = {
  status: { in: ["completed", "failed"] },
  AND: [
    { OR: [{ failureKind: null }, { failureKind: { not: "gated" } }] },
    {
      OR: [
        { report: null },
        { report: { not: { contains: '"verdict":"unable_to_evaluate"' } } },
      ],
    },
  ],
};
