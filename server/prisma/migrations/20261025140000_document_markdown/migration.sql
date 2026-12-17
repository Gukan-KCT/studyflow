-- Markdown preparation pipeline: cached per-document Markdown representation
-- plus structure-aware chunks. Existing plain-text chunks keep source='legacy'
-- (default) so every saved summary/checkpoint remains valid until the new
-- representation is prepared and verified; markdown chunks are inserted with
-- source='markdown' and AI features prefer them once present.
CREATE TABLE "DocumentMarkdown" (
    "id" TEXT NOT NULL,
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "contentHash" TEXT NOT NULL,
    "converterVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorMessage" TEXT,
    "markdown" TEXT NOT NULL,
    "pages" JSONB,
    "diagnostics" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentMarkdown_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DocumentMarkdown_documentId_key" ON "DocumentMarkdown"("documentId");
CREATE INDEX "DocumentMarkdown_userId_status_idx" ON "DocumentMarkdown"("userId", "status");
ALTER TABLE "DocumentMarkdown" ADD CONSTRAINT "DocumentMarkdown_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentMarkdown" ADD CONSTRAINT "DocumentMarkdown_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DocumentChunk" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "DocumentChunk" ADD COLUMN "heading" TEXT;
--
