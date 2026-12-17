# StudyFlow — Project Architecture & Implementation Context

**Last Verified:** October 27, 2026  
**Audited Starting Commit:** `f6ddf95`  
**Target Audience:** AI Engineering Agents & Core Contributors

---

## 1. Product & Architecture Overview

StudyFlow is a personal, RemNote-inspired AI study platform. It allows users to upload course materials and documents to create and manage:
- Resumable compact and detailed study summaries via background generation jobs.
- Flashcards with spaced-repetition scheduling (SM-2-lite).
- Auto-graded quizzes (multiple-choice and short-answer) with shareable quiz links.
- Document-grounded AI tutor chat with page citations.
- Full-text searchable library and hierarchical subject folders.
- Spaced review streaks, quiz progress analytics, and AI token/cost telemetry.

### Technology Stack Matrix

| Area | Component | Implementation Details | Verified Status |
|---|---|---|---|
| **Frontend Framework** | React 19.0.0 | Single-page application using Vite 6.2.0 / 6.4.5 | Fact (from package.json) |
| **Styling** | Tailwind CSS 4.0.9 | `@tailwindcss/vite` plugin, dark/light utility classes | Fact |
| **Client State / Cache** | TanStack React Query 5.66.0 | Handles server state, query invalidation, refetching | Fact |
| **Client Routing** | React Router DOM 7.3.0 | Declarative routes with `RequireAuth` protection and public shared quiz route | Fact |
| **Icons & Document UI** | Lucide React, PDF.js | `lucide-react` 0.487.0, `pdfjs-dist` 5.4.149 | Fact |
| **Backend Runtime** | Node.js (ESM) | `type: module`, Express 4.21.2 | Fact |
| **Database & ORM** | PostgreSQL 17, Prisma 6.5.0 | Embedded Postgres for local dev, raw FTS SQL migration | Fact |
| **Schema Validation** | Zod 3.24.2 | Validates API inputs, env config, and AI outputs | Fact |
| **Security & Auth** | JWT, Bcryptjs, AES-256-GCM | `jsonwebtoken` 9.0.2, `bcryptjs` 3.0.2, native `crypto` | Fact |
| **File Extraction** | PDF.js, Mammoth, Fflate | `pdfjs-dist` (PDF), `mammoth` (DOCX), `fflate` (PPTX) | Fact |
| **AI Client SDKs** | `@google/genai` 2.31.0 | Official SDK for Gemini; fetch for OpenAI-compat/Groq/Anthropic | Fact |
| **Testing Engine** | Vitest 3.0.8 / 3.2.7 | 21 test files, 205 pure unit/integration/regression tests | Fact (205/205 passing) |

---

## 2. Directory & Source-File Map

### Server Source Files (`server/src/`)

