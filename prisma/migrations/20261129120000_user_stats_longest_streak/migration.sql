-- A learner's best streak, kept after the running one breaks (owner 2026-11-29).
-- Until now streakCount was overwritten with 0 or 1 when a streak ended, so a
-- record such as 8 days was lost. The new column only ever grows.
-- Purely additive: one column with a default, one index. No row is deleted and
-- no existing column changes; the old client ignores the new column. Existing
-- learners start at their running streak: no past record is invented.
ALTER TABLE "UserStats" ADD COLUMN "longestStreak" INTEGER NOT NULL DEFAULT 0;
UPDATE "UserStats" SET "longestStreak" = "streakCount";
CREATE INDEX "UserStats_longestStreak_idx" ON "UserStats"("longestStreak");
