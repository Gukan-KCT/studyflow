# StudyFlow

A RemNote-inspired personal AI study platform. Upload study documents (PDF, DOCX, PPTX, TXT/MD), generate compact/detailed AI summaries, create and review flashcards with spaced repetition, take auto-graded quizzes, and chat with an AI tutor that answers **only from your document** with page citations.

Built for single-user local use first, with a clear path to secure online deployment.

## Stack

- **Frontend:** React 19 + Vite + Tailwind CSS v4 + TanStack Query + React Router
- **Backend:** Node.js + Express REST API + Zod validation
- **Database:** PostgreSQL with Prisma migrations (full-text search via `tsvector` + GIN; retrieval is isolated in one module so pgvector can be added later without rewrites)
- **Storage:** pluggable driver — local filesystem or any S3-compatible bucket (AWS S3, MinIO, R2)
- **AI:** backend-only provider adapter for OpenAI, Anthropic, Google Gemini (official `@google/genai` SDK), Groq (official `api.groq.com/openai/v1` endpoint), and any OpenAI-compatible endpoint (OpenRouter, Ollama, LM Studio, Azure, …). Each provider's key is stored independently and encrypted at rest — switch providers without re-entering credentials.

## Security model

- AI API keys are stored **encrypted at rest** (AES-256-GCM) with a master key from `APP_ENCRYPTION_KEY`; the browser only ever sees a masked hint like `…3456`.
- All AI calls run server-side — keys never reach frontend JavaScript.
- Uploads are validated by extension **and** magic-byte content sniffing, size-limited, and stored under server-generated keys (path traversal impossible by construction).
- Every record is scoped to the authenticated owner; cross-user access returns 404.
- Session cookies are httpOnly + SameSite=Lax (Secure in production).
- Expensive endpoints (AI generation, uploads, auth) are rate-limited.
- **Do not expose the app publicly without adding authentication-hardening and HTTPS.** The built-in account system is single-user oriented; see *Deployment* below.

## Project layout

```
├── client/                 # React SPA (Vite, Tailwind v4)
│   └── src/
│       ├── pages/          # Dashboard, Library, DocumentPage, Review, Progress, Settings
│       └── components/     # PDF viewer, upload modal, summaries/flashcards/quizzes/tutor tabs, UI kit
├── server/
│   ├── prisma/             # schema + migrations (incl. FTS tsvector column & GIN index)
│   └── src/
│       ├── routes/         # auth, subjects, documents, settings, summaries, decks, quizzes, chat, progress
│       └── services/       # storage (local/S3), extraction (pdf/docx/pptx/txt), chunker,
│                           # retrieval (FTS, pgvector-ready), srs (SM-2-lite), ai/ (provider, tasks)
├── scripts/                # embedded-Postgres runner, fixtures & mock-AI dev tools
├── deploy/nginx.conf       # reverse-proxy config for the web container
├── docker-compose.yml      # db + api + web for self-hosting
└── Dockerfile.server / Dockerfile.client
```

## Local development (no Docker required)

Node.js 18+ (22 recommended). No Postgres install needed — a real PostgreSQL 17 server is downloaded and run locally by `embedded-postgres`.

```bash
# 1. Install dependencies (all workspaces)
npm install

# 2. Create your env file
cp .env.example .env
#    then set:
#    - JWT_SECRET:            node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
#    - APP_ENCRYPTION_KEY:    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Start the database, apply migrations, and run everything:
npm run dev            # db + api (port 4000) + web (port 5173) together
# or piecewise:
npm run dev:db         # PostgreSQL on :5432 (data in .local-pg/, survives restarts)
npm run migrate        # apply Prisma migrations
npm run dev:server     # API on :4000
npm run dev:client     # web on :5173 (proxies /api to :4000)
```

Then open **http://localhost:5173**, create an account, add your AI key in **Settings** (Test connection verifies it), and upload a document.

### Useful commands

