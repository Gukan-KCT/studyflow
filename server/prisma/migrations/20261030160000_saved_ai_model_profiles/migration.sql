-- Saved AI Model Profiles and Global Active Model Selection
-- Preserves all existing provider settings and credentials.

-- CreateTable
CREATE TABLE "AiModelProfile" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "baseUrl" TEXT,
    "apiKeyEncrypted" TEXT,
    "apiKeyHint" TEXT,
    "connectionType" TEXT NOT NULL DEFAULT 'cloud',
    "contextLimit" INTEGER,
    "outputLimit" INTEGER,
    "reasoningEffort" TEXT,
    "isReasoning" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'NOT_TESTED',
    "lastTestedAt" TIMESTAMP(3),
    "lastTestError" TEXT,
    "lastLatencyMs" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiModelProfile_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "AiModelProfile" ADD CONSTRAINT "AiModelProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "AiModelProfile_userId_isActive_idx" ON "AiModelProfile"("userId", "isActive");
CREATE INDEX "AiModelProfile_userId_createdAt_idx" ON "AiModelProfile"("userId", "createdAt");

-- AddColumn to Settings
ALTER TABLE "Settings" ADD COLUMN "activeModelProfileId" UUID;

--