| File Path | Primary Responsibilities & Key Exports |
|---|---|
| `app.js` | `createApp()`: Configures Helmet, CORS, Cookie-Parser, rate limiters, mounts all routers, attaches 404 and global error handlers. |
| `config.js` | `config`: Zod-validated environment config. Loads `.env` via `process.loadEnvFile`. Generates ephemeral secrets in non-prod if keys are missing. |
| `errors.js` | `AppError`, `badRequest()`, `unauthorized()`, `notFound()`, `forbidden()`, `conflict()`, `unprocessable()`, `payloadTooLarge()`, `badGateway()`. |
| `index.js` | Process entrypoint: waits for database readiness (`waitForDatabase()`), reconciles interrupted jobs on startup (`reconcileOnStartup()`), starts HTTP server on `PORT`, handles graceful `SIGINT`/`SIGTERM`. |
| `logger.js` | `logger`: Structured JSON logging to console (`info`, `warn`, `error`). |
| `lib/prisma.js` | `prisma`: PrismaClient singleton. `waitForDatabase()`: Polls PostgreSQL connection on startup with exponential backoff. |
| `middleware/auth.js` | `attachUser`: Reads `sf_session` cookie and verifies JWT; `requireAuth`: Gates authenticated routes; `issueSessionToken`: Signs 7-day JWT. |
| `middleware/error.js` | `errorHandler`: Normalizes Zod validation errors, Prisma constraint errors, and `AiProviderError` (preserves `kind` and `stage`). |
| `middleware/rateLimit.js` | Express rate-limit configurations: `globalLimiter` (300/min), `authLimiter` (20/15min), `aiLimiter` (60/15min), `uploadLimiter` (30/hr). |
| `routes/auth.js` | `/api/auth`: Register, login (sets httpOnly cookie), logout, me, and change password. |
| `routes/chat.js` | `/api/chat`: List chat sessions, retrieve messages, delete session, and send message (`POST /messages`) with grounded tutor answers. |
| `routes/decks.js` | `/api/decks`, `/api/cards`, `/api/review`: Deck CRUD, card CRUD, AI flashcard generation enqueue, due review queue (`/review/queue`), card rating (`/review/answer`). |
| `routes/documents.js` | `/api/documents`: Upload with magic-byte sniffing, list documents, get document text, edit title/subject, delete, reprocess, file stream, and Markdown preparation (`prepare-markdown`). |
| `routes/health.js` | `/health`, `/api/health`: Health probe returning `{ ok: true, service: 'studyflow-api', db: 'up', time }`. |
| `routes/jobs.js` | `/api/jobs`: List generation jobs (`activeOnly` filter), get job status/progress/timing (`/jobs/:id`), and cancel job (`POST /jobs/:id/cancel`). |
| `routes/progress.js` | `/api/progress/overview`: Aggregates 14-day study activity, consecutive review streak, total documents, and average quiz scores. |
| `routes/quizzes.js` | `/api/quizzes`, `/api/attempts`: List quizzes, get quiz (strips answers), enqueue quiz generation, delete quiz, start attempt, submit attempt with auto-grading, create share link (`/quizzes/:id/share`), take shared quiz (`/quizzes/shared/:token`), and submit shared attempt (`/quizzes/shared/:token/attempt`). |
| `routes/settings.js` | `/api/settings/ai`: Get settings (masked key hints), update settings (preserves per-provider configs in `aiProviderConfigs`), and connection test (`/test`). |
| `routes/subjects.js` | `/api/subjects`: Subject hierarchy CRUD with loop/cycle detection up to 10 levels. |
| `routes/summaries.js` | `/api/documents/:id/summaries`: List summaries (exposes resume progress for interrupted runs) and enqueue summary generation (`/generate`). |
| `routes/usage.js` | `/api/usage`: SQL-aggregated usage overview (`/overview`), daily trends (`/daily`), dimension breakdown (`/breakdown`), paginated attempt history (`/history`), and CSV export (`/export.csv`). |
| `routes/samplePapers.js` | `/api/documents/:id/sample-papers`: Upload sample reference papers, list, preview extracted text, delete, and analyze examination pattern (`POST /documents/:id/sample-papers/analyze`). |
| `routes/modelPapers.js` | `/api/documents/:id/model-papers`, `/api/model-papers/:id`: Blueprint management (list, update, approve), model question paper generation enqueue, paper detail with sections and questions, Markdown/text export (`/export`), and practice attempt submission (`/attempts`). |
| `services/ai/patternAnalyzer.js` | `analyzeSamplePaperPattern()`, `validateAndReconcileBlueprint()`: Deterministic mathematical marks reconciliation across choice rules (`ALL_COMPULSORY`, `INTERNAL_CHOICE`, `N_OF_M`), Zod schema validation, and AI pattern extraction from reference papers. |
| `services/ai/modelPaper.js` | `generateModelPaper()`, `parseOrRecoverPaperQuestions()`, `deduplicatePaperQuestions()`: Section-by-section generator grounded in study material markdown chunks, batched question generation (`MAX_QUESTIONS_PER_CALL = 5`), bracket recovery, deduplication, answer keys, and marking scheme rubrics. |
| `services/jobQueue.js` | Background generation worker queue: bounded concurrency (2), atomic reservation, progress throttling (400ms / stage change), cancel propagation via AbortController, fenced status transitions (`updateMany` with `status: 'RUNNING'`), startup reconciliation, and stage timing metrics in `progress.timing`. |
| `services/storage.js` | Pluggable file storage (`local` disk or `s3`). `storage.put()`, `storage.get()`, `storage.delete()`, `generateStorageKey()`. Path traversal protected. |
| `services/crypto.js` | `encryptSecret()`, `decryptSecret()`: AES-256-GCM encryption at rest using `APP_ENCRYPTION_KEY`. `secretHint()`: Returns masked string (`…xxxx`). |
| `services/chunker.js` | `chunkText()`: Legacy plain-text chunking with page range assignment. |
| `services/retrieval.js` | `retrieveChunks()`: Full-text search over `DocumentChunk.search_vector` using `websearch_to_tsquery` and `ts_rank`. Falls back to initial chunks if query is empty. |
| `services/srs.js` | `scheduleCard()`: SM-2-lite spaced repetition algorithm calculating `ease`, `intervalDays`, `repetitions`, and `dueAt`. |
| `services/usage.js` | `trackUsage()`, `extractUsage()`, `newOperationId()`, `newRequestId()`: Logs every provider attempt to `AiUsageLog`. Never breaks on failure. |
| `services/documentSource.js` | `loadDocumentSource()`: Loads document + chunks with distinct per-stage errors (`NEEDS_OCR`, processing, missing chunks). `assertGrounded()`, `assertGroundedVocabulary()`. |
| `services/markdown.js` | Format converters: `convertPdf`, `convertDocx` (with style map and code blocks), `convertPptx` (OpenXML PresentationML parser with canonical relationships, geometry-based title detection, placeholder gibberish suppression, table pipe conversion, SmartArt diagram trees, content image cataloging), `convertTxt`. `chunkMarkdown`: Heading-aware structure chunking with short-slide retention, structure-aware deduplication, and page carry-forward (`CONVERTER_VERSION = 'md-v2'`). |
| `services/markdownPrep.js` | `prepareDocumentMarkdown()`: Idempotent orchestrator. Reuses cached `DocumentMarkdown` row matching SHA-256 hash and version (`md-v2`). Atomically saves markdown chunks. |
| `services/ai/config.js` | `AI_PROVIDERS`, `PROVIDER_DEFAULT_BASE_URLS`, `effectiveMapCharLimit()` (4k for Darkbloom, 12k default), `effectiveCombineCharLimit()` (6k for Darkbloom, 8k default), `providerTokenCeiling()`, `isReasoningModel()`, `calculateItemTokenBudget()`, `resolveAiConfig()`. |
| `services/ai/pricing.js` | `estimateCostUsd()`: Estimates request cost based on provider token counts and cached token rates. |
| `services/ai/provider.js` | `chatCompletion()`: Unified provider adapter with AbortController signal propagation, strict fail-fast error classification (400/401/403/404 are non-transient), bounded retry for fast 502/503s, scrubbed secrets, non-enumerable `finishReason` attachment for truncation detection, and double-deadline timeout. |
| `services/ai/mapreduce.js` | `buildBatches()`, `batchSignature()`, `callWithPacing()`, `mapWithConcurrency()` (bounded parallel batches with immediate sibling worker abort and `Promise.allSettled` draining). |
| `services/ai/tasks.js` | `generateSummary()`: Coordinates direct vs map-reduce summaries, cross-kind section reuse, map batch execution, combine recursion (`reducePartials` with concurrency 2), adaptive sub-splitting, serialized checkpoint persistence (`persistQueue`), and detailed stage timing. |
| `services/ai/flashcards.js` | `generateFlashcards()`: Generates structured flashcards via JSON mode, calculates item-based token budgets (`calculateItemTokenBudget`), plans batches bounded by `MAX_CARDS_PER_CALL = 8`, rescues valid cards via `parseOrRecoverCards`, adaptively sub-splits truncated batches, deduplicates, persists and resumes checkpoints in `job.progress.partials`, and records timing. |
| `services/ai/quiz.js` | `generateQuiz()`: Generates MCQ and Short-Answer questions via `SingleQuestionSchema` / `GeneratedQuizSchema`, calculates item-based token budgets, plans batches bounded by `MAX_QUIZ_PER_CALL = 6`, rescues valid questions via `parseOrRecoverQuiz`, adaptively sub-splits truncated batches, deduplicates, persists and resumes checkpoints in `job.progress.partials`, and records timing. `gradeShortAnswer()`: AI grading with deterministic answer fallback (`isExactAnswerMatch`). |
| `services/ai/tutor.js` | `tutorAnswer()`: Answers questions strictly from FTS-retrieved chunks. Enforces inline citations (`[S1]`, `[S2]`) and drops ungrounded references. |

