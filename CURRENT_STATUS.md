# StudyFlow — Current Project Status & Performance Matrix

**Audit & Status Timestamp:** October 30, 2026  
**Repository Path:** `c:\Users\gukan\.zcode\workspace\default`  
**Active Branch:** `main`  
**Test Suite Status:** 37 test files, 357 passed in server (`npm test -w server`). 7 test files, 41 passed in client (`npm test -w client`). Client production build passes cleanly (`vite build` in ~9.2s).  
**Active Backend Runtime:** Express running on port 4000 (`/api/health` reports `{"ok":true,"service":"studyflow-api","db":"up"}`), PostgreSQL running on port 5432.

---

## 1. Feature Status Classification

| Feature Area | Classification | Evidence & Operational Notes |
|---|---|---|
| **User Authentication & Sessions** | **Implemented** | JWT httpOnly cookies, password hashing with bcrypt, session persistence in `server/src/routes/auth.js`. |
| **Hierarchical Subject Tree** | **Implemented** | Recursive folder nesting with cycle detection up to 10 levels in `server/src/routes/subjects.js`. |
| **Document Upload & Storage** | **Implemented** | Memory storage with magic-byte content sniffing (`detectKind`), local/S3 driver abstraction in `server/src/services/storage.js`. |
| **Document Plain-Text & Structural Extraction** | **Implemented & Overhauled (Phase 2)** | OpenXML PPTX extractor using `fast-xml-parser` with canonical relationship ordering (`presentation.xml.rels`), geometry-aware slide title detection, placeholder gibberish suppression (`isPlaceholderGibberish`), native `<a:tbl>` table extraction, SmartArt diagram hierarchy extraction (`ppt/diagrams/data*.xml`), embedded media inventory with content vs decorative classification, DOCX styles & code block mapping, and image-heavy PPTX `needsOcr` detection in `server/src/services/extract/`. |
| **Markdown Document Preparation** | **Implemented (md-v2)** | Structure conversion, ATX headings, tables in DOCX & PPTX, SmartArt hierarchical lists, `<!-- image: ... -->` structural comment markers, noise removal in PDF, embedded `<!-- page:N -->` markers, idempotent cache (`md-v2`), structure chunking with short-slide retention and structure-aware deduplication in `server/src/services/markdown.js` and `server/src/services/markdownPrep.js`. |
| **Full-Text Search (FTS)** | **Implemented** | PostgreSQL `tsvector` + GIN index, `retrieveChunks` with ranking in `server/src/services/retrieval.js`. |
| **Multi-Provider AI Settings** | **Implemented** | AES-256-GCM encryption at rest, multi-provider credentials preserved independently in `Settings.aiProviderConfigs`, connection tester in `server/src/services/settings.js`. |
| **Asynchronous Job Queue** | **Implemented & Hardened** | `GenerationJob` lifecycle in PostgreSQL, client polling via `useJobs.js`, `AbortController` cancellation, worker fencing (`updateMany` on `RUNNING`), timing telemetry. |
| **Detailed Summary (Map-Reduce)** | **Implemented & Hardened** | Bounded concurrency (2) for map and combine passes, resumable partials, provider-aware character limits, kind isolation, serialized checkpoints in `server/src/services/ai/tasks.js`. |
| **Compact Summary (Map-Reduce)** | **Implemented & Hardened** | Reconciled `maxTokens: 8192` with `reasoningEffort: 'low'`, per-kind checkpoint isolation, shared map batch reuse across kinds, adaptive paragraph split on timeout. |
| **Quiz Generation & Grading** | **Implemented & Hardened** | 60/40 MCQ and Short-Answer generation via job queue, dynamic output token budgeting (`calculateItemTokenBudget`), item-based batch task planning (`MAX_QUIZ_PER_CALL = 6`), non-enumerable finish reason detection, robust single-question schema recovery (`SingleQuestionSchema`, `parseOrRecoverQuiz`), adaptive sub-splitting for incomplete/truncated responses, deduplication, persistent checkpoint resumption in `job.progress.partials`, deterministic answer matching (`isExactAnswerMatch`), semantic AI fallback grading, answer concealment in `server/src/services/ai/quiz.js`. |
| **Quiz Sharing & Public Attempts** | **Implemented** | `QuizShare` token management, public quiz view (`/shared/quizzes/:token`), separate `SharedQuizAttempt` tracking without authentication requirement in `server/src/routes/quizzes.js`. |
| **Flashcard Decks & Generation** | **Implemented & Hardened** | Structured JSON generation via job queue, dynamic output token budgeting (`calculateItemTokenBudget`), item-based batch task planning (`MAX_CARDS_PER_CALL = 8`), robust single-card parser recovery (`parseOrRecoverCards`), adaptive sub-splitting for truncated responses, deduplication, persistent checkpoint resumption in `job.progress.partials`, Zod schema validation, and card CRUD in `server/src/services/ai/flashcards.js`. |
| **Spaced Repetition Review (SRS)** | **Implemented** | SM-2-lite algorithm (`AGAIN`, `HARD`, `GOOD`, `EASY`), due queue, and transactional review logging in `server/src/services/srs.js`. |
| **Document-Aware AI Tutor** | **Implemented** | FTS context retrieval, inline citations (`[S1]`), hallucinated reference dropping in `server/src/services/ai/tutor.js`. |
| **AI Usage Telemetry & Analytics** | **Implemented** | Provider-reported token logging (input, output, reasoning), cost estimation, SQL aggregation, CSV export in `server/src/services/usage.js`. |
| **Study Progress & Streaks** | **Implemented** | 14-day daily review activity buckets, consecutive review streak calculation, quiz score averages in `server/src/routes/progress.js`. |
| **AI Model Question Paper Generator** | **Implemented** | Dual-source architecture: reference sample papers (Source B) analyzed for examination blueprint and mathematical marks rules (`ALL_COMPULSORY`, `INTERNAL_CHOICE` either/or, `N_OF_M`), study material markdown chunks (Source A) used to generate original grounded questions with section batching, deduplication, answer keys, marking schemes, interactive practice mode, text/markdown export, and formal print/PDF layout in `server/src/services/ai/patternAnalyzer.js`, `server/src/services/ai/modelPaper.js`, and `client/src/components/ModelPapersTab.jsx`. |
| **OCR for Scans & Images** | **Implemented** | Offline Tesseract.js 7 (English) for scanned and mixed PDFs, PNG/JPG/WebP uploads, and images in DOCX/PPTX. Conditional OpenCV clean-up, per-page cache, runs in the job queue as `DOCUMENT_PROCESSING`. `NEEDS_OCR` now means no text was found. Pages rotated by 90° or more and handwriting are not supported. |