| Command | What it does |
|---|---|
| `npm run dev` | db + api + web with auto-reload |
| `npm run migrate` | apply migrations (dev) |
| `npm run migrate:deploy` | apply migrations (CI/production) |
| `npm test` | unit tests (chunker, SRS scheduling, crypto, extraction, AI schemas) |
| `npm run build` | production client build |
| `npm run db:studio` | Prisma Studio DB browser |
| `node scripts/make-fixtures.mjs` | generate sample PDF/DOCX/PPTX/TXT into `.fixtures/` |
| `node scripts/mock-ai-server.mjs` | OpenAI-compatible mock on :4010 for offline dev |

### Dev AI without a real key

Point Settings at the mock provider: Provider *OpenAI-compatible*, Base URL `http://localhost:4010/v1`, Model `mock-model`, API key `sk-test-abcdef123456`. The mock returns summary/flashcard/quiz/grading/tutor-shaped responses. The same mock server also speaks the Gemini protocol (`:generateContent`), so Provider *Google Gemini* with Base URL `http://localhost:4010` and the same key exercises the Gemini path offline.

### Google Gemini

Gemini is a first-class provider via the official `@google/genai` SDK (server-side only):

1. Get an API key from [Google AI Studio](https://aistudio.google.com/).
2. In **Settings**, pick Provider *Google Gemini* — the model field prefills with `gemini-3.8-flash`; any supported Gemini model ID can be typed instead.
3. Paste the key (stored AES-256-GCM encrypted like every provider key) and **Test connection**.

All features — compact/detailed summaries (chunked map-reduce for long documents), flashcards and quizzes (JSON response mode + Zod validation), short-answer grading, and the document-grounded tutor with page citations — work identically through the Gemini branch. Errors are normalized to friendly messages: invalid key, unknown model, quota/rate limits, safety blocks, overload, network failures, and timeouts. The Base URL field is optional (empty = official Google endpoint; set it only to route through your own proxy).

### Groq

Groq is supported through its official OpenAI-compatible endpoint (`https://api.groq.com/openai/v1`) using the shared backend client — all requests stay server-side:

1. Get an API key from [console.groq.com/keys](https://console.groq.com/keys).
2. In **Settings**, pick Provider *Groq* — the model field defaults to `llama-3.3-70b-versatile` with current production models ([catalog](https://console.groq.com/docs/models)) offered as suggestions; any supported Groq model ID can be typed.
3. Paste your key (`gsk_…`, AES-256-GCM encrypted like every provider) and **Test connection**.

Groq keys are stored **independently** of Gemini keys: switching providers archives and restores each provider's credentials automatically, so you can alternate without re-entering keys. Groq keys are never sent to any Google endpoint (and vice versa). Rate limits (429), invalid keys, unknown models, overload and timeouts all map to actionable, kind-tagged messages; fast transient failures are retried once, configuration errors never are.

## Deployment (Docker Compose)

```bash
cp .env.example .env   # set JWT_SECRET, APP_ENCRYPTION_KEY, POSTGRES_PASSWORD, APP_URL
docker compose up --build -d
# app on http://localhost:8080 — nginx serves the SPA and proxies /api
```

- **Persistent data:** `db-data` volume (PostgreSQL) and `file-storage` volume (uploaded files). Migrations run automatically on server start (`prisma migrate deploy`).
- **S3 storage:** set `STORAGE_DRIVER=s3` plus `S3_*` variables; the file volume becomes unnecessary.
- **HTTPS (required for public deployment):** terminate TLS in front of the `web` service (Caddy, Traefik, or a cloud load balancer). With `NODE_ENV=production` the session cookie is `Secure`, and Helmet/CORS defaults tighten accordingly. Behind a proxy the API trusts `X-Forwarded-*`.
- **Secrets:** supply `JWT_SECRET` / `APP_ENCRYPTION_KEY` via your orchestrator's secret manager in production; never commit `.env` (gitignored). If `APP_ENCRYPTION_KEY` is lost, stored AI keys cannot be decrypted (users re-enter them).
- **Hardening checklist before going public:** HTTPS only, strong unique `JWT_SECRET`, rate limits reviewed, database backups, and — since this app was designed single-user-first — consider running it behind an authenticating proxy or extending the auth layer before multi-user exposure.

## Design notes

- **Markdown document preparation.** Uploaded documents are converted locally (no AI calls) into a cached, structured Markdown representation — ATX headings, lists, tables (DOCX), slide headings (PPTX), repeated header/footer removal, and embedded `<!-- page:N -->` markers for citations. Conversion is idempotent: a `DocumentMarkdown` row keyed by source content hash + converter version is reused until the file or converter changes. Structure-aware chunking splits at headings (heading glued to its section, oversized sections split at paragraph/sentence boundaries) with page carry-forward, dedupe, and per-provider size budgets. All AI features automatically prefer markdown chunks (`DocumentChunk.source='markdown'`) while legacy plain-text chunks remain as fallback. Endpoints: `POST /api/documents/:id/prepare-markdown` (cached) and `GET /api/documents/:id/markdown`. Preparation auto-runs when a document finishes processing and can be triggered manually for existing documents.
- **Retrieval is pgvector-ready.** `server/src/services/retrieval.js` is the only file that knows how documents are searched; it returns scored chunks. Adding semantic search later means blending an embedding-column cosine ranking into that one module — no route or UI changes.
- **Usage analytics (Usage page).** Every AI provider attempt is logged to `AiUsageLog` (provider, model, feature, status, provider-reported token counts, latency, cost estimate) with a stable operationId per logical operation and a distinct requestId per attempt/retry. Token counts come exclusively from provider usage metadata (OpenAI/Groq/OpenRouter `usage`, Gemini `usageMetadata`, Anthropic `usage`) — never estimated from text length; unavailable values show as null/"—". Telemetry failures never break generation. The dashboard (SQL-aggregated, paginated, CSV-exportable) covers totals, success/error split, daily trends, provider/model/feature breakdowns, and request history with filters. Cost figures are optional estimates from a local pricing table (`server/src/services/ai/pricing.js` or the `PRICING_TABLE_JSON` env override) and are labeled as such; unpriced models show "Cost unavailable".
- **Long documents are never sent in one blind request.** Summaries, flashcards and quizzes process chunk batches (map) and merge partial results (reduce) under strict character budgets. Detailed summaries persist per-batch partials: rate-limited or interrupted runs resume from the last completed batch instead of restarting, progress (X/Y batches) is shown in the UI, and provider rate limits are waited out automatically using the provider's `Retry-After` hint. Plain-text summaries never use the structured-JSON response mode (that is reserved for flashcards/quizzes).
- **AI output is schema-validated** (Zod) before persistence; invalid model responses are retried per-batch or reported honestly, never silently dropped.
- **Scans and images are read locally** with Tesseract.js (English), without internet access. Pages are straightened, denoised or evened out only when needed, and results are cached per page. Documents where no text can be found are marked `NEEDS_OCR` instead of pretending success.
- **Quiz answers never leak.** Correct indices and reference answers are stripped from pre-submission API responses; grading happens server-side.

## What's tested

`npm test` (67 tests) covers the pure logic that carries the most risk: overlapping chunking with page metadata, SM-2-lite scheduling for every rating, AES-GCM round-trip + tamper rejection, content sniffing/mismatch rejection, PPTX/TXT extraction, the flashcard/quiz Zod schemas, the Gemini adapter (role mapping, JSON mode, baseUrl passthrough, error normalization for auth/quota/model/timeout/safety, and no-key-leak guarantees), and the Groq branch (official endpoint targeting, JSON mode, per-provider error mapping, retry semantics, network-cause reporting, and a guarantee that Groq keys are never sent to Google endpoints). API flows (upload → extraction → summaries → decks → review → quizzes → chat → progress) and the full UI were verified end-to-end with real HTTP calls and browser automation during development.

**Known gaps / future work:** automated end-to-end browser test suite (manual verification only so far), password-change UI (endpoint exists), background job queue for very large uploads (currently processed inline per upload), multi-user hardening pass, i18n.

<!-- -->
<!-- -->