### Client Source Files (`client/src/`)

| File Path | Role & Components |
|---|---|
| `main.jsx` | React DOM root mounting `App` inside TanStack `QueryClientProvider` and `BrowserRouter`. |
| `App.jsx` | App shell, `AuthProvider`, public `/login` and `/quiz/share/:token` routes, protected routes (`/`, `/library`, `/library/:id`, `/review`, `/progress`, `/usage`, `/settings`). |
| `api.js` | `api.get()`, `api.post()`, `api.put()`, `api.patch()`, `api.delete()`, `fetchFile()`. Handles CSRF, `same-origin` credentials, timeout aborts, and `ApiError`. |
| `auth.jsx` | React context providing `user`, `status`, `login()`, `register()`, and `logout()`. |
| `lib/useJobs.js` | Custom hooks (`useActiveJobs`, `useDocumentJobs`) tracking active generation jobs with polling and query invalidation. |
| `pages/Dashboard.jsx` | User greeting, quick jump cards to Library, Review, and Progress. |
| `pages/Library.jsx` | Document grid/list, subject filter sidebar, upload modal trigger, document status badges. |
| `pages/DocumentPage.jsx` | Comprehensive document view with tabs: Extracted Text / PDF Viewer, Summaries, Flashcards, Quizzes, AI Tutor. |
| `pages/SharedQuizPage.jsx` | Standalone public quiz-taking interface for shared quizzes with anonymous display name entry, progress bar, timer, and score summary. |
| `pages/Review.jsx` | Interactive spaced repetition session: flip card, rate (`AGAIN`, `HARD`, `GOOD`, `EASY`), progress bar, session completion summary. |
| `pages/Progress.jsx` | 14-day study activity chart, consecutive review streak, total documents, quiz score statistics. |
| `pages/Settings.jsx` | AI provider selector, model picker (with Groq/Gemini suggestions), encrypted key input, base URL, server-side connection tester. |
| `pages/Usage.jsx` | AI analytics dashboard: token totals, success/error rates, daily volume, provider/model breakdown, request history, and CSV download. |
| `components/GenerationIndicator.jsx` | Global sticky banner showing active and recently completed background generation jobs across the app. |
| `components/SummariesTab.jsx` | Summary display with Markdown rendering, compact/detailed generate buttons, background job progress card with cancellation button. |
| `components/FlashcardsTab.jsx` | Deck viewer, card flip preview, manual card creator/editor, deck delete modal, and AI generation trigger via background job queue. |
| `components/QuizzesTab.jsx` | Quiz list, quiz runner (MCQ selector & text area), score reveal with feedback badges, question history, and share quiz modal. |
| `components/TutorTab.jsx` | Chat message thread, citation chips with page jump links, message input, and session management. |
| `components/PdfViewer.jsx` | Canvas-based PDF viewer rendering pages via `pdfjs-dist` with page navigation controls. |
| `components/MarkdownLite.jsx` | Lightweight, safe Markdown renderer converting headers, bold, italics, bullets, and code blocks to HTML elements. |
| `components/UploadModal.jsx` | Drag-and-drop file upload dialog with format guidance and subject folder assignment. |
| `components/ui.jsx` | Reusable UI components: `Button`, `Card`, `Badge`, `Modal`, `Input`, `Select`, `Textarea`, `ProgressBar`, `Spinner`, `EmptyState`, `ErrorState`. |
---