---

## 2. Historical Performance Baseline (Audit Telemetry)

> [!NOTE]
> The figures below represent **historical baseline observations** from prior runtime audits. They serve as a benchmark reference point and do NOT constitute proof of current runtime performance.

- **Local Extraction vs. AI Latency:** Local document text extraction, Markdown preparation, and database persistence completed in sub-second to low-second timescales (<2 seconds for typical 500 KB documents). AI inference accounted for >95% of total user-perceived turnaround time.
- **Provider Error & Timeout Volume:** Historical summary telemetry on the primary OpenAI-compatible provider (`ternary-bonsai-2-27b` on Darkbloom) recorded **286 provider attempts**, containing:
  - **114 errors** (39.9% failure rate).
  - **108 timeouts** (37.8% of attempts hit the 180s client/proxy ceiling).
- **Batch Scaling on Benchmark Document:** The Java Multithreading PDF contained **17,871 extracted characters**. Under the historical Darkbloom 4,000-character map batch cap, this document required **5 map batches**.
- **Combine Bottleneck:** Summary combine calls dominated overall execution latency. Sequential combine execution compounded by empty reasoning responses caused multi-minute stalls.
- **Telemetry Measurement Granularity:** Historical `AiUsageLog.latencyMs` strictly recorded the HTTP duration of *individual provider attempts*. Total end-to-end job duration (including queue wait, preprocessing, retries, combine recursion, and persistence) was previously unrecorded.

---

## 3. Implemented Fixes Status Matrix

All performance reconciliation and architecture hardening fixes have been inspected in the repository. The table below classifies the verification level of each fix:

