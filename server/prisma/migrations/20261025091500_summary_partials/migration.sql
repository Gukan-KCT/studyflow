-- Resumable long-document summarization: content becomes nullable while a
-- map-reduce run is between batches, and partials stores per-batch results so
-- a rate-limited or crashed run resumes without repeating successful batches.
ALTER TABLE "Summary" ALTER COLUMN "content" DROP NOT NULL;
ALTER TABLE "Summary" ADD COLUMN "partials" JSONB;
--
