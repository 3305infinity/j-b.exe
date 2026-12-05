-- CreateTable
CREATE TABLE "LlmUsageDay" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "rateLimited" INTEGER NOT NULL DEFAULT 0,
    "rateLimitedUntil" TIMESTAMP(3),
    "lastRequestAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LlmUsageDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LlmRequestLog" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "opportunityId" TEXT,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmRequestLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LlmUsageDay_day_idx" ON "LlmUsageDay"("day");

-- CreateIndex
CREATE UNIQUE INDEX "LlmUsageDay_day_provider_key" ON "LlmUsageDay"("day", "provider");

-- CreateIndex
CREATE INDEX "LlmRequestLog_createdAt_idx" ON "LlmRequestLog"("createdAt");

-- CreateIndex
CREATE INDEX "LlmRequestLog_provider_status_idx" ON "LlmRequestLog"("provider", "status");

-- CreateIndex
CREATE INDEX "LlmRequestLog_opportunityId_idx" ON "LlmRequestLog"("opportunityId");

