-- Phase 4 telemetry: persist inference queue waiting time and time to first
-- visible token (TTFT) directly in AiUsageLog. Both columns are nullable so all
-- existing historical records remain intact and unchanged.
ALTER TABLE "AiUsageLog" ADD COLUMN "queueWaitMs" INTEGER;
ALTER TABLE "AiUsageLog" ADD COLUMN "ttftMs" INTEGER;
