-- CreateTable
CREATE TABLE "QuizShare" (
    "id" UUID NOT NULL,
    "quizId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "tokenHash" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuizShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SharedQuizAttempt" (
    "id" UUID NOT NULL,
    "shareId" UUID NOT NULL,
    "quizId" UUID NOT NULL,
    "participantName" TEXT,
    "status" "AttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "totalQuestions" INTEGER NOT NULL,
    "correctCount" INTEGER,
    "score" DOUBLE PRECISION,
    "answers" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SharedQuizAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QuizShare_token_key" ON "QuizShare"("token");

-- CreateIndex
CREATE INDEX "QuizShare_token_idx" ON "QuizShare"("token");

-- CreateIndex
CREATE INDEX "QuizShare_quizId_isActive_idx" ON "QuizShare"("quizId", "isActive");

-- CreateIndex
CREATE INDEX "QuizShare_userId_idx" ON "QuizShare"("userId");

-- CreateIndex
CREATE INDEX "SharedQuizAttempt_shareId_finishedAt_idx" ON "SharedQuizAttempt"("shareId", "finishedAt");

-- CreateIndex
CREATE INDEX "SharedQuizAttempt_quizId_finishedAt_idx" ON "SharedQuizAttempt"("quizId", "finishedAt");

-- AddForeignKey
ALTER TABLE "QuizShare" ADD CONSTRAINT "QuizShare_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizShare" ADD CONSTRAINT "QuizShare_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SharedQuizAttempt" ADD CONSTRAINT "SharedQuizAttempt_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "QuizShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SharedQuizAttempt" ADD CONSTRAINT "SharedQuizAttempt_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--
