# StudyFlow — Current Project Status & Bug Inventory

**Audit & Status Timestamp:** October 26, 2026  
**Repository Path:** `c:\Users\gukan\.zcode\workspace\default`  
**Active Branch:** `main`  
**Starting Commit:** `81cab35` (*AI response optimization: cross-kind section-summary reuse, bounded concurrency 2 for independent map batches, per-kind checkpoint persistence; mock differential 0.4s compact; 120/120 tests*)  
**Git Working Tree:** Clean (`nothing to commit, working tree clean`)

---

## 1. Feature Status Classification

| Feature Area | Classification | Evidence & Operational Notes |
|---|---|---|
| **User Authentication & Sessions** | **Implemented** | JWT httpOnly cookies, password hashing with bcrypt, session persistence verified in `server/src/routes/auth.js`. |
| **Hierarchical Subject Tree** | **Implemented** | Folder nesting with cycle detection up to 10 levels verified in `server/src/routes/subjects.js`. |
| **Document Upload & Storage** | **Implemented** | Memory storage with magic-byte content sniffing (`detectKind`), local and S3 driver abstraction in `server/src/services/storage.js`. |
| **Document Plain-Text Extraction** | **Implemented** | Extractors for PDF, DOCX, PPTX, TXT/MD verified in `server/src/services/extract/`. Scanned PDFs marked `NEEDS_OCR` honestly. |
| **Markdown Document Preparation** | **Implemented** | Local structure conversion, ATX headings, list formatting, table conversion in DOCX, noise line removal in PDF, embedded `<!-- page:N -->` markers, idempotent cache (`md-v1`), structure chunking with page carry-forward in `server/src/services/markdown.js`. |
| **Full-Text Search (FTS)** | **Implemented** | PostgreSQL `tsvector` + GIN index, `retrieveChunks` with ranking verified in `server/src/services/retrieval.js`. |
| **Multi-Provider AI Settings** | **Implemented** | AES-256-GCM encryption at rest, multi-provider credentials preserved independently in `Settings.aiProviderConfigs`, connection tester. |
| **Detailed Summary (Map-Reduce)** | **Implemented** | Resumable map-reduce with saved batch partials, rate-limit pacing, UI progress indicators verified in `server/src/services/ai/tasks.js`. |
| **Compact Summary (Map-Reduce)** | **Partial** | Map batches and direct summaries work; combine stage for long documents fails on Darkbloom due to output token exhaustion. |
| **Flashcard Decks & Generation** | **Implemented** | Structured JSON generation, Zod schema validation, deduplication, and card CRUD verified in `server/src/services/ai/flashcards.js`. |
| **Spaced Repetition Review (SRS)** | **Implemented** | SM-2-lite algorithm (`AGAIN`, `HARD`, `GOOD`, `EASY`), due queue, and review logging verified in `server/src/services/srs.js`. |
| **Quiz Generation & Grading** | **Implemented** | 60/40 MCQ and Short-Answer generation, server-side grading, answer concealment verified in `server/src/services/ai/quiz.js`. |
| **Document-Aware AI Tutor** | **Implemented** | FTS context retrieval, inline citations (`[S1]`), hallucinated reference dropping verified in `server/src/services/ai/tutor.js`. |
| **AI Usage Telemetry & Analytics** | **Implemented** | Provider-reported token logging (input, output, reasoning), cost estimation, SQL aggregation, CSV export verified in `server/src/services/usage.js`. |
| **Study Progress & Streaks** | **Implemented** | 14-day daily review activity buckets, consecutive review streak calculation, quiz score averages verified in `server/src/routes/progress.js`. |
| **OCR for Scanned PDFs** | **Unimplemented** | Intentionally not supported. Handled honestly via `NEEDS_OCR` status. |
| **Asynchronous Job Queue** | **Partial** | File extraction runs in background; AI generation currently runs synchronously within the HTTP request cycle. |

---

## 2. Verified Bugs & Inconsistencies (Code & Data Evidence)

