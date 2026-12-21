-- CreateTable
CREATE TABLE "StoryProgress" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "caseId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "state" JSONB NOT NULL,
    "stars" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "solvedAt" TIMESTAMP(3),

    CONSTRAINT "StoryProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoryProgress_caseId_status_idx" ON "StoryProgress"("caseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StoryProgress_userId_caseId_key" ON "StoryProgress"("userId", "caseId");

-- AddForeignKey
ALTER TABLE "StoryProgress" ADD CONSTRAINT "StoryProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

