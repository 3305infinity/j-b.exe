-- CreateTable
CREATE TABLE "ExtractionHistory" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "extractionVersion" INTEGER NOT NULL,
    "status" "ExtractionStatus" NOT NULL,
    "descriptionHash" TEXT,
    "overallConfidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL,
    "pipeline" TEXT[],
    "llmFilled" TEXT[],
    "populatedFields" TEXT[],
    "trigger" TEXT NOT NULL,
    "error" TEXT,
    "warnings" TEXT[],
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtractionHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExtractionHistory_opportunityId_createdAt_idx" ON "ExtractionHistory"("opportunityId", "createdAt");

-- CreateIndex
CREATE INDEX "ExtractionHistory_extractionVersion_idx" ON "ExtractionHistory"("extractionVersion");

-- CreateIndex
CREATE INDEX "ExtractionHistory_status_idx" ON "ExtractionHistory"("status");

-- AddForeignKey
ALTER TABLE "ExtractionHistory" ADD CONSTRAINT "ExtractionHistory_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