### Bug 1: Reasoning Token Budget Depletion on Compact Combine Passes
- **Source Code Evidence:**
  In `server/src/services/ai/tasks.js` (lines 30–42):
  ```javascript
  const PROMPTS = {
    COMPACT: {
      instruction:
        'Produce a compact study summary in Markdown:\n' +
        '- A 2-4 sentence overview paragraph\n' +
        '- A "## Key Points" section with 5-8 concise bullets capturing the essentials\n' +
        'Be brief but precise. Keep technical terms in **bold**. Total under 250 words.',
      maxTokens: 4096, // <-- Capped at 4096 tokens
    },
    DETAILED: {
      ...
      maxTokens: 8192,
    },
  };
  ```
- **Database Telemetry Evidence (`AiUsageLog`):**
  Inspected live `AiUsageLog` records from recent combine attempts for model `ternary-bonsai-2-27b`:
  - `Attempt 1`: `outputTokens: 4096`, `reasoningTokens: 4096`, `latencyMs: 117520`, visible text length: `0`
  - `Attempt 2`: `outputTokens: 4096`, `reasoningTokens: 4096`, `latencyMs: 128273`, visible text length: `0`
  - `Attempt 3`: `outputTokens: 4096`, `reasoningTokens: 4096`, `latencyMs: 107484`, visible text length: `0`
  - `Attempt 4`: `outputTokens: 4096`, `reasoningTokens: 4096`, `latencyMs: 84029`, visible text length: `0`
  - `Attempt 5`: `outputTokens: 4096`, `reasoningTokens: 4096`, `latencyMs: 112732`, visible text length: `0`
- **Failure Manifestation:**
  The model spends 100% of its 4096 token allowance on reasoning. `tasks.js` (lines 93–99) detects `trimmed.length < 20` and throws:
  `"The model returned an empty response — likely spent its token budget on reasoning. Retry, or raise the model token budget"`.

---

### Bug 2: Discrepancy in Per-Kind Checkpoint Persistence (`persistPartials` kind bug)
- **Claim in Commit Message `81cab35`:**
  *"AI response optimization: cross-kind section-summary reuse... per-kind checkpoint persistence"*
- **Actual Code Evidence:**
  In `server/src/services/ai/tasks.js` (line 233):
  ```javascript
  /** Persist resumable per-batch state under the owning kind's summary row. */
  async function persistPartials(documentId, userId, state, kind = 'DETAILED') {
    await prisma.summary.upsert({
      where: { documentId_kind: { documentId, kind } },
      create: { documentId, userId, kind, content: null, partials: state },
      update: { content: null, partials: state },
    });
  }
  ```
  In `tasks.js` (lines 298 & 330), map batches correctly pass `kind`:
  ```javascript
  await persistPartials(documentId, userId, state, kind);
  ```
  However, in `tasks.js` (line 352) inside `combineState.set(...)`:
  ```javascript
  set(level, idx, batchTexts, text) {
    state.combine = state.combine?.sig === combineSig ? state.combine : { sig: combineSig, levels: {} };
    state.combine.levels[level] = state.combine.levels[level] ?? {};
    state.combine.levels[level][idx] = {
      sig: batchSignature(batchTexts, cfg.provider, cfg.model),
      text,
    };
    persistPartials(documentId, userId, state); // <-- BUG: kind is omitted! Defaults to 'DETAILED'
  },
  ```
- **Operational Consequence:**
  When a `COMPACT` summary runs a combine pass, calling `combineState.set(...)` writes `state` into the `DETAILED` summary row instead of the `COMPACT` row. This violates per-kind isolation for combine checkpoints.

---

### Bug 3: Synchronous HTTP Generation & Client Timeout Risk
- **Source Code Evidence:**
  In `client/src/components/SummariesTab.jsx` (line 98):
  ```javascript
  api.post(`/documents/${document.id}/summaries/generate`, { kind }, { timeoutMs: 300_000 })
  ```
- **Risk:**
  For multi-batch long documents, sequential map and combine passes with reasoning models taking 60–120 seconds per call approach the 300-second client timeout or proxy timeout (`deploy/nginx.conf` `proxy_read_timeout 300s`).