## 3. Database Models & Persistence Conventions

```mermaid
erDiagram
    User ||--o{ Document : owns
    User ||--o{ Subject : owns
    User ||--o{ Deck : owns
    User ||--o{ Quiz : owns
    User ||--o{ ChatSession : owns
    User ||--o{ AiUsageLog : generates
    User ||--o| Settings : configures
    User ||--o{ ReviewLog : records
    User ||--o{ QuizAttempt : submits
    User ||--o{ GenerationJob : enqueues
    User ||--o{ QuizShare : creates

    Subject ||--o{ Subject : "parent/child"
    Subject ||--o{ Document : categorizes

    Document ||--o| DocumentMarkdown : caches
    Document ||--o{ DocumentChunk : contains
    Document ||--o{ Summary : generates
    Document ||--o{ Deck : originates
    Document ||--o{ Quiz : originates
    Document ||--o{ ChatSession : contextualizes
    Document ||--o{ GenerationJob : targets

    Deck ||--o{ Flashcard : contains
    Flashcard ||--o{ ReviewLog : logs
    Quiz ||--o{ QuizQuestion : contains
    Quiz ||--o{ QuizAttempt : records
    Quiz ||--o{ QuizShare : shares
    QuizShare ||--o{ SharedQuizAttempt : records
    ChatSession ||--o{ ChatMessage : contains
```