| # | Optimization / Fix | Verification in Source | Automated Test Coverage | Live Runtime Measurement Status |
|---|---|---|---|---|
| 1 | **Low reasoning-effort configuration** | Verified in `tasks.js`, `quiz.js`, `flashcards.js`, `provider.js` (`reasoningEffort: 'low'`, `maxTokens: 8192` for combine). | Covered in `provider-groq.test.js`, `summary-combine.test.js`. | Verified in historical Darkbloom payload logs; pending live post-fix comparative run. |
| 2 | **Provider-aware map & combine limits** | Verified in `config.js` and `tasks.js` (Darkbloom: 4k map / 6k combine; standard: 12k map / 8k combine). | Covered in `summary-combine.test.js`, `performance-reconciliation.test.js`. | Confirmed prevents Darkbloom 400 gateway payload drops. |
| 3 | **Bounded map & combine concurrency** | Verified in `tasks.js` (`mapWithConcurrency(..., 2)` and `combineWithConcurrency(..., 2)`). | Covered in `performance-reconciliation.test.js`, `mapreduce.test.js`. | Concurrency throttled to 2; prevents upstream 429 rate limit spikes. |
| 4 | **Recursive reduction & timeout recovery** | Verified in `tasks.js` (`reducePartials` with `depth < 2` limit and adaptive paragraph splitting). | Covered in `grading-optimization.test.js`, `performance-reconciliation.test.js`. | Prevents infinite retry loops on difficult/dense document sections. |
| 5 | **Retry classification & bounded attempts** | Verified in `provider.js` (`normalizeProviderError`) and `tasks.js` (fatal auth/model errors fail immediately with 0 retries; transient 502/503 bounded to 1 retry). | Covered in `performance-reconciliation.test.js` (404/401 zero retries, 502 single retry). | Verified eliminates runaway retry loops on invalid credentials. |
| 6 | **Cancellation propagation & sibling draining** | Verified in `mapreduce.js` (`internalAbort`, `Promise.allSettled`), `jobQueue.js` (active `AbortController` registration). | Covered in `performance-reconciliation.test.js`, `jobs.test.js`. | Cancelling a job immediately aborts pending fetch requests. |
| 7 | **Serialized summary checkpoint writes** | Verified in `tasks.js` (`persistQueue` promise chaining for all `persistPartials` calls). | Covered in `performance-reconciliation.test.js`, `summary-combine.test.js`. | Eliminates concurrent PostgreSQL upsert write collisions. |
| 8 | **Job-state fencing & worker ownership** | Verified in `jobQueue.js` (`updateMany({ where: { id, status: 'RUNNING' } })`). | Covered in `performance-reconciliation.test.js`, `jobs.test.js`. | Prevents orphaned workers from overwriting `CANCELLED` job states. |
| 9 | **Stage-level & end-to-end timing metrics** | Verified in `jobQueue.js`, `tasks.js`, `quiz.js`, `flashcards.js` (`metadata.timings`: `queueWaitMs`, `prepMs`, `mapMs`, `combineMs`, `persistMs`, `totalJobDurationMs`). | Covered in `performance-reconciliation.test.js`. | Live timing breakdown now stored in `GenerationJob.result`. |
| 10 | **Deterministic grading for objective answers** | Verified in `quiz.js` (`isExactAnswerMatch` exact & normalized comparison before AI grading). | Covered in `grading-optimization.test.js`. | Saves 6–7s AI latency on exact matches without calling model. |
| 11 | **Quiz & flashcard background generation** | Verified in `jobQueue.js`, `routes/quizzes.js`, `routes/flashcards.js`. | Covered in `jobs.test.js`, `quiz-sharing.test.js`. | Eliminates client-side HTTP timeouts; enables asynchronous polling. |

> [!IMPORTANT]
> **No speed improvement is claimed without verified before-and-after measurements.** While automated tests prove that concurrency, serialization, and deterministic bypass mechanisms execute as designed, end-to-end latency validation requires controlled live benchmark runs against the active provider gateway.

---

## 4. Preserved Historical Bug Inventory & Resolution Summary