---

## 3. Verified Current Generation & Checkpoint Status

A read-only inspection of the local database for document `db28249f-6079-4323-87a3-f037ea27e376` (`Memory_Management.pdf`, 13 pages, 15,953 characters) confirmed:

1. **Document Record:** Status `READY`, 13 pages, 15,953 characters.
2. **Compact Summary Row (`Summary.id = 34e43644-95ea-48d2-9a05-9137e3ef5390`):**
   - `kind`: `COMPACT`
   - `content`: `null` (incomplete generation)
   - `partials.total`: `5`
   - `partials.batchCount`: `5` (all 5 map batches are completed and validly checkpointed)
   - `partials.combine`: `null` (combine pass not completed)
3. **Detailed Summary Row (`Summary.id = 110a1de5-8e3a-43fe-af74-a5b23d16f99f`):**
   - `kind`: `DETAILED`
   - `content`: `null`
   - `partials.total`: `5`
   - `partials.batchCount`: `5` (reused or completed map batches)
   - `partials.combine.levels`: `["0"]` (combine checkpoint saved)
4. **Current In-Flight Status:**
   - No generation task is currently in flight.
   - All 5 map batches for `Memory_Management` are completely saved and valid.
   - Resuming compact summary generation requires **zero map batch calls**; it needs only to resume the final combine stage.

---

## 4. Test Results

Executed `npm test -w server` on October 26, 2026:
- **Test Runner:** Vitest v3.2.7
- **Test Suites:** 12 passed (12 total)
  - `tests/chunker.test.js`: 4 passed
  - `tests/documentSource.test.js`: 14 passed
  - `tests/crypto.test.js`: 5 passed
  - `tests/usage.test.js`: 15 passed
  - `tests/mapreduce.test.js`: 6 passed
  - `tests/schemas.test.js`: 5 passed
  - `tests/srs.test.js`: 7 passed
  - `tests/extract.test.js`: 12 passed
  - `tests/markdown.test.js`: 10 passed
  - `tests/provider-usage.test.js`: 8 passed
  - `tests/provider-groq.test.js`: 10 passed
  - `tests/provider-gemini.test.js`: 24 passed
- **Total Tests:** 120 passed (120 total)
- **Duration:** 5.55s

---

## 5. Active Process Inventory

Inspected active Windows processes and ports:
- **Port 5432:** Embedded PostgreSQL 17 (PID `18924`, data in `.local-pg/data`) — Listening.
- **Port 4000:** Express API Server (PID `12220`) — Listening.
- **Port 5173:** Vite Frontend Dev Server (PID `18264`) — Listening.
- **Port 4010:** Dual-protocol Mock AI Server (PID `22024`) — Listening.

No concurrent resume or benchmark tasks are running.

---

## 6. Ranked Next Tasks

```mermaid
graph TD
    T1["1. Implement Fix 1: Compact Combine maxTokens (4096 -> 8192)<br/>& persistPartials kind parameter fix"]
    T2["2. Resume Compact Summary Combine for Memory_Management<br/>Verify 0 repeated map batches"]
    T3["3. Validate Telemetry, Grounding & Refresh Persistence<br/>Verify outputTokens > 0, reasoningTokens, content length"]
    T4["4. Run Test Suite & Verify No Regressions"]
    T5["5. (Future) Transition to Asynchronous Generation Jobs"]

    T1 --> T2 --> T3 --> T4 --> T5
```

### Exact Next Recommended Action
Proceed with **Step 1 of the implementation**:
1. In `server/src/services/ai/tasks.js`, update `PROMPTS.COMPACT.maxTokens` from `4096` to `8192` (matching `DETAILED`).
2. In `server/src/services/ai/tasks.js`, update line 352 inside `combineState.set(...)` to pass `kind` explicitly:
   ```javascript
   persistPartials(documentId, userId, state, kind);
   ```
3. Resume the compact combine stage for `Memory_Management` without repeating map batches.
