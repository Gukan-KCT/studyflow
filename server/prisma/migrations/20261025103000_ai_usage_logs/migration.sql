-- AI usage telemetry: one row per provider attempt. Token counts come from
-- provider-reported usage metadata only (never estimated from text length);
-- unavailable values stay NULL. No prompts, responses, or keys are stored.
CREATE TABLE "AiUsageLog" (
    "id" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "operationId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorKind" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "totalTokens" INTEGER,
    "cachedTokens" INTEGER,
    "reasoningTokens" INTEGER,
    "tokensEstimated" BOOLEAN NOT NULL DEFAULT false,
    "latencyMs" INTEGER NOT NULL,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsageLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiUsageLog_userId_createdAt_idx" ON "AiUsageLog"("userId", "createdAt");
CREATE INDEX "AiUsageLog_userId_provider_createdAt_idx" ON "AiUsageLog"("userId", "provider", "createdAt");
CREATE INDEX "AiUsageLog_userId_feature_createdAt_idx" ON "AiUsageLog"("userId", "feature", "createdAt");

ALTER TABLE "AiUsageLog" ADD CONSTRAINT "AiUsageLog_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--
