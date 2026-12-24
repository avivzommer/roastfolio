"use server";

import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/auth";
import { runCleanup } from "@/lib/screenshot-cleanup";

export async function deleteOldScreenshots(formData: FormData) {
  if (!(await isAdmin())) redirect("/admin/login");
  const days = Number(formData.get("days"));
  if (!Number.isInteger(days) || days < 7 || days > 3650) {
    redirect("/admin/storage?error=days");
  }
  if (formData.get("confirm") !== "on") {
    redirect(`/admin/storage?days=${days}&error=confirm`);
  }
  const { removed, freedBytes } = await runCleanup(days);
  redirect(`/admin/storage?days=${days}&removed=${removed}&freed=${freedBytes}`);
}
