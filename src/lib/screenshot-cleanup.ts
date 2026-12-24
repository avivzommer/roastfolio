/**
 * Screenshot storage cleanup.
 *
 * Every roast saves full-page PNGs under public/screenshots/<reviewId>/ (a
 * 500 MB Railway volume in production). Nothing ever removed them, so the
 * volume filled up and new roasts failed with ENOSPC. This module plans and
 * runs a cleanup that the admin triggers from /admin/storage.
 *
 * A folder is removable when:
 *   - its roast is older than the chosen number of days, or
 *   - its roast failed (no report shows those images), or
 *   - no roast row matches the folder name (left over).
 * Everything else is kept.
 */

import { readdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";

export const SCREENSHOT_ROOT = path.join(process.cwd(), "public", "screenshots");

// Folder names are review ids (nanoid): letters, digits, "_" and "-".
const SAFE_NAME = /^[A-Za-z0-9_-]{4,40}$/;

export type FolderReason = "older" | "failed" | "orphan";

export interface CleanupPlan {
  days: number;
  cutoff: Date;
  folders: number;
  totalBytes: number;
  remove: { id: string; bytes: number; reason: FolderReason }[];
  removeBytes: number;
  /** Single oversized screenshots, over a day old, in folders that are kept. */
  largeFiles: { id: string; file: string; bytes: number }[];
  largeBytes: number;
  keepFolders: number;
  disk: { sizeBytes: number; freeBytes: number } | null;
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await folderBytes(p);
    else if (e.isFile()) total += (await stat(p)).size;
  }
  return total;
}

/** Screenshots bigger than this (SCREENSHOT_LARGE_MB, default 5) are kept for a day only. */
export function largeFileBytes(): number {
  const env = Number(process.env.SCREENSHOT_LARGE_MB);
  return (Number.isFinite(env) && env >= 1 ? env : 5) * 1024 * 1024;
}
const LARGE_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SAFE_FILE = /^[A-Za-z0-9_.-]{1,80}\.png$/;

async function oldLargeFiles(dir: string): Promise<{ file: string; bytes: number }[]> {
  const limit = largeFileBytes();
  const out: { file: string; bytes: number }[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile() || !SAFE_FILE.test(e.name)) continue;
    const st = await stat(path.join(dir, e.name));
    if (st.size > limit && Date.now() - st.mtimeMs > LARGE_FILE_MAX_AGE_MS) {
      out.push({ file: e.name, bytes: st.size });
    }
  }
  return out;
}

async function diskInfo(): Promise<CleanupPlan["disk"]> {
  try {
    const s = await statfs(SCREENSHOT_ROOT);
    return { sizeBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

export async function planCleanup(days: number): Promise<CleanupPlan> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  let names: string[] = [];
  try {
    const entries = await readdir(SCREENSHOT_ROOT, { withFileTypes: true });
    names = entries
      .filter((e) => e.isDirectory() && SAFE_NAME.test(e.name))
      .map((e) => e.name);
  } catch {
    names = [];
  }

  const rows = names.length
    ? await prisma.review.findMany({
        where: { id: { in: names } },
        select: { id: true, createdAt: true, status: true },
      })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));

  const remove: CleanupPlan["remove"] = [];
  const largeFiles: CleanupPlan["largeFiles"] = [];
  let totalBytes = 0;
  let removeBytes = 0;
  let largeBytes = 0;
  for (const name of names) {
    const bytes = await folderBytes(path.join(SCREENSHOT_ROOT, name)).catch(() => 0);
    totalBytes += bytes;
    const row = byId.get(name);
    let reason: FolderReason | null = null;
    if (!row) reason = "orphan";
    else if (row.status === "failed") reason = "failed";
    else if (row.createdAt < cutoff) reason = "older";
    if (reason) {
      remove.push({ id: name, bytes, reason });
      removeBytes += bytes;
    } else {
      const big = await oldLargeFiles(path.join(SCREENSHOT_ROOT, name)).catch(() => []);
      for (const f of big) {
        largeFiles.push({ id: name, ...f });
        largeBytes += f.bytes;
      }
    }
  }

  return {
    days,
    cutoff,
    folders: names.length,
    totalBytes,
    remove,
    removeBytes,
    largeFiles,
    largeBytes,
    keepFolders: names.length - remove.length,
    disk: await diskInfo(),
  };
}

