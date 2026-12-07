-- A quest advances only for a practice that was really done, and the weekly
-- "10 bài" and the daily "Thực hành phát âm" count DIFFERENT exercises (owner
-- 2026-12-07). One row per learner, kind, exercise and period; a duplicate
-- insert means the exercise was already counted.
-- Purely additive: one new table, no existing table or row changes.

-- CreateTable
CREATE TABLE "QuestCredit" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuestCredit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QuestCredit_userId_kind_scope_periodKey_key" ON "QuestCredit"("userId", "kind", "scope", "periodKey");

-- AddForeignKey
ALTER TABLE "QuestCredit" ADD CONSTRAINT "QuestCredit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