### Persistence Conventions
1. **Full-Text Search Storage:** The `search_vector` column on `DocumentChunk` is maintained via raw PostgreSQL SQL in Prisma migrations (`GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED`).
2. **Resumable Summary State (`Summary.partials`):**
   ```json
   {
     "provider": "openai-compatible",
     "model": "ternary-bonsai-2-27b",
     "total": 5,
     "batches": {
       "0": { "sig": "md5_hash_1", "text": "Batch 1 summary..." },
       "1": { "sig": "md5_hash_2", "text": "Batch 2 summary..." }
     },
     "combine": {
       "sig": "combine_input_sig",
       "levels": {
         "0": {
           "0": { "sig": "group_sig_1", "text": "Level 0 Group 1 combined..." }
         }
       }
     }
   }
   ```
3. **Multi-Provider Configuration (`Settings.aiProviderConfigs`):**
   ```json
   {
     "groq": {
       "apiKeyEncrypted": "v1:iv:tag:cipher",
       "apiKeyHint": "…3456",
       "model": "llama-3.3-70b-versatile",
       "baseUrl": null
     },
     "openai-compatible": {
       "apiKeyEncrypted": "v1:iv:tag:cipher",
       "apiKeyHint": "…7890",
       "model": "ternary-bonsai-2-27b",
       "baseUrl": "https://api.darkbloom.dev/v1"
     }
   }
   ```

---

## 4. Document Processing & Markdown Pipeline

```mermaid
flowchart TD
    Upload["File Upload (POST /api/documents)"] --> Sniff["Magic-Byte Sniffing (detectKind)"]
    Sniff --> Storage["Persist File to Storage (UUID key)"]
    Storage --> DocRecord["Create Document record (status: PENDING)"]
    DocRecord --> ProcessDoc["queueDocumentProcessing()"]
    
    subgraph ExtractPass ["1. Legacy Text Extraction"]
        ProcessDoc --> Extract["extractDocument() (PDF / DOCX / PPTX / TXT)"]
        Extract --> CheckOCR{"Printable chars < 20?"}
        CheckOCR -- Yes --> MarkOCR["Update Document: status = NEEDS_OCR"]
        CheckOCR -- No --> SaveLegacy["Save DocumentChunk (source: 'legacy')\nUpdate Document: status = READY"]
    end

    SaveLegacy --> QueueMD["queueMarkdownPreparation()"]

    subgraph MarkdownPass ["2. Idempotent Markdown Preparation"]
        QueueMD --> HashCheck{"DocumentMarkdown cache exists\n(contentHash & 'md-v1')?"}
        HashCheck -- Cache Hit --> ReuseMD["Reuse existing cached Markdown"]
        HashCheck -- Cache Miss --> ConvertMD["convertToMarkdown()"]
        ConvertMD --> DetectNoise["PDF: Remove repeated headers/footers"]
        DetectNoise --> DetectHeadings["Detect headings & table structures"]
        DetectHeadings --> ChunkMD["chunkMarkdown() (ATX headings + page carry-forward)"]
        ChunkMD --> Tx["Prisma Transaction:\n1. Delete old markdown chunks\n2. Create DocumentChunk (source: 'markdown')\n3. Upsert DocumentMarkdown (status: READY)"]
    end
```

---

## 5. Summary Generation & Map-Reduce Architecture

When generating a summary (`POST /api/documents/:id/summaries/generate` or via `jobQueue`):
1. **Source Loading:** `loadDocumentSource` fetches chunks where `source = 'markdown'`. If none exist, falls back to `source = 'legacy'`.
2. **Direct Execution:** If document length $\le 14,000$ characters, executes a single `summarizeTexts` call.
3. **Map-Reduce Execution:** If document length $> 14,000$ characters:
   - Divides chunks into batches using `effectiveMapCharLimit` (4,000 characters for Darkbloom; 12,000 for standard endpoints).
   - Checks `Summary.partials` of the requested kind and its sibling kind. If a batch signature matches, the existing text is reused.
   - Unfinished batches run with bounded concurrency of 2 (`mapWithConcurrency`).
   - Each batch saves its checkpoint immediately to `Summary.partials.batches[i]` via serialized `persistQueue`.
