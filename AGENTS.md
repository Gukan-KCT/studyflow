# StudyFlow — Agent Development Guidelines & Rules

This document establishes the permanent operational rules and principles for AI coding agents and human developers working in the StudyFlow codebase.

---

## 1. Core Operating Principles

1. **Inspect Before Modifying:**
   - Always read and analyze the affected files, imports, callers, and test suites before writing or modifying code.
   - Do not assume prior reports are still accurate without verifying the active repository state.

2. **Preserve Existing Study Data & Progress:**
   - Existing documents, summaries, flashcards, review logs, quizzes, quiz attempts, and user configurations must never be destroyed, reset, or overwritten.
   - Never run database resets (`prisma migrate reset`), truncate tables, or execute destructive schema drops without explicit, written user approval.

3. **Zero Credential Exposure:**
   - API keys, passwords, JWT secrets, encryption master keys, and private tokens must never appear in logs, error payloads, API responses, frontend JavaScript, or browser storage.
   - Always use the encryption module (`server/src/services/crypto.js`) to store secrets encrypted at rest (AES-256-GCM). Only masked hints (`…xxxx`) may be sent to the client.
   - Never print or reveal secrets during console logging or diagnostic scripts. Use `scripts/_redact.mjs` patterns for any diagnostics.

4. **Never Save Ungrounded Output:**
   - Study material must be grounded strictly in uploaded documents.
   - Enforce phrasing checks (`assertGrounded`) to prevent saving model replies that claim "no content was provided".
   - Enforce vocabulary checks (`assertGroundedVocabulary`) to ensure summaries contain distinctive technical terms from the source document.
   - Drop hallucinated citations in tutor conversations if they do not map to real retrieved chunk IDs.

5. **Avoid Duplicate Generation & Unnecessary API Calls:**
   - Long documents are summarized via map-reduce. Completed intermediate batches and combine levels are persisted to PostgreSQL (`Summary.partials`).
   - Never regenerate completed batches on failure or retry. Always inspect existing checkpoints first and resume only the unfinished stage.
   - Map batches are interchangeable between `COMPACT` and `DETAILED` summaries; reuse section batches across kinds when signatures match.

6. **Reasoning Models (Darkbloom / Thinking Providers):**
   - When using reasoning/thinking models (e.g., `ternary-bonsai-2-27b`), ensure the output token allowance is at least 8192 for combine passes.
   - Low token allowances (such as 4096) can be 100% consumed by internal reasoning tokens, resulting in empty visible output and failed generations.
   - Maintain `reasoning_effort="low"` for combine operations unless explicitly instructed otherwise.

7. **Rate Limits & Transient Failures:**
   - Respect provider rate limits (429) using the `Retry-After` header via `callWithPacing`.
   - Never spam providers with tight retry loops. Retry only transient errors (network drops, fast 502/503) and cap retries at bounded limits.
   - Fail fast on permanent errors (auth failures, quota exhaustion, unknown model IDs).

8. **Targeted Verification & Real Behavior:**
   - Run relevant unit tests (`npm test -w server`) before declaring work complete.
   - Do not claim success until generated content has been validated, persisted to the database, and verified to survive a page refresh.
   - Distinguish model latency, backend execution time, and frontend network transfer in all diagnostic reporting.

---

## 2. Architecture & Pipeline Rules

### Document Preparation
- All study features must prefer structure-aware Markdown chunks (`DocumentChunk.source = 'markdown'`) created by `markdownPrep.js`.
- Legacy plain-text chunks (`DocumentChunk.source = 'legacy'`) exist solely as fallback.
- The Markdown conversion is idempotent: cache hits check `DocumentMarkdown` by file SHA-256 `contentHash` and `CONVERTER_VERSION` (`md-v1`). If conversion logic changes, increment `CONVERTER_VERSION`.
- Scanned PDFs with no extractable text must be marked `NEEDS_OCR` honestly; do not fake successful text extraction.

### Summary Map-Reduce & Checkpointing
- When documents exceed `DIRECT_CHAR_LIMIT` (14,000 characters), execute the map-reduce pipeline in `server/src/services/ai/tasks.js`.
- Map batches must be sized using `effectiveMapCharLimit` (4,000 characters for Darkbloom; 12,000 for standard endpoints).
- When persisting partial checkpoints via `persistPartials(documentId, userId, state, kind)`, **always pass the `kind` parameter explicitly** (`COMPACT` or `DETAILED`) to prevent overwriting sibling summary partials.
- Combine passes must use `combineState.get/set` to record intermediate passes under `state.combine.levels[level][idx]`.

### Spaced Repetition (SRS)
- Flashcards use the SM-2-lite algorithm (`server/src/services/srs.js`).
- Ratings: `AGAIN` (resets repetitions and interval, 10m relearn delay), `HARD` (1.2x interval), `GOOD` (advances by ease), `EASY` (advances by ease * 1.3).
- Every card rating must create a record in `ReviewLog` within the same transaction as the `Flashcard` update.

### Auto-Grading & Security
- Quiz answer keys (`correctIndex` and `referenceAnswer`) must be stripped from pre-submission API responses via `publicQuestion`.
- Multiple-choice questions are graded deterministically server-side. Short-answer questions are graded via AI semantic comparison (`gradeShortAnswer`).

---

## 3. High-Risk Operations Requiring Explicit User Approval

Do NOT execute the following without explicit user permission:
1. Running database resets, drops, or truncation commands (`prisma migrate reset`, `DROP TABLE`, `DELETE FROM ...`).
2. Overwriting or deleting existing files in `server/storage/docs/`.
3. Switching the active AI provider or replacing saved API keys in `Settings`.
4. Launching unconstrained background benchmarks or expensive batch generation runs.
5. Modifying core database schema migrations that alter column nullability or foreign key constraints.

<!-- -->
<!-- -->