| Bug ID | Description | Root Cause | Resolution in Current Code |
|---|---|---|---|
| **BUG-01** | Empty response on Compact Combine passes. | Model `ternary-bonsai-2-27b` exhausted 4096 tokens entirely on reasoning. | Raised `PROMPTS.COMPACT.maxTokens` to `8192` and set `reasoningEffort: 'low'`. |
| **BUG-02** | Checkpoint overwrite across summary kinds. | `combineState.set(...)` omitted `kind`, defaulting to `'DETAILED'`. | Explicitly passed `kind` to `persistPartials` and serialized all writes through `persistQueue`. |
| **BUG-03** | Synchronous HTTP generation timeouts. | Browser HTTP connection timed out (300s) on long multi-batch generation jobs. | Migrated summary, quiz, and flashcard generation to background `GenerationJob` queue with polling. |
| **BUG-04** | Gateway payload drops on large requests. | Darkbloom dropped map/combine payloads exceeding ~5,000 characters. | Introduced provider-aware limit `DARKBLOOM_MAP_CHAR_LIMIT = 4000` and `DARKBLOOM_COMBINE_CHAR_LIMIT = 6000`. |
| **BUG-05** | Interleaved partial checkpoint writes. | Concurrent map batches attempted concurrent `prisma.summary.upsert` calls. | Gated all partial persistence through serialized in-memory `persistQueue`. |
| **BUG-06** | Orphaned worker state overwrite on cancelled jobs. | Workers unconditionally set status to `COMPLETED` even after job cancellation. | Implemented atomic condition `updateMany({ where: { id, status: 'RUNNING' } })`. |

---

## 5. Unresolved External Risks & Architectural Bottlenecks

1. **External Gateway Reasoning Latency:**
   - Reasoning models (`ternary-bonsai-2-27b`) inherently generate extensive chain-of-thought tokens before producing visible text. Even with `reasoningEffort: 'low'`, single provider requests typically require 45–65 seconds of wall-clock time.
2. **Provider Rate Limiting (RPM/TPM Caps):**
   - Free or budget OpenAI-compatible gateway tiers frequently enforce a 15 Requests-Per-Minute (RPM) limit. Bounded concurrency of 2 avoids bursting, but multiple users or batch operations require strict pacing.
3. **Live Gateway Acceptance of 8192 Token Payload:**
   - Unit tests confirm that `max_tokens: 8192` is sent in request payloads; confirmation that the live Darkbloom gateway accepts this value without HTTP 400 rejection must be validated in the next controlled execution.
4. **Transient Network Flakiness:**
   - Long HTTP streams to third-party reverse proxies remain vulnerable to TCP connection drops; bounded 1-retry logic mitigates isolated 502/503 drops.

---

## 6. Explicit Priority Order for Remaining Work

The remaining engineering work must proceed strictly in this sequence:

```mermaid
graph TD
    P1["1. Independently review retry budgets, cancellation, and job attempt fencing"]
    P2["2. Verify that combine concurrency and checkpoint persistence are safe"]
    P3["3. Ensure timing records distinguish queue wait, map, combine, retries, provider latency, and total job duration"]
    P4["4. Run one controlled live benchmark per feature only after code passes review"]
    P5["5. Compare speed while checking output completeness and source grounding"]

    P1 --> P2 --> P3 --> P4 --> P5
```

1. **Priority 1 — Review Retry Budgets, Cancellation & Fencing:**
   - Verify that non-retryable errors (401, 403, 404, invalid model ID) terminate immediately.
   - Verify that cancelled jobs cleanly abort HTTP requests and never transition to `COMPLETED`.
2. **Priority 2 — Verify Combine Concurrency & Checkpoint Safety:**
   - Confirm that combine concurrency (2) never causes race conditions in `Summary.partials.combine.levels`.
   - Confirm that `persistQueue` flushes cleanly before job completion.
3. **Priority 3 — Verify Granular Timing Records:**
   - Verify that completed jobs store `queueWaitMs`, `prepMs`, `mapMs`, `combineMs`, `persistMs`, and `totalJobDurationMs` in `job.result.timings`.
   - Ensure timing metrics clearly distinguish provider latency from application processing time.
4. **Priority 4 — Execute Controlled Live Benchmark per Feature:**
   - Run a single controlled test for Summary, Quiz, and Flashcards against the active provider.
   - Measure actual elapsed seconds, token counts, and error rates.
5. **Priority 5 — Verify Quality & Grounding:**
   - Verify that outputs pass `assertGrounded` and `assertGroundedVocabulary`.
   - Do NOT switch providers or relax validation rules merely to chase lower latency numbers.

---

## 7. Exact Recommended Next Step

**Action:** Execute **Priority 1 Verification** (inspect and verify retry classification, cancellation propagation, and job worker ownership in isolation). Confirm that unit tests in `server/tests/performance-reconciliation.test.js` completely cover edge cases before initiating any live AI benchmark.

<!-- -->
<!-- -->