4. **Combine (Reduce) Execution:**
   - `reducePartials` merges batches recursively under `effectiveCombineCharLimit` (6,000 chars for Darkbloom; 8,000 for standard endpoints).
   - Groups run with bounded concurrency of 2 (`combineWithConcurrency`).
   - Checks `state.combine.levels[level][idx]` to reuse intermediate combine groups.
   - If a group encounters a timeout or empty response, `splitGroup` adaptively cuts the text at paragraph boundaries and retries the halves (recursion depth bounded to 2).
   - Checkpoint persistence calls pass `kind` explicitly (`persistPartials(documentId, userId, state, kind)`) and are serialized through `persistQueue` to eliminate race conditions.
   - `assertGroundedVocabulary` ensures the summary contains distinctive source terms.
   - Saves final summary in `Summary.content` and sets `partials = null`.
5. **Cancellation & Lifecycle:**
   - If a job is cancelled or a fatal error occurs in any branch, `internalAbort` immediately signals all sibling workers, aborts in-flight HTTP requests via `AbortController`, and drains remaining queue items.

---

## 6. AI Providers & Operational Nuances

### Provider Details
1. **Darkbloom (`openai-compatible`):**
   - Base URL: `https://api.darkbloom.dev/v1`
   - Active Model: `ternary-bonsai-2-27b`
   - Map Batch Limit: Capped at 4,000 characters (`DARKBLOOM_MAP_CHAR_LIMIT`) because gateway drops large request payloads.
   - Combine Char Limit: 6,000 characters (down from 8,000) to keep token footprint well within provider limits.
   - Reasoning Token Allowance: Increased to 8192 for combine passes with `reasoningEffort: 'low'`, preventing internal reasoning from exhausting the entire token allocation.
2. **Google Gemini (`gemini`):**
   - Uses official `@google/genai` SDK.
   - Server-side only; API keys scrubbed from error logs via `normalizeGeminiError`.
   - Rate limit and high-demand overload (503) handled by fast-retry vs immediate-surface policy.
3. **Groq (`groq`):**
   - Targets official `https://api.groq.com/openai/v1` endpoint.
   - Dedicated model suggestion list in Settings.
4. **Anthropic (`anthropic`):**
   - Native `/v1/messages` endpoint. Requires `x-api-key` and `anthropic-version: 2023-06-01`.

---

## 7. Development & Deployment Procedures

### Local Development
```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Set JWT_SECRET and APP_ENCRYPTION_KEY (64 hex characters)

# 3. Run all services concurrently (embedded Postgres + API + Vite)
npm run dev

# Or run individual components:
npm run dev:db      # Starts embedded Postgres on port 5432 (data in .local-pg/data)
npm run migrate     # Applies Prisma migrations
npm run dev:server  # Starts Express server on port 4000
npm run dev:client  # Starts Vite frontend on port 5173
```

### Self-Hosted Deployment (Docker Compose)
```bash
docker compose up --build -d
# App accessible on port 8080 (served via nginx, proxying /api/ to server:4000)
```

---

## 8. Verified Facts vs. Historical Assumptions

| Item | Status | Verified Evidence |
|---|---|---|
| **205 Tests Passing** | **Verified Fact** | Ran `npm test -w server` on 2026-10-27: 21 test files passed, 205/205 tests passed in 6.54s. |
| **Reasoning Token Depletion & Low Effort Fix** | **Verified Fact** | Configured `reasoningEffort: 'low'` and `maxTokens: 8192` for combine passes across all reasoning workloads. Unit tests verify payload inclusion. |
| **`persistPartials` Explicit Kind & Serialized Persistence** | **Verified Fact** | `server/src/services/ai/tasks.js` explicitly passes `kind` to `persistPartials` and gates writes through `persistQueue`, eliminating write interleaving. |
| **Saved Map Checkpoints for Memory_Management** | **Verified Fact** | Database query confirmed document `db28249f-6079-4323-87a3-f037ea27e376` has 5/5 completed map batches saved in `Summary.partials`. |
| **Deterministic Grading Bypass** | **Verified Fact** | `server/src/services/ai/quiz.js` implements deterministic evaluation for exact/normalized answer keys, saving 6–7s AI latency on objective questions. |
| **Worker Ownership Fencing** | **Verified Fact** | `server/src/services/jobQueue.js` executes conditional state update (`updateMany({ where: { id, status: 'RUNNING' } })`), preventing orphaned completions. |
| **Darkbloom Endpoint 8192 max_tokens Acceptance** | **Unverified Live Assumption** | Code configured and verified in test mocks; needs live gateway verification during controlled execution to confirm provider accepts `max_tokens: 8192`. |


<!-- -->
<!-- -->
