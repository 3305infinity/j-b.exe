-- CreateEnum
CREATE TYPE "ExtractionMethod" AS ENUM ('SOURCE_FIELD', 'PATTERN', 'TAXONOMY', 'LLM', 'INFERENCE');

-- CreateEnum
CREATE TYPE "ExtractionStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETE', 'PARTIAL', 'FAILED', 'NEEDS_REVIEW');

-- CreateEnum
CREATE TYPE "SkillRequirement" AS ENUM ('REQUIRED', 'PREFERRED', 'INFERRED');

-- CreateEnum
CREATE TYPE "CompensationKind" AS ENUM ('PAID', 'UNPAID', 'UNDISCLOSED', 'PERFORMANCE_BASED');

-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "aliases" TEXT[],

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobIntelligence" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "extractionVersion" INTEGER NOT NULL,
    "status" "ExtractionStatus" NOT NULL DEFAULT 'PENDING',
    "sourceDescription" TEXT,
    "descriptionHash" TEXT,
    "gradBatches" INTEGER[],
    "minCgpa" DOUBLE PRECISION,
    "maxBacklogs" INTEGER,
    "degrees" TEXT[],
    "branches" TEXT[],
    "minExperienceYears" INTEGER,
    "maxExperienceYears" INTEGER,
    "responsibilities" TEXT[],
    "qualifications" TEXT[],
    "requiredDocuments" TEXT[],
    "employmentType" TEXT,
    "workMode" "WorkMode",
    "location" TEXT,
    "durationMonths" DOUBLE PRECISION,
    "deadline" TIMESTAMP(3),
    "compensationKind" "CompensationKind" NOT NULL DEFAULT 'UNDISCLOSED',
    "compensationRaw" TEXT,
    "currency" TEXT,
    "salaryPeriod" TEXT,
    "salaryMin" INTEGER,
    "salaryMax" INTEGER,
    "monthlyInrMin" INTEGER,
    "monthlyInrMax" INTEGER,
    "conversionRate" DOUBLE PRECISION,
    "conversionRateDate" TEXT,
    "isApproximate" BOOLEAN NOT NULL DEFAULT false,
    "applicationUrl" TEXT NOT NULL,
    "unknownFields" TEXT[],
    "overallConfidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "warnings" TEXT[],
    "pipeline" TEXT[],
    "extractedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobIntelligence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractedField" (
    "id" TEXT NOT NULL,
    "jobIntelligenceId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "value" JSONB,
    "snippet" TEXT,
    "charOffset" INTEGER,
    "confidence" DOUBLE PRECISION NOT NULL,
    "method" "ExtractionMethod" NOT NULL,
    "assertion" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtractedField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobSkill" (
    "id" TEXT NOT NULL,
    "jobIntelligenceId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "requirement" "SkillRequirement" NOT NULL,
    "matchedTerm" TEXT,
    "snippet" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL,
    "method" "ExtractionMethod" NOT NULL,

    CONSTRAINT "JobSkill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractionReview" (
    "id" TEXT NOT NULL,
    "jobIntelligenceId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "ExtractionReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractionRun" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "extractionVersion" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "extracted" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "queuedForReview" INTEGER NOT NULL DEFAULT 0,
    "llmAssisted" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[],
    "error" TEXT,

    CONSTRAINT "ExtractionRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Skill_category_idx" ON "Skill"("category");

-- CreateIndex
CREATE UNIQUE INDEX "JobIntelligence_opportunityId_key" ON "JobIntelligence"("opportunityId");

-- CreateIndex
CREATE INDEX "JobIntelligence_status_idx" ON "JobIntelligence"("status");

-- CreateIndex
CREATE INDEX "JobIntelligence_extractionVersion_idx" ON "JobIntelligence"("extractionVersion");

-- CreateIndex
CREATE INDEX "JobIntelligence_monthlyInrMin_idx" ON "JobIntelligence"("monthlyInrMin");

-- CreateIndex
CREATE INDEX "JobIntelligence_monthlyInrMax_idx" ON "JobIntelligence"("monthlyInrMax");

-- CreateIndex
CREATE INDEX "JobIntelligence_deadline_idx" ON "JobIntelligence"("deadline");

-- CreateIndex
CREATE INDEX "JobIntelligence_compensationKind_idx" ON "JobIntelligence"("compensationKind");

-- CreateIndex
CREATE INDEX "JobIntelligence_status_extractionVersion_idx" ON "JobIntelligence"("status", "extractionVersion");

-- CreateIndex
CREATE INDEX "JobIntelligence_overallConfidence_idx" ON "JobIntelligence"("overallConfidence");

-- CreateIndex
CREATE INDEX "ExtractedField_fieldKey_idx" ON "ExtractedField"("fieldKey");

-- CreateIndex
CREATE INDEX "ExtractedField_assertion_idx" ON "ExtractedField"("assertion");

-- CreateIndex
CREATE UNIQUE INDEX "ExtractedField_jobIntelligenceId_fieldKey_key" ON "ExtractedField"("jobIntelligenceId", "fieldKey");

-- CreateIndex
CREATE INDEX "JobSkill_skillId_requirement_idx" ON "JobSkill"("skillId", "requirement");

-- CreateIndex
CREATE INDEX "JobSkill_requirement_idx" ON "JobSkill"("requirement");

-- CreateIndex
CREATE UNIQUE INDEX "JobSkill_jobIntelligenceId_skillId_key" ON "JobSkill"("jobIntelligenceId", "skillId");

-- CreateIndex
CREATE UNIQUE INDEX "ExtractionReview_jobIntelligenceId_key" ON "ExtractionReview"("jobIntelligenceId");

-- CreateIndex
CREATE INDEX "ExtractionReview_resolvedAt_confidence_idx" ON "ExtractionReview"("resolvedAt", "confidence");

-- CreateIndex
CREATE INDEX "ExtractionRun_startedAt_idx" ON "ExtractionRun"("startedAt");

-- CreateIndex
CREATE INDEX "ExtractionRun_trigger_idx" ON "ExtractionRun"("trigger");

-- AddForeignKey
ALTER TABLE "JobIntelligence" ADD CONSTRAINT "JobIntelligence_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractedField" ADD CONSTRAINT "ExtractedField_jobIntelligenceId_fkey" FOREIGN KEY ("jobIntelligenceId") REFERENCES "JobIntelligence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobSkill" ADD CONSTRAINT "JobSkill_jobIntelligenceId_fkey" FOREIGN KEY ("jobIntelligenceId") REFERENCES "JobIntelligence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobSkill" ADD CONSTRAINT "JobSkill_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractionReview" ADD CONSTRAINT "ExtractionReview_jobIntelligenceId_fkey" FOREIGN KEY ("jobIntelligenceId") REFERENCES "JobIntelligence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

