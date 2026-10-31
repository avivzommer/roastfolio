import { redirect } from "next/navigation";

/**
 * Grading now happens on the review page itself, with the calibration
 * panel docked beside it. Kept as a redirect so older links still work.
 */
export default async function CalibrateReviewRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/r/${id}?calibrate=1`);
}
