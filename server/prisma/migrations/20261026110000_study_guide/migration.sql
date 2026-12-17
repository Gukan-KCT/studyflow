-- Study Guide feature: persistent progressive guide, sections, and
-- retrieval questions. JobType gains STUDY_GUIDE. Preserves all data.
ALTER TYPE "JobType" ADD VALUE 'STUDY_GUIDE';

CREATE TABLE "StudyGuide" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "converterVersion" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "outline" JSONB,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudyGuide_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StudyGuide_documentId_key" ON "StudyGuide"("documentId");
CREATE INDEX "StudyGuide_userId_status_idx" ON "StudyGuide"("userId", "status");

CREATE TABLE "StudyGuideSection" (
    "id" TEXT NOT NULL,
    "guideId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "idx" INTEGER NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "content" TEXT,
    "pageStart" INTEGER,
    "pageEnd" INTEGER,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudyGuideSection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StudyGuideSection_guideId_key_key" ON "StudyGuideSection"("guideId", "key");
CREATE INDEX "StudyGuideSection_guideId_idx_idx" ON "StudyGuideSection"("guideId", "idx");

CREATE TABLE "StudyGuideQuestion" (
    "id" TEXT NOT NULL,
    "guideId" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudyGuideQuestion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StudyGuideQuestion_guideId_idx_idx" ON "StudyGuideQuestion"("guideId", "idx");

ALTER TABLE "StudyGuide" ADD CONSTRAINT "StudyGuide_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StudyGuide" ADD CONSTRAINT "StudyGuide_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StudyGuideSection" ADD CONSTRAINT "StudyGuideSection_guideId_fkey"
    FOREIGN KEY ("guideId") REFERENCES "StudyGuide"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StudyGuideQuestion" ADD CONSTRAINT "StudyGuideQuestion_guideId_fkey"
    FOREIGN KEY ("guideId") REFERENCES "StudyGuide"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--
