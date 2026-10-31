// Applies every Prisma migration SQL file in prisma/migrations/ to the
// Turso (libSQL) database referenced by DATABASE_URL.
//
// Runs at container startup on Railway (via railway.json → startCommand)
// so new migrations land automatically before `next start`.
//
// Also usable locally:
//   node scripts/apply-migrations.mjs
// With DATABASE_URL already exported, or (dev-only) with dotenv loading
// .env.local — the dotenv import is optional so prod doesn't need it.

import { createClient } from "@libsql/client";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

// Soft-load dotenv when it's installed (dev). In prod, Railway injects env.
try {
  const dotenv = await import("dotenv");
  dotenv.config({ path: ".env.local" });
} catch {
  // No dotenv installed — expected in prod.
}

let url = process.env.DATABASE_URL;

// Interactive fallback (local only, when TTY is attached).
if (!url && stdin.isTTY) {
  const rl = createInterface({ input: stdin, output: stdout });
  console.log(
    "\nPaste your Turso DATABASE_URL (the long libsql://... line from Railway Variables), then press Enter:",
  );
  url = (await rl.question("> ")).trim();
  rl.close();
}

if (!url) {
  console.error(
    "[apply-migrations] DATABASE_URL is not set. Skipping migration step.",
  );
  process.exit(0);
}

// libSQL URLs starting with file: mean a local dev DB — Prisma handles those
// itself (via `prisma migrate dev`), so no need to run this script.
if (url.startsWith("file:")) {
  console.log("[apply-migrations] DATABASE_URL is a local file — skipping.");
  process.exit(0);
}

const migrationsDir = "prisma/migrations";
const migrationDirs = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort(); // Timestamped names sort chronologically.

if (migrationDirs.length === 0) {
  console.log("[apply-migrations] No migrations found.");
  process.exit(0);
}

const client = createClient({ url });

// Each migration runs exactly once, tracked in _applied_migrations.
// Re-running them on every boot was destructive: the heat-level migration
// rebuilds Review (copy → DROP → rename), which cascade-deleted every
// AdminGrade and Feedback row and blanked every Review column added later,
// on each container wake.
await client.execute(
  `CREATE TABLE IF NOT EXISTS "_applied_migrations" ("name" TEXT NOT NULL PRIMARY KEY, "appliedAt" TEXT NOT NULL)`,
);
const appliedRows = await client.execute(`SELECT "name" FROM "_applied_migrations"`);
const applied = new Set(appliedRows.rows.map((r) => String(r.name)));

// One-time baseline for a database the old runner already migrated: it ran
// every migration up to this one on every boot, so record them as applied
// without running them again. Anything newer runs normally.
const BASELINE_THROUGH = "20261021191356_calibration";
if (applied.size === 0) {
  const hasReview = await client.execute(
    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Review'`,
  );
  if (hasReview.rows.length > 0) {
    for (const dir of migrationDirs) {
      if (dir > BASELINE_THROUGH) continue;
      await client.execute({
        sql: `INSERT OR IGNORE INTO "_applied_migrations" ("name", "appliedAt") VALUES (?, ?)`,
        args: [dir, new Date().toISOString()],
      });
      applied.add(dir);
    }
    console.log(
      `[apply-migrations] Baselined ${applied.size} migration(s) already applied by the old runner.`,
    );
  }
}

for (const dir of migrationDirs) {
  if (applied.has(dir)) {
    console.log(`[apply-migrations] Already applied: ${dir}`);
    continue;
  }
  const file = join(migrationsDir, dir, "migration.sql");
  console.log(`[apply-migrations] Applying ${dir}…`);
  const sql = readFileSync(file, "utf8");
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    try {
      await client.execute(stmt);
    } catch (err) {
      const msg = err?.message ?? String(err);
      // Idempotent skips — running against a DB where the migration already
      // applied should be a no-op, not an error.
      if (
        msg.includes("already exists") ||
        msg.includes("duplicate column") ||
        msg.includes("no such table") // guard for pre-init DROP TABLE lines
      ) {
        console.log(`  · skip (already applied): ${stmt.slice(0, 70)}…`);
      } else {
        console.error(`  ✗ failed: ${stmt.slice(0, 70)}…`);
        throw err;
      }
    }
  }
  await client.execute({
    sql: `INSERT OR IGNORE INTO "_applied_migrations" ("name", "appliedAt") VALUES (?, ?)`,
    args: [dir, new Date().toISOString()],
  });
}

console.log("[apply-migrations] ✓ All migrations applied.");

// Clean up stale "processing" reviews from a previous run of the container.
// When Railway restarts the service mid-review (deploy, sleep, crash), the
// runAgent Node task is killed and its catch handler never runs — the row
// stays in "processing" forever and the loading page spins indefinitely.
//
// This is a boot-time cleanup: any row still in "processing" when a fresh
// container boots is definitionally orphaned, because the process that was
// running it is dead. So mark ALL of them failed — no age threshold.
try {
  const result = await client.execute({
    sql: "UPDATE Review SET status = ?, failureReason = ? WHERE status = ?",
    args: [
      "failed",
      "Interrupted by a server restart. Please try again.",
      "processing",
    ],
  });
  const count = result?.rowsAffected ?? 0;
  if (count > 0) {
    console.log(
      `[apply-migrations] Cleaned up ${count} stale processing review(s).`,
    );
  }
} catch (err) {
  console.warn(
    "[apply-migrations] Could not clean up stale processing reviews:",
    err?.message ?? err,
  );
}

// The libSQL client keeps a WebSocket-ish connection alive, which stops Node
// from exiting on its own. Close it explicitly so Railway's startCommand can
// move on to `next start`.
try {
  client.close();
} catch {
  // Best-effort; not fatal if the runtime doesn't expose close().
}
process.exit(0);