/** Deletes the folders the plan for `days` marks as removable. */
export async function runCleanup(days: number): Promise<{ removed: number; freedBytes: number }> {
  const plan = await planCleanup(days);
  let removed = 0;
  let freedBytes = 0;
  for (const f of plan.remove) {
    // Re-check the name right before deleting; never touch anything outside
    // the screenshots root.
    if (!SAFE_NAME.test(f.id)) continue;
    const dir = path.join(SCREENSHOT_ROOT, f.id);
    if (path.dirname(dir) !== SCREENSHOT_ROOT) continue;
    try {
      await rm(dir, { recursive: true, force: true });
      removed += 1;
      freedBytes += f.bytes;
    } catch (err) {
      console.error(`[storage] could not delete ${f.id}:`, err);
    }
  }
  for (const f of plan.largeFiles) {
    if (!SAFE_NAME.test(f.id) || !SAFE_FILE.test(f.file)) continue;
    const file = path.join(SCREENSHOT_ROOT, f.id, f.file);
    if (path.dirname(path.dirname(file)) !== SCREENSHOT_ROOT) continue;
    try {
      await rm(file, { force: true });
      removed += 1;
      freedBytes += f.bytes;
    } catch (err) {
      console.error(`[storage] could not delete ${f.id}/${f.file}:`, err);
    }
  }
  console.log(`[storage] cleanup days=${days} removed=${removed} freed=${freedBytes}B`);
  return { removed, freedBytes };
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

// ---------------------------------------------------------------------------
// Automatic cleanup
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const MARKER = path.join(SCREENSHOT_ROOT, ".last-auto-cleanup");

/** Days of screenshots the automatic cleanup keeps (SCREENSHOT_KEEP_DAYS, default 30). */
export function autoKeepDays(): number {
  const env = Number(process.env.SCREENSHOT_KEEP_DAYS);
  return Number.isInteger(env) && env >= 7 ? env : 30;
}

/** Off only when AUTO_SCREENSHOT_CLEANUP is set to "off". */
export function autoCleanupEnabled(): boolean {
  return (process.env.AUTO_SCREENSHOT_CLEANUP ?? "").toLowerCase() !== "off";
}

/** When the automatic cleanup last ran, or null if it never has. */
export async function lastAutoCleanup(): Promise<Date | null> {
  try {
    return (await stat(MARKER)).mtime;
  } catch {
    return null;
  }
}

let running: Promise<void> | null = null;

/**
 * Runs the same cleanup as the Storage page, keeping autoKeepDays() of
 * screenshots, at most once a day, or straight away when the volume is more
 * than 80% full. Called at the start of each roast, so it runs while the app
 * is awake and before new screenshots are written. Never throws.
 */
export async function autoCleanupIfDue(): Promise<void> {
  if (!autoCleanupEnabled()) return;
  if (running) return running;
  running = (async () => {
    try {
      const last = await lastAutoCleanup();
      const disk = await diskInfo();
      const nearlyFull =
        !!disk && disk.sizeBytes > 0 && disk.freeBytes / disk.sizeBytes < 0.2;
      const due = !last || Date.now() - last.getTime() > DAY_MS;
      if (!due && !nearlyFull) return;
      const days = autoKeepDays();
      const { removed, freedBytes } = await runCleanup(days);
      await writeFile(MARKER, new Date().toISOString()).catch(() => {});
      console.log(
        `[storage] auto cleanup (${nearlyFull ? "nearly full" : "daily"}) kept ${days} days; removed=${removed} freed=${formatBytes(freedBytes)}`,
      );
    } catch (err) {
      console.error("[storage] auto cleanup failed:", err);
    } finally {
      running = null;
    }
  })();
  return running;
}
