-- AI Model Question Paper Generator with Sample Paper Analysis
-- Preserves all existing study data, summaries, quizzes, flashcards, and guides.

-- AlterEnum
ALTER TYPE "JobType" ADD VALUE IF NOT EXISTS 'MODEL_PAPER';

-- CreateTable: SampleQuestionPaper
CREATE TABLE "SampleQuestionPaper" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileExt" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "pageCount" INTEGER,
    "charCount" INTEGER,
    "extractedText" TEXT,
    "analysisStatus" TEXT NOT NULL DEFAULT 'NOT_ANALYZED',
    "analysisError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SampleQuestionPaper_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ExamBlueprint
CREATE TABLE "ExamBlueprint" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "samplePaperIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "totalMarks" INTEGER NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "instructions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sections" JSONB NOT NULL,
    "difficultyProfile" JSONB,
    "topicDistribution" JSONB,
    "isApproved" BOOLEAN NOT NULL DEFAULT false,
    "isCustomized" BOOLEAN NOT NULL DEFAULT false,
    "validationStatus" TEXT NOT NULL DEFAULT 'VALID',
    "validationErrors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExamBlueprint_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ModelQuestionPaper
CREATE TABLE "ModelQuestionPaper" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "blueprintId" UUID,
    "paperNumber" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "totalMarks" INTEGER NOT NULL,
    "instructions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "blueprintSnapshot" JSONB NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "generationJobId" UUID,
    "hasAnswerKey" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelQuestionPaper_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ModelPaperSection
CREATE TABLE "ModelPaperSection" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "paperId" UUID NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "sectionTitle" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "idx" INTEGER NOT NULL,
    "totalMarks" INTEGER NOT NULL,
    "attemptCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelPaperSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ModelPaperQuestion
CREATE TABLE "ModelPaperQuestion" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "paperId" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "sectionKey" TEXT NOT NULL DEFAULT 'default',
    "questionNumber" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "marks" INTEGER NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'SHORT_ANSWER',
    "options" JSONB,
    "correctIndex" INTEGER,
    "isInternalChoice" BOOLEAN NOT NULL DEFAULT false,
    "choiceGroupId" TEXT,
    "choiceLabel" TEXT,
    "subQuestions" JSONB,
    "answer" TEXT,
    "markingScheme" TEXT,
    "topicTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelPaperQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ModelPaperAttempt
CREATE TABLE "ModelPaperAttempt" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "paperId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "answers" JSONB,
    "score" DOUBLE PRECISION,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ModelPaperAttempt_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey: SampleQuestionPaper
ALTER TABLE "SampleQuestionPaper" ADD CONSTRAINT "SampleQuestionPaper_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SampleQuestionPaper" ADD CONSTRAINT "SampleQuestionPaper_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: ExamBlueprint
ALTER TABLE "ExamBlueprint" ADD CONSTRAINT "ExamBlueprint_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExamBlueprint" ADD CONSTRAINT "ExamBlueprint_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: ModelQuestionPaper
ALTER TABLE "ModelQuestionPaper" ADD CONSTRAINT "ModelQuestionPaper_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModelQuestionPaper" ADD CONSTRAINT "ModelQuestionPaper_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModelQuestionPaper" ADD CONSTRAINT "ModelQuestionPaper_blueprintId_fkey" FOREIGN KEY ("blueprintId") REFERENCES "ExamBlueprint"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey: ModelPaperSection
ALTER TABLE "ModelPaperSection" ADD CONSTRAINT "ModelPaperSection_paperId_fkey" FOREIGN KEY ("paperId") REFERENCES "ModelQuestionPaper"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: ModelPaperQuestion
ALTER TABLE "ModelPaperQuestion" ADD CONSTRAINT "ModelPaperQuestion_paperId_fkey" FOREIGN KEY ("paperId") REFERENCES "ModelQuestionPaper"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: ModelPaperAttempt
ALTER TABLE "ModelPaperAttempt" ADD CONSTRAINT "ModelPaperAttempt_paperId_fkey" FOREIGN KEY ("paperId") REFERENCES "ModelQuestionPaper"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModelPaperAttempt" ADD CONSTRAINT "ModelPaperAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Indexes
CREATE INDEX "SampleQuestionPaper_documentId_userId_idx" ON "SampleQuestionPaper"("documentId", "userId");
CREATE INDEX "SampleQuestionPaper_userId_status_idx" ON "SampleQuestionPaper"("userId", "status");

CREATE INDEX "ExamBlueprint_documentId_userId_idx" ON "ExamBlueprint"("documentId", "userId");
CREATE INDEX "ExamBlueprint_userId_isApproved_idx" ON "ExamBlueprint"("userId", "isApproved");

CREATE INDEX "ModelQuestionPaper_documentId_userId_createdAt_idx" ON "ModelQuestionPaper"("documentId", "userId", "createdAt");
CREATE INDEX "ModelQuestionPaper_userId_status_idx" ON "ModelQuestionPaper"("userId", "status");

CREATE UNIQUE INDEX "ModelPaperSection_paperId_sectionKey_key" ON "ModelPaperSection"("paperId", "sectionKey");
CREATE INDEX "ModelPaperSection_paperId_idx_idx" ON "ModelPaperSection"("paperId", "idx");

CREATE INDEX "ModelPaperQuestion_paperId_idx_idx" ON "ModelPaperQuestion"("paperId", "idx");
CREATE INDEX "ModelPaperQuestion_paperId_sectionKey_idx" ON "ModelPaperQuestion"("paperId", "sectionKey");

CREATE INDEX "ModelPaperAttempt_paperId_userId_idx" ON "ModelPaperAttempt"("paperId", "userId");
CREATE INDEX "ModelPaperAttempt_userId_finishedAt_idx" ON "ModelPaperAttempt"("userId", "finishedAt");

--
