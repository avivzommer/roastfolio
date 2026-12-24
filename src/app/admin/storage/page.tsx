import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/auth";
import { AdminHeader } from "@/components/admin/header";
import {
  autoCleanupEnabled,
  autoKeepDays,
  formatBytes,
  largeFileBytes,
  lastAutoCleanup,
  planCleanup,
} from "@/lib/screenshot-cleanup";
import { deleteOldScreenshots } from "./actions";

const DAY_CHOICES = [14, 30, 60, 90];
const REASON_LABEL = {
  older: "Older than the cutoff",
  failed: "Failed roast (no report)",
  orphan: "No matching roast",
} as const;

const panel: React.CSSProperties = {
  background: "var(--s-lowest)",
  borderRadius: "var(--r-xl)",
  boxShadow: "var(--e1)",
};

export default async function AdminStoragePage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string; removed?: string; freed?: string; error?: string }>;
}) {
  if (!(await isAdmin())) redirect("/admin/login");

  const sp = await searchParams;
  const parsed = Number(sp.days);
  const days = Number.isInteger(parsed) && parsed >= 7 && parsed <= 3650 ? parsed : 30;
  const [plan, lastAuto] = await Promise.all([planCleanup(days), lastAutoCleanup()]);

  const byReason = (r: keyof typeof REASON_LABEL) => {
    const list = plan.remove.filter((f) => f.reason === r);
    return { count: list.length, bytes: list.reduce((s, f) => s + f.bytes, 0) };
  };
  const used = plan.disk ? plan.disk.sizeBytes - plan.disk.freeBytes : plan.totalBytes;
  const pct = plan.disk && plan.disk.sizeBytes > 0 ? Math.round((used / plan.disk.sizeBytes) * 100) : null;

  return (
    <>
      <AdminHeader
        section="storage"
        title="Admin · Storage"
        subtitle="Screenshots saved for each roast"
      />
      <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12" style={{ color: "var(--on-surface)" }}>
        {sp.removed !== undefined && (
          <div className="mb-6 p-4 text-[14px]" style={{ ...panel, border: "1.5px solid var(--outline-variant)" }}>
            Deleted {sp.removed} screenshot folders and freed {formatBytes(Number(sp.freed) || 0)}.
          </div>
        )}
        {sp.error === "confirm" && (
          <div className="mb-6 p-4 text-[14px]" style={{ ...panel, border: "1.5px solid var(--rt-needswork)" }}>
            Tick the box to confirm before deleting.
          </div>
        )}

        <section className="mb-8 p-6" style={panel}>
          <div className="text-[11px] font-bold tracking-wider uppercase" style={{ color: "var(--on-surface-variant)" }}>
            Storage used
          </div>
          <div className="mt-1 text-4xl font-bold tabular-nums">
            {formatBytes(used)}
            {plan.disk && (
              <span className="text-[16px] font-medium" style={{ color: "var(--on-surface-variant)" }}>
                {" "}of {formatBytes(plan.disk.sizeBytes)}{pct !== null ? ` (${pct}%)` : ""}
              </span>
            )}
          </div>
          <p className="mt-2 text-[14px]" style={{ color: "var(--on-surface-variant)" }}>
            {plan.folders} roasts have screenshots, using {formatBytes(plan.totalBytes)}. When this fills up, new roasts fail.
          </p>
          <p className="mt-2 text-[14px]" style={{ color: "var(--on-surface-variant)" }}>
            {autoCleanupEnabled()
              ? `Automatic cleanup keeps the last ${autoKeepDays()} days and removes failed roasts and single screenshots over ${Math.round(largeFileBytes() / 1024 / 1024)} MB after a day, once a day or sooner when storage passes 80%. ${lastAuto ? `Last ran ${lastAuto.toISOString().slice(0, 16).replace("T", " ")} UTC.` : "It hasn't run yet; it runs with the next roast."}`
              : "Automatic cleanup is off."}
          </p>
        </section>

        <section className="mb-8 p-6" style={panel}>
          <h2 className="text-[16px] font-bold">Delete old screenshots</h2>
          <form method="get" className="mt-3 flex flex-wrap items-center gap-2 text-[14px]">
            <label htmlFor="days">Keep screenshots from the last</label>
            <select id="days" name="days" defaultValue={String(days)} className="rounded-md border px-2 py-1">
              {DAY_CHOICES.map((d) => (
                <option key={d} value={d}>{d} days</option>
              ))}
            </select>
            <button type="submit" className="m3-btn">Preview</button>
          </form>

          <table className="mt-5 w-full text-left text-[14px]">
            <thead>
              <tr style={{ color: "var(--on-surface-variant)" }}>
                <th className="py-1 font-semibold">Would delete</th>
                <th className="py-1 font-semibold tabular-nums">Roasts</th>
                <th className="py-1 font-semibold tabular-nums">Space</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(REASON_LABEL) as (keyof typeof REASON_LABEL)[]).map((r) => {
                const s = byReason(r);
                return (
                  <tr key={r} style={{ borderTop: "1px solid var(--outline-variant)" }}>
                    <td className="py-2">{r === "older" ? `Older than ${days} days` : REASON_LABEL[r]}</td>
                    <td className="py-2 tabular-nums">{s.count}</td>
                    <td className="py-2 tabular-nums">{formatBytes(s.bytes)}</td>
                  </tr>
                );
              })}
              <tr style={{ borderTop: "1px solid var(--outline-variant)" }}>
                <td className="py-2">Single screenshots over {Math.round(largeFileBytes() / 1024 / 1024)} MB, older than a day</td>
                <td className="py-2 tabular-nums">{plan.largeFiles.length}</td>
                <td className="py-2 tabular-nums">{formatBytes(plan.largeBytes)}</td>
              </tr>
              <tr style={{ borderTop: "1.5px solid var(--on-surface)" }}>
                <td className="py-2 font-bold">Total</td>
                <td className="py-2 font-bold tabular-nums">{plan.remove.length + plan.largeFiles.length}</td>
                <td className="py-2 font-bold tabular-nums">{formatBytes(plan.removeBytes + plan.largeBytes)}</td>
              </tr>
            </tbody>
          </table>
          <p className="mt-3 text-[13px]" style={{ color: "var(--on-surface-variant)" }}>
            Keeps {plan.keepFolders} roasts from after {plan.cutoff.toISOString().slice(0, 10)}. Reports of deleted roasts still open, without their screenshots. This can&apos;t be undone.
          </p>

          {plan.remove.length + plan.largeFiles.length > 0 && (
            <form action={deleteOldScreenshots} className="mt-5 flex flex-wrap items-center gap-3 text-[14px]">
              <input type="hidden" name="days" value={days} />
              <label className="flex items-center gap-2">
                <input type="checkbox" name="confirm" />
                Delete {plan.remove.length} folders and {plan.largeFiles.length} large screenshots ({formatBytes(plan.removeBytes + plan.largeBytes)}) for good
              </label>
              <button type="submit" className="m3-btn" style={{ borderColor: "var(--rt-needswork)" }}>
                Delete
              </button>
            </form>
          )}
        </section>
      </main>
    </>
  );
}
