-- Reliability telemetry: which logical attempt a row belongs to (2+ = retried)
-- and the request payload size in characters (batch sizing diagnostics).
ALTER TABLE "AiUsageLog" ADD COLUMN "attemptNo" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "AiUsageLog" ADD COLUMN "batchChars" INTEGER;
--
