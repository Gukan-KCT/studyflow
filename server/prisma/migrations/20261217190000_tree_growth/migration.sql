-- Optional effort estimate on tasks.
ALTER TABLE "StudyTask" ADD COLUMN "estimatedMinutes" INTEGER;

-- Growth points: the part of the ledger that grows the tree. Only completed tasks have any.
ALTER TABLE "XpEvent" ADD COLUMN "growth" INTEGER NOT NULL DEFAULT 0;

-- Tasks that were already rewarded keep their value as growth.
UPDATE "XpEvent" SET "growth" = "xp" WHERE "sourceType" = 'TASK';
UPDATE "XpEvent" SET "meta" = "meta" || '{"hard": true}'::jsonb WHERE "sourceType" = 'TASK' AND "meta"->>'difficulty' = 'HARD';
