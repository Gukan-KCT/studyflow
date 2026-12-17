-- Document extraction and OCR run through the existing background job queue.
-- Additive only: no existing rows or columns change.

-- AlterEnum
ALTER TYPE "JobType" ADD VALUE IF NOT EXISTS 'DOCUMENT_PROCESSING';
--
