-- Owner controls for shared quizzes: retry permission and AI-assisted grading
-- for anonymous participants. Backward compatible — existing shares default to
-- the previous behavior (retries allowed, AI grading on).
ALTER TABLE "QuizShare" ADD COLUMN "allowRetry" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "QuizShare" ADD COLUMN "allowAiGrading" BOOLEAN NOT NULL DEFAULT true;
--
