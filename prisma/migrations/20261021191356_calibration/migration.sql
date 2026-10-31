-- AlterTable
ALTER TABLE "Review" ADD COLUMN "casePasswordEnc" TEXT;
ALTER TABLE "Review" ADD COLUMN "crawlSnapshot" TEXT;
ALTER TABLE "Review" ADD COLUMN "promptVersion" TEXT;

-- CreateTable
CREATE TABLE "CalibrationRound" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'open',
    "briefMarkdown" TEXT,
    "appliedVersion" TEXT
);

-- CreateTable
CREATE TABLE "AdminGrade" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "reviewId" TEXT NOT NULL,
    "roundId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "answers" TEXT NOT NULL DEFAULT '{}',
    "trust" TEXT,
    CONSTRAINT "AdminGrade_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AdminGrade_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "CalibrationRound" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CalibrationRound_status_idx" ON "CalibrationRound"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AdminGrade_reviewId_key" ON "AdminGrade"("reviewId");

-- CreateIndex
CREATE INDEX "AdminGrade_roundId_idx" ON "AdminGrade"("roundId");

-- CreateIndex
CREATE INDEX "AdminGrade_status_idx" ON "AdminGrade"("status");
