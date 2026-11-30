# ReviewLens AI — Project Context and Agent Guide

## Google Maps ingestion update

S3-023/024 add protected `/api/targets/{target_id}/actions` POST/GET and
`/{action_id}` PATCH/DELETE, using migration 0006's existing ActionItem model.
Canonical API statuses are open/in_progress/done (UI label Resolved for done);
PATCH/filter also accept resolved as an alias. Parent ownership and item/target
association are verified server-side; writes commit/rollback and log safely.
S3-025 adds `action_item_reviews` in migration 0007. Composite foreign keys
enforce same-target links and cascade link deletion when an action or review is
deleted. Review dates and saved Q&A evidence and matches use migrations 0008–0010.

S3-008 adds confirmed **Clear Q&A history** and protected
`DELETE /api/targets/{target_id}/questions`. Only target-owned exchanges are deleted
transactionally; target/source/reviews/ingestion records and summaries remain.
The UI resets current Q&A only after success and prevents local clear/ask overlap.
New answers committed later by other clients can create new history. Shared
ConfirmDialog uses unique IDs and supports action-specific pending labels.

S3-007 restores owner-scoped Q&A history in the workspace, oldest first, in
50-record pages. Target/auth changes unmount the history and abort pending reads;
newly saved answers refresh it. Empty/failed datasets still allow history reads.
History is rendered as text and never supplied to the model. Migration 0005 from
S3-006 is required; this UI change adds no further migration.

S3-004 reopens saved workspaces through their existing target route/dashboard and
adds **View saved reviews** with 20-record pagination, rating-only display, safe
retry, and request cancellation on target/account changes. Details, latest run,
and summary reload from persisted APIs; reopening never initiates ingestion.
Q&A history UI restoration remains separate (S3-007).

S3-006 adds saved Q&A in `question_exchanges` (migration 0005, apply before backend
deployment). Completed question requests persist question/answer/status/count and
UTC timestamp under the authorized target. `GET /api/targets/{target_id}/questions`
provides owner-scoped paginated history; target deletion removes it atomically.
This saved display history is never included in AI context. S3-007 owns UI restore.

Target workspaces also expose **Target actions → Delete target** with a native
confirmation dialog. `DELETE /api/targets/{target_id}` checks verified ownership
and atomically removes reviews, ingestion runs, and the target. Recent processing
runs block deletion with 409; see README for the three-minute stale-run policy.

The workspace's primary ingestion action uses the saved Google Maps URL through
Apify's Compass review actor. Configure `APIFY_API_TOKEN` in backend/.env.
Defaults are 100 records and a USD 0.10 provider cap per run. Rating-only Google
Maps records with valid ratings are persisted with empty text and included in
rating summaries. Q&A must not infer written evidence from empty text. Ownership is checked
before collection, and records use the same normalization and persistence
path as CSV. See [Google Maps collection](docs/google-maps-ingestion.md).
This supersedes older statements below that URL collection is unimplemented.

As of 2026-11-13 the workspace UI no longer offers CSV upload; **Ingest reviews**
is the only UI ingestion path. The CSV ingestion API and its backend tests remain.
This supersedes older statements below that describe CSV upload in the UI or as
a UI fallback.

## Current implementation and task update — 2026-11-09

**Read this section first.** The numbered research snapshot below is historical
(2026-11-01/02); its inventories, branch/PR states and missing-feature claims are
not current. This section supersedes those claims. Preserve its engineering and
security rules, but verify implementation against source before starting work.

Baseline inspected: `main` at `df5ffc3` (PR #67 merged). GitHub search found no
open PRs at task start. Assigned Sprint 1 tickets #10, #16 and #23 are closed and
implemented. Nidhi's open Sprint 2 tickets are #55, #57, #61 and #64; their changes
are on `nidhi/sprint2-review-context`, pending PR review/merge, not released main.

### Present on baseline main

- Target creation, listing, read, review listing, CSV ingestion and latest-run
  APIs exist under `backend/app/api/targets.py`, with parent ownership checks.
- Models and SQL migrations for targets, reviews and ingestion runs exist.
  SQLite and disposable PostgreSQL variants exercise the real workflow.
- Dashboard, target creation and analysis workspace routes exist. Workspace
  status comes from persisted results; CSV import is implemented. Automatic
  collection from Google Maps URLs remains unimplemented.
- `POST /api/targets/{target_id}/questions` exists with verified ownership,
  persisted review retrieval and an injectable `LLMClient`. Outcomes are
  `answered`, `insufficient_evidence`, `out_of_scope`, and `no_reviews`.
- `UnconfiguredLLMClient` remains the default: nonempty Q&A returns safe 503
  until a real provider is integrated. An empty target returns `no_reviews`
  without calling the model. There is no Q&A frontend in this baseline.
- Engineering/security/AI-assisted development guidance, deterministic Q&A
  harness, scope evaluation and the changed-code coverage gate are committed.
  Read `AI_ASSISTED_DEVELOPMENT.md`; PRs need an AI assistance record and human
  review, plus security review for these context/ownership changes.

### Changes for #55, #57, #61 and #64

- `backend/app/qa/context.py` loads columns through an owner-and-target-scoped
  join on every request. No cached context, history, vector index or previous
  response is used. Stable review UUID order and immutable context are retained.
- Context includes all persisted reviews or rejects the request: at most 1,000
  records and 64,000 UTF-8 bytes of compact JSON review records including IDs,
  rating and text. Overflow returns safe 422 before invoking the model. Never
  silently select the first N reviews or truncate text to fit.
- This byte budget is not a model-token guarantee. Provider adapters must check
  their serialized input plus question, instructions and output allowance;
  fail safely if their model window is insufficient. Adapters must be stateless,
  with no shared provider conversations or previous-response identifiers.
- The prompt distinguishes missing evidence from negative evidence and treats
  review text/target names as untrusted data. SQL enforces isolation independently
  of the prompt. Controlled replies verify insufficient-evidence handling;
  they do not establish real-model factual accuracy or injection immunity.
- `backend/tests/test_qa_context.py` covers boundaries, absent parking evidence,
  spoofed ownership, same-client account transitions, target switching after
  failure, empty targets, and updated/deleted rows with stale ORM entities.
- Architecture research, alternatives, execution sequence, and limitations:
  [Q&A context design](docs/qa-context-design.md). Delivery/test evidence:
  [Nidhi ticket status](docs/nidhi-ticket-status.md).

### S2-011 review-grounded answers (local implementation)

- `backend/app/qa/prompt.py` guides direct evidence-based synthesis, cautious
  recurrence claims, use of ratings, and balanced treatment of disagreement.
- `backend/app/qa/openai_provider.py` sends the active question and persisted
  reviews as JSON data to the OpenAI Responses API using `gpt-5.6-terra` when
  `OPENAI_API_KEY` is set; optional `LLM_BASE_URL` and `LLM_MODEL` point it at
  another Responses-compatible provider such as xAI Grok. Calls are stateless, disable response storage,
  enforce a conservative input budget, and map provider/format failures to safe
  service errors. The key is optional; without it Q&A remains safely unavailable.
- Deterministic adapter tests and the manual scope evaluation do not prove live
  answer quality. Set a server-side key and run the evaluation before making
  quality claims. No UI was added; S2-009 covers the interface.

Run backend checks from `backend/`: Ruff check/format, compile/import smoke,
`python -m pytest -ra --cov --cov-report=xml --cov-report=term`, then
`diff-cover coverage.xml --compare-branch=origin/main --fail-under=80`.
PostgreSQL tests need `TEST_POSTGRES_URL` for a disposable server; do not point
it at production. No schema migration or provider credential is added here.

## 1. Scope, evidence, and how to use this file

This guide applies to the entire ReviewLens AI repository. Read it before changing code, then read the active story and relevant source files. Keep it current when architecture, commands, contracts, or scope change.

Research snapshot: **2026-11-01**, default branch `main`, commit **`aeb68cc7c6bdaf1812ffc6ef996a440b3b6e39e1`**. Board statuses, branches, and PRs below are dated observations, not permanent facts. Recheck them before starting overlapping work.

- Repository: <https://github.com/varshanarayanann/ReviewLensAI>
- Project: [CS 490 JAVBN Kanban Board](https://github.com/users/varshanarayanann/projects/2).
- Repository description calls the team **JAVNB**; the board uses **JAVBN**. Preserve existing names rather than assuming one spelling is authoritative.
- Requirements available locally: [Sprint1Issues.csv](Sprint1Issues.csv), containing all 23 Sprint 1 stories and their business-rule references.
- Setup and delivery baseline: [README.md](README.md).
- Engineering conventions (S1-001): [docs/context/engineering-coding-standards.md](docs/context/engineering-coding-standards.md). Read before modifying code; reviewed against `main` at `624bbf1` on 2026-11-02. The older implementation inventory below remains a dated snapshot.
- Detailed UI specification: [docs/context/ui-ux-standards.md](docs/context/ui-ux-standards.md).
- Database change policy: [backend/migrations/README.md](backend/migrations/README.md).
- S1-011 ownership contract: see [README.md — Record ownership](README.md#record-ownership-s1-011). Targets persist the verified Supabase subject; reviews/runs inherit ownership through the authorized target. Creation/import bodies reject extra fields. Regression coverage is in `backend/tests/test_target_workflow.py`; the historical inventory below predates these endpoints.

**Evidence labels in this guide:** implemented means present in the inspected `main`; planned means required by stories or team documentation; branch-only means inspected but unmerged. A closed issue or a Done board card does not prove its files exist on `main`.

The UI document gives this requirement precedence: active sprint story → instructor UX reference → team architecture baseline → UI standards → developer preference. The instructor UX reference/image, standalone architecture baseline, full PRD, technical specification, and full business-rule catalog were not present in the inspected repository. Do not invent their contents or treat references to them as verified evidence. Use source code to establish current behavior, and requirements to establish intended behavior; document discrepancies.

## 2. Product and sprint boundaries

ReviewLens AI is a multi-user **Review Intelligence Portal**, built as a CS 490 capstone. A user authenticates, creates analysis targets for Google Maps businesses, collects and persists their reviews, and eventually asks questions grounded only in the authorized reviews.

The intended user journey is:

1. Register/log in through Supabase Auth.
2. Open the dashboard containing only the current user's targets.
3. Create a target with a name, fixed Google Maps platform, and source URL.
4. Open that target's analysis workspace.
5. Ingest reviews from its saved URL.
6. See an explicit ingestion result and persisted reviews.
7. In Sprint 2, inspect review summaries and ask review-grounded questions.

| Phase | Intended scope | Verified delivery state |
| --- | --- | --- |
| Sprint 1 | Context documents, tooling/CI, managed auth, ownership isolation, targets, review ingestion and persistence, basic ingestion states | Foundation and auth are on main; much of the domain workflow remains unimplemented |
| Sprint 2 | Review summary/statistics, charts, review-grounded Q&A | Future scope; no implementation on main |
| Sprint 3 | Netlify frontend and Render backend deployment | README deployment plan; no deployment configuration or verified live deployment found |

Google Maps is the selected platform. Do not add a multi-platform selector. The UI uses URL ingestion only; CSV upload was removed from the UI on 2026-11-13, and generic story #19 permits either URL or practical import. No concrete review-data provider is selected in the inspected implementation. An outside suggestion on issue #20 is not a team decision.

Do not add Summary/Ask tabs, AI chat, rating charts, or “coming soon” placeholders to Sprint 1 work unless explicitly required by the active task. There is no LLM SDK, model selection, vector database, embedding pipeline, or implemented Q&A API on main.

## 3. Current implementation and repository map

The repository is a frontend/backend monorepo with independent dependency and test commands. There is no root npm workspace, Docker setup, application task runner, or automated migration runner on main.

| Path | Role and current contents |
| --- | --- |
| `frontend/package.json`, `package-lock.json` | npm scripts, dependency declarations, reproducible frontend resolution |
| `frontend/src/main.tsx` | Loads config, creates Supabase client, mounts StrictMode/BrowserRouter/App; displays a safe configuration error on invalid config |
| `frontend/src/App.tsx` | Injected config/auth client, AuthProvider, route declarations |
| `frontend/src/lib/config.ts` | Required public environment configuration and Supabase secret-key detection |
| `frontend/src/lib/supabase.ts` | Supabase client with session persistence, automatic refresh, URL session detection |
| `frontend/src/lib/auth/` | Auth context/provider, auth error mapping, email/password validation |
| `frontend/src/lib/api/client.ts` | Typed health/current-user fetch functions and status-bearing `ApiError` |
| `frontend/src/lib/messages.ts` | Shared user-facing auth/error messages |
| `frontend/src/components/layout/` | AppShell, AuthLayout, AccountMenu, route guards and shell skeleton |
| `frontend/src/components/ui/` | Currently only Alert, Skeleton, TextField |
| `frontend/src/pages/` | LoginPage, RegisterPage, DashboardPage, NotFoundPage |
| `frontend/src/styles/tokens.css`, `index.css` | Design variables and existing layouts/component styling |
| `frontend/src/App.test.tsx`, `src/lib/config.test.ts`, `src/test/` | UI/config tests, fake auth client, test cleanup |
| `backend/app/main.py` | FastAPI factory; config/verifier injection, CORS, router registration |
| `backend/app/config.py` | Pydantic Settings, sanitized config errors, cached default settings |
| `backend/app/db.py` | Cached SQLAlchemy engine, psycopg URL conversion, request-scoped sessions |
| `backend/app/auth/tokens.py` | CurrentUser, JWT verification, signing-key and session-check interfaces |
| `backend/app/auth/dependencies.py` | HTTP Bearer dependency and safe 401/503 responses |
| `backend/app/api/health.py`, `me.py` | The three implemented API operations |
| `backend/tests/` | Configuration, JWT/authentication, session-check transport, health and CORS tests |
| `backend/migrations/` | Migration policy README only on main; no SQL migrations yet |
| `docs/context/` | UI/UX standards only on main |
| `.github/workflows/ci.yml` | Frontend, Backend, Secrets checks |
| `.github/workflows/import-sprint-issues.yml` | Manually triggered CSV-to-GitHub issue importer, currently embedded Python |
| `Sprint1Issues.csv` | Issue-import seed and Sprint 1 requirements, not a review-data fixture |

### Stack

Use the committed manifests and lockfile as the version authority. At this snapshot:

- Node.js **22+**; CI uses Node 22.
- React `^19.3.1`, React DOM `^19.3.1`, React Router `^7.18.5`, Supabase JS `^2.118.0`.
- TypeScript `~7.0.2`, Vite `^8.3.5`, Vitest `^5.0.5`, jsdom `^29.1.1`, oxlint `^1.89.0`, Testing Library.
- Python **3.12+**; CI uses Python 3.12.
- FastAPI `>=0.115,<1`, Uvicorn `>=0.32,<1`, pydantic-settings `>=2.6,<3`, SQLAlchemy `>=2.0,<3`, psycopg binary `>=3.2,<4`, PyJWT crypto `>=2.10,<3`.
- Backend dev tools: pytest `>=8.3,<9`, Ruff `>=0.11,<1`, and **`httpx2>=2.16,<3` as actually declared**. Do not silently replace this dependency based on an assumed package name.
- PostgreSQL hosted by Supabase; managed authentication through Supabase Auth.
- Plain CSS and shared tokens. No Tailwind or UI component framework is installed. `lucide-react` is mandated by UI standards for icons but is not yet in package.json.

## 4. Runtime architecture and authentication

```text
Browser / React SPA
  ├── Supabase JS → Supabase Auth (registration, login, sessions, logout)
  └── typed API client → FastAPI /api/*
                           ├── JWT verification → Supabase public JWKS
                           ├── session check → Supabase Auth /auth/v1/user
                           └── SQLAlchemy + psycopg → Supabase PostgreSQL

Planned: authorized target → ingestion adapter → normalization → Review persistence
                                                     └──────→ IngestionRun result
```

The browser may call Supabase **Auth** through its SDK. Application data operations go through FastAPI; do not directly query review storage or call a review provider/AI service from the frontend.

### Frontend session flow

- `main.tsx` creates the configured client and injects `supabase.auth` into `App` for testability.
- `AuthProvider` restores `getSession()` and subscribes to `onAuthStateChange`; states are `loading`, `authenticated`, and `unauthenticated`.
- Protected pages display a shell skeleton during restoration. Logged-out navigation saves the pathname/query in router state and redirects to `/login`.
- Login uses `signInWithPassword`. Registration uses `signUp` with a `/login` email redirect, and distinguishes immediate sign-in, confirmation-required, and an existing-account response.
- Registration validates email, a minimum eight-character password, and matching confirmation. Password policy must also agree with Supabase settings.
- Return paths must start with `/` and must not start with `//`; keep this guard against external redirects.
- The dashboard calls `/api/me` using the access token. A 401 expires the local session and displays the shared session-ended message; other API failures are mapped to safe UI messages.
- `signOut()` clears local session state in `finally`; AuthProvider also handles auth changes from elsewhere. Clearing local state alone does not prove remote revocation succeeded.

### Backend trust boundary

- Use `Depends(get_current_user)` for every protected operation. `CurrentUser.id` comes from verified JWT `sub`; email is optional.
- Tokens require `exp`, `sub`, `aud`, and `iss`. Audience must be `authenticated`, issuer must match the configured project `/auth/v1`, and algorithms are limited to **ES256/RS256**. HS256 is rejected.
- JWKS lives at `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`. `PyJWKClient` caches signing keys and uses a five-second timeout.
- After signature/claims verification, `SupabaseSessionChecker` calls `/auth/v1/user` with the bearer token and public API key. Remote 401/403 becomes an invalid token; transport errors/other HTTP failures become authentication unavailability.
- Invalid/missing authentication returns 401 with `WWW-Authenticate: Bearer`. Authentication infrastructure failure returns 503 rather than treating the user as authorized.
- Tests simulate revoked tokens and remote responses. They do **not** prove that the live Supabase project rejects every copied token immediately after logout. Verify this integration behavior against a real test project before asserting that guarantee; README/PR #26 describes the intended behavior.
- CORS is configured explicitly, but it is not an authorization mechanism.

### Database behavior

`get_engine()` converts `postgres://` and `postgresql://` to `postgresql+psycopg://`, enables `pool_pre_ping`, and sets a five-second connection timeout. `get_db()` yields a session and closes it; it does **not** automatically commit. Future writes need explicit transaction handling.

`create_app(settings=...)` injects settings for app/auth configuration, but the database engine still reads cached global `get_settings()`. Tests of database behavior should override `get_db` or isolate caches/configuration explicitly; injected app settings alone do not reconfigure the database.

## 5. Actual routes and API contracts

### Frontend routes on main

| Route | Behavior |
| --- | --- |
| `/` | Auth-dependent redirect to dashboard or login |
| `/login`, `/register` | Public-only auth pages; authenticated visitors redirect |
| `/dashboard` | Protected shell and backend-verified identity; target list is still placeholder copy |
| `*` | Public Not Found page |

**Specified but not implemented:** `/forgot-password`, `/reset-password`, `/targets/new`, `/targets/:targetId`. The desired authenticated shell includes a sidebar, breadcrumbs, and active-target context; main currently has a header and content area only.

### API operations on main

| Method/path | Auth | Response |
| --- | --- | --- |
| `GET /api/health` | Public | 200 `{"status":"ok"}`; does not test database health |
| `GET /api/health/db` | Public | Runs `SELECT 1`; 200 `{"database":"ok"}` or handled SQLAlchemy failure → 503 `{"database":"unavailable"}` |
| `GET /api/me` | Bearer token | 200 `{"id":"<verified subject>","email":"<email or null>"}`; invalid/missing token → 401; auth infrastructure failure → 503 |

FastAPI's `/docs` is enabled outside production; ReDoc is disabled. Setting `ENVIRONMENT=production` disables `/docs`, but the code does not disable the default OpenAPI JSON route.

The UI standards reference `/api/targets`, `/api/targets/{id}/ingestions`, deletion, and later `/api/targets/{id}/ask`. These are **proposed contracts**, not available endpoints. No implemented review listing, ingestion, or target CRUD API exists on the inspected main branch.

## 6. Domain model, ownership, and ingestion requirements

### Required domain relationships

```text
Verified Supabase user
  └── owns AnalysisTarget (many)
        ├── contains Review (many)
        └── records IngestionRun (many)
```

This is the intended relationship model, not a complete implemented schema.

| Entity | Required semantics | Implementation status |
| --- | --- | --- |
| User identity | Stable verified Supabase subject; no application password storage | CurrentUser value object exists; no separate application User table on main |
| AnalysisTarget | Unique ID, owner, name, supported platform, source reference, creation timestamp | PR #27 proposes model and migration; absent from main |
| Review | Review text and rating; linked to intended target; preserve source metadata when available | Not implemented |
| IngestionRun | Separate attempt record/context, target association, success/failure and processing if asynchronous; optional partial success | Not implemented |

PR #27 specifically proposes `analysis_targets`: UUID `id` with `gen_random_uuid()` default; UUID `owner_id` FK to `auth.users.id` with index; `name VARCHAR(120)`; `platform VARCHAR(32)` restricted to `google_maps`; `source_url TEXT`; `created_at TIMESTAMPTZ DEFAULT now()`. Its SQLAlchemy model uses a non-native enum with a check constraint. These fields do not themselves implement authorization or URL/input validation.

### Ownership rules to preserve in every future feature

- Derive ownership from `CurrentUser.id`, never request body/query/header owner identifiers.
- Scope list queries on the backend. Never return all users' targets and filter in JavaScript.
- Authorize the parent target before reading or writing reviews, running ingestion, or performing another child operation.
- Knowing a UUID does not grant access. Check both the resource identifier and authenticated ownership.
- Denied operations must leave records unchanged and must not start provider processing.
- Keep authorization/not-found UI indistinguishable so another user's target is not disclosed.
- In future Q&A, restrict retrieval, prompts, caches, and responses to the authorized active target.
- Test with two distinct users and targets. Authentication success alone does not establish tenant isolation.
- Do not assume Supabase RLS exists or protects direct SQLAlchemy access. No RLS policy is committed on main or in the inspected target migration; the RLS/backend enforcement decision remains unresolved in PR #24.

### Target validation baseline

The UI document calls for a trimmed name of 1–120 characters and a valid HTTPS Google Maps business URL. Listed source forms include `www.google.com/maps/...`, `google.com/maps/...`, `maps.google.com/...`, `maps.app.goo.gl/...`, and `goo.gl/maps/...`.

Validate at the authoritative backend boundary and mirror errors in the UI. Test missing name, missing source, malformed input, and valid input. When implementing host checks, parse URLs and compare allowed hosts/path rules; do not use a substring match that accepts lookalike domains. Resolve provider/redirect behavior separately from basic input validity.

### Ingestion flow to implement

1. Authenticate the request and authorize its existing target.
2. Validate required source information before starting work.
3. Record the attempt separately from persisted reviews.
4. Obtain real representative review records through a documented provider/import adapter.
5. Normalize text and rating; preserve optional source ID, reviewer name, date, review URL, and useful metadata.
6. Handle malformed records consistently without corrupting valid data; missing text and missing/invalid ratings need explicit tests.
7. Persist normalized reviews under the correct target with explicit transaction/error handling.
8. Record and return the actual result. Show safe errors, retain previously valid reviews, and log diagnostic information without secrets.

Never silently replace failed ingestion with sample reviews. Tests should use deterministic fixtures/mocks, not depend entirely on Google Maps or a live provider. Duplicate source identifiers are worth preserving, but sophisticated deduplication/re-ingestion is not a Sprint 1 requirement.

The UI vocabulary is no run → **Not ingested**, `processing` → **Ingesting**, `succeeded` → **Ingested**, optional `partial` → **Partially ingested**, `failed` → **Failed**. Counts and statuses must come from persisted backend results. Detailed analytics belong to Sprint 2.

CSV column names (`rating`, `review_text`), file size limits, review caps, provider choice, and sync/async execution details are not finalized implemented contracts. Keep them explicit when implementing #20/#21/#23 instead of silently treating UI examples as a completed API specification.

## S1-020 source-adapter update (2026-11-02, branch work)

The selected implementation for S1-020 is supplied-export CSV import. A pure
`app.reviews.csv_source.parse_csv_reviews` function separates record extraction
from HTTP/UI/persistence and preserves raw text, rating, and optional metadata.
The route authorizes the parent before calling it; structural source failures
return safe 422 without recording an attempt. Normalization and existing database
transactions remain separate. Test fixtures are explicitly synthetic and never
loaded by application code. See [the approach](docs/review-ingestion-approach.md)
and [CSV contract](docs/csv-import-format.md), including S1-019/S1-021 integration
notes. URL-provider collection remains unimplemented; provider environment values
are reserved placeholders, not required settings for this import path.

## 7. Local setup and configuration

Run backend commands **inside `backend/`**: Pydantic reads `.env` relative to the working directory. Frontend commands run inside `frontend/`. Use separate terminals.

### Backend (Linux/macOS/WSL)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
cp .env.example .env
# Fill in local configuration, then:
uvicorn app.main:create_app --factory --reload --port 8010
```

On Windows PowerShell, the README uses `py -3.13 -m venv .venv`, `.\.venv\Scripts\Activate.ps1`, and `Copy-Item .env.example .env`. Use Python 3.12+ from a supported installation; the README excludes MSYS2/MinGW Python for Ruff installation.

### Frontend (second terminal, from repository root)

```bash
cd frontend
npm ci
cp .env.example .env
# Fill in public configuration, then:
npm run dev
```

Frontend normally serves at `http://localhost:5173`, backend at `http://localhost:8010`, local Swagger at `http://localhost:8010/docs`. If changing the backend port, update `VITE_API_BASE_URL`; if changing the frontend origin, update CORS and Supabase redirect configuration.

Use `npm ci` for a reproducible existing checkout. `npm install` is the README's first-install command and is appropriate when intentionally changing dependencies; review and commit resulting lockfile changes.

### Backend environment

| Variable | Requirement/behavior |
| --- | --- |
| `ENVIRONMENT` | `local` (default), `test`, or `production` |
| `DATABASE_URL` | Required secret PostgreSQL connection string; stored as Pydantic SecretStr |
| `CORS_ORIGINS` | Required non-empty comma-separated frontend origins |
| `SUPABASE_URL` | Required project URL; issuer/JWKS derived from it |
| `SUPABASE_PUBLISHABLE_KEY` | Required public publishable/anon key used in server session checks; `sb_secret_` rejected |
| `REVIEW_PROVIDER_API_KEY` | Future server-side secret placeholder for #20; not read by Settings yet |
| `REVIEW_MAX_PER_RUN` | Future cap placeholder for #20; not read by Settings yet |

### Frontend environment

| Variable | Purpose |
| --- | --- |
| `VITE_API_BASE_URL` | FastAPI base URL, without `/api` suffix |
| `VITE_SUPABASE_URL` | Public Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Public anon/publishable key only |

All three are required. Every `VITE_*` variable is potentially browser-visible. The config guard examines all string-valued `VITE_*` settings for `sb_secret_` keys and JWTs whose role is `service_role`; this is not a general-purpose secret scanner. Backend key validation currently only checks the `sb_secret_` prefix, so do not infer equivalent legacy service-role rejection there.

Never commit real `.env` files, credentials, passwords, provider/LLM secrets, or tokens. Keep `.env.example` in sync with configuration changes. Do not log raw tokens or database URLs; safe client messages and redacted technical logging are separate concerns.

### Supabase setup

Use the team's project; enable the Email auth provider and configure email confirmation. Set the local Site URL and allowed redirect URLs, including deployment URLs when applicable. Use asymmetric ECC/RSA signing keys compatible with the backend's allowed JWT algorithms. Copy public keys into the public-key settings and the database connection string into backend configuration only. No production credentials were inspected or tested during this research.

### Migrations

Add ordered SQL files such as `0001_create_analysis_targets.sql` to `backend/migrations/`. Never edit an already-applied shared migration; add another. Apply with the Supabase SQL Editor or an explicitly configured `psql` session according to the migration README. A value in backend `.env` is not automatically exported to a shell running `psql`.

Do not auto-apply migrations as part of a documentation or code-inspection task. Test PostgreSQL-specific schema behavior against PostgreSQL; SQLite cannot establish equivalence for cross-schema auth FKs, server defaults, or timezone handling.

## 8. Engineering conventions and UI standards

Follow the existing layer boundaries. Add routes under `backend/app/api/` and register them in `create_app`; keep authentication in the shared dependency/verifier. Keep source-specific ingestion parsing separate from UI and persistence. Do not invent a service/repository framework simply because one is common elsewhere.

Python uses snake_case modules/functions, PascalCase classes, typed interfaces, Ruff E/F/I rules, 88-character lines, and the Ruff formatter targeting Python 3.12. Frontend uses typed function components, PascalCase component/page files, camelCase utilities, type imports, single quotes, and no semicolons in existing source. oxlint checks React/TypeScript/Oxc rules, with hooks errors and component-export warnings. There is no committed frontend formatter command on main; do not claim Prettier enforcement exists.

Keep API calls in `frontend/src/lib/api/`, shared messages in `messages.ts`, auth behavior in `lib/auth/`, shared components in their existing folders. Extend reusable components instead of adding duplicate page-specific variants. Review dependency/API choices against authoritative documentation when changing integrations; retain the project's resolved versions unless the task needs an update.

Read the complete UI/UX context document for any screen change. Essential conventions:

- Calm analytics-oriented layout; analysis workspace is the central screen.
- Target name, Google Maps badge, source, and ingestion status remain visible on target-scoped screens.
- Desired shell: 56px header, 240px desktop sidebar, 1200px main maximum; desktop/tablet/mobile padding 32/24/16px. Auth forms use a centered 400px card.
- Use CSS tokens, including primary indigo `--color-primary`; do not hard-code component colors. Inter/system sans; body 14/20, H1 24/32, H2 20/28, H3 16/24. Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64px.
- One H1 per page; sentence-case, verb-first actions; one primary action per region. Buttons perform actions; links navigate.
- Persistent labels, required markers, helper/error text, `aria-invalid` and `aria-describedby`; client and backend validation; focus the first invalid field. Preserve non-password input on failure.
- Explicit loading, empty, success, and error states; disable submitting actions; keep existing reviews visible after a failed ingestion.
- Never render raw Supabase/FastAPI/SQL errors or exception messages. Map errors to shared copy. Render review text as text, never raw HTML.
- Status uses text as well as color. Keyboard operation, visible focus, semantic controls, reduced-motion support, and appropriate focus management are required.
- Check UI at 1280px, 768px, and 375px widths. Follow the document's UI PR checklist.
- Reuse documented terms: Analysis target, Dashboard, Analysis workspace, Ingest reviews, Google Maps, Log in/Log out/Register.

The standards describe a destination, not the current component inventory: sidebar, toast provider, dialogs, target cards, status badges, URL fields, review lists, and workspace tabs remain to be built. Existing `TextField` supports only text/email/password, not URL or blur callbacks; existing `Alert` supports danger/success/info, not warning. Implement needed capabilities deliberately.

## 9. Tests, quality commands, and CI

### Backend checks (from backend with virtualenv active)

```bash
python -m ruff check .
python -m ruff format --check .
python -m compileall -q app tests
python -c "from app.main import create_app"
python -m pytest -ra
```

The import/build smoke check does not start the app or prove external configuration works. Focused examples: `python -m pytest tests/test_auth.py` and `python -m pytest tests/test_session_checker.py`.

### Frontend checks (from frontend)

```bash
npm run lint
npm run build
npm test
```

Build runs `tsc -b && vite build`; tests run `vitest run`. `npm run test:watch` is available for iteration. There is no `npm run typecheck`, root test command, or browser end-to-end suite on main.

### Existing coverage and boundaries

- Backend fixtures generate EC-signed test JWTs, inject a static JWKS source and fake session checker, and isolate settings from environment variables.
- Auth tests cover valid identity, missing/malformed/expired tokens, wrong claims/signing keys, unknown key ID, rejected HS256, spoofed client identity, remote outage, simulated logout, and rejection before contacting the provider.
- Session-checker tests mock `urllib.request.urlopen` and cover outbound headers, remote rejection, server failure, DNS/network failure, and timeout.
- Health tests override `get_db`; they check successful/failed database responses and CORS, not a real PostgreSQL connection.
- Config tests cover required values, allowed environments, database secret masking, URL conversion, and frontend secret-key guards.
- UI tests use MemoryRouter, fake Supabase auth, and mocked fetch for routing, login, registration, validation, password reveal, logout, session changes, and safe error mapping.
- No main-branch tests yet prove target/review tenant isolation, real ingestion, real migrations, or a live Supabase session lifecycle.

For domain work, add behavioral tests for both success and failure, two-user isolation, rejected mutations leaving state unchanged, correct target association, malformed records, and failed ingestion preserving existing reviews. Keep provider calls deterministic in ordinary unit tests.

### CI and merge policy

CI triggers on every pull request, pushes to `main`, and manual dispatch. Jobs are named **Frontend**, **Backend**, and **Secrets**. It uses Node 22/Python 3.12, cancels superseded runs per ref, and has read-only contents permission.

Secrets checks reject tracked `.env` files other than `.env.example` and scan full history with checksum-verified gitleaks 8.30.1. Removing a secret in a later commit does not remove exposure; rotate it and follow history remediation practices.

The README requires PRs, successful required checks, up-to-date branches, and no bypass. However, the inspected GitHub branches response reported **`main.protected = false`**. Treat merge enforcement as a configuration gap to verify, not a guarantee supplied by the CI YAML. Do not change repository settings as an incidental implementation action.

Verified remote evidence: [CI run 41169689439](https://github.com/varshanarayanann/ReviewLensAI/actions/runs/41169689439) for the inspected main SHA completed successfully, including all three jobs. This is historical remote evidence, not a new local test run. During this documentation task no application suites were rerun; Node was unavailable in the shell, and no live Supabase/database/provider integration was exercised.

## S1-019 handoff update (2026-11-02, branch work)

The independent ingestion handoff retains the current CSV source mechanism.
`read_csv_source` runs only after parent authorization and rejects missing or
unusable CSV structure before an attempt is recorded. Requests accept only
`csv_text`; required headers, 1–1,000 records, and a 1,000,000 UTF-8 byte limit
are documented in [the CSV contract](docs/csv-import-format.md). Normalization
failures still produce recorded failed runs, while source rejection changes no
stored records. See [the handoff](docs/handoffs/s1-019-ingestion.md) for branch
provenance and S1-018 integration notes. No new PR is created by this handoff,
and primary URL/provider collection remains separate work.

## 10. Full Sprint 1 work map

Board snapshot: **23 items**, all visible groups fully paginated: Backlog 10, Ready 0, In progress 4, In review 3, Done 6. Story number matches issue number in this snapshot. Read the full issue/CSV body for acceptance criteria; this table summarizes responsibility and outcome.

| Story / issue | Outcome | Assignee | Board state |
| --- | --- | --- | --- |
| [S1-001](https://github.com/varshanarayanann/ReviewLensAI/issues/1) | Engineering coding standards context | varshanarayanann | Backlog |
| [S1-002](https://github.com/varshanarayanann/ReviewLensAI/issues/2) | UI/UX standards context | amreenbhatia1 | Done |
| [S1-003](https://github.com/varshanarayanann/ReviewLensAI/issues/3) | Data/security guardrails context | JasmineG8493 | In review |
| [S1-004](https://github.com/varshanarayanann/ReviewLensAI/issues/4) | AI-assisted development/review context | bhavss05 | Done |
| [S1-005](https://github.com/varshanarayanann/ReviewLensAI/issues/5) | Structure and repeatable local workflow | amreenbhatia1 | Done |
| [S1-006](https://github.com/varshanarayanann/ReviewLensAI/issues/6) | Quality, formatting, automated test tooling | bhavss05 | Done |
| [S1-007](https://github.com/varshanarayanann/ReviewLensAI/issues/7) | PR CI and merge gate | amreenbhatia1 | In review |
| [S1-008](https://github.com/varshanarayanann/ReviewLensAI/issues/8) | Environment and secret management | amreenbhatia1 | Done |
| [S1-009](https://github.com/varshanarayanann/ReviewLensAI/issues/9) | Managed authentication | amreenbhatia1 | Done |
| [S1-010](https://github.com/varshanarayanann/ReviewLensAI/issues/10) | Protect frontend routes and backend operations | nidhisakpal | In progress |
| [S1-011](https://github.com/varshanarayanann/ReviewLensAI/issues/11) | Assign ownership from verified identity | varshanarayanann | Backlog |
| [S1-012](https://github.com/varshanarayanann/ReviewLensAI/issues/12) | Deny cross-user target read/mutation | bhavss05 | In progress |
| [S1-013](https://github.com/varshanarayanann/ReviewLensAI/issues/13) | Deny cross-user reviews/ingestion | varshanarayanann | Backlog |
| [S1-014](https://github.com/varshanarayanann/ReviewLensAI/issues/14) | Persist AnalysisTarget and owner relation | JasmineG8493 | In review |
| [S1-015](https://github.com/varshanarayanann/ReviewLensAI/issues/15) | Create target through UI | bhavss05 | Backlog |
| [S1-016](https://github.com/varshanarayanann/ReviewLensAI/issues/16) | Authoritative target input validation | nidhisakpal | In progress |
| [S1-017](https://github.com/varshanarayanann/ReviewLensAI/issues/17) | List only my targets | varshanarayanann | Backlog |
| [S1-018](https://github.com/varshanarayanann/ReviewLensAI/issues/18) | Open target workspace with explicit context | JasmineG8493 | Backlog |
| [S1-019](https://github.com/varshanarayanann/ReviewLensAI/issues/19) | Authorize and submit ingestion | JasmineG8493 | Backlog |
| [S1-020](https://github.com/varshanarayanann/ReviewLensAI/issues/20) | Extract/import real source reviews | varshanarayanann | Backlog |
| [S1-021](https://github.com/varshanarayanann/ReviewLensAI/issues/21) | Normalize review text/rating/metadata | JasmineG8493 | Backlog |
| [S1-022](https://github.com/varshanarayanann/ReviewLensAI/issues/22) | Persist reviews with target ownership | bhavss05 | Backlog |
| [S1-023](https://github.com/varshanarayanann/ReviewLensAI/issues/23) | Record and display ingestion result | nidhisakpal | In progress |

A useful implementation dependency order (inferred from acceptance criteria, not an official schedule) is auth/protection → target model/ownership/validation → target create/list/workspace → authorized ingestion → extraction/normalization → persistence/result reporting. Cross-user tests must accompany each new data boundary rather than being postponed until the end.

Business-rule references group around auth (S1-BR-001–006), ownership (007–010), secrets (011), targets (012–017), authorized ingestion (018–019), normalization/persistence (020–022), and outcomes/failure handling (023–026). An earlier UI document version cited 027 for CSV recovery, but no Sprint 1 ticket references it. These are a navigation aid, not a reconstructed canonical rules document.

## 11. Branches, PRs, and unmerged work

| Ref / PR | Observed contents and implications |
| --- | --- |
| `main` at `aeb68cc` | Inspected working baseline |
| `Amreens-branch` at `fbc4857` | Auth/foundation work incorporated by merged PRs #25 and #26 |
| [PR #24](https://github.com/varshanarayanann/ReviewLensAI/pull/24), `Jasmine-branch` at `df520bb` | Open; proposes `docs/context/data-security-guardrails.md`. Covers ownership, secrets, cross-user tests, AI context isolation. Some decisions/config descriptions remain provisional |
| [PR #27](https://github.com/varshanarayanann/ReviewLensAI/pull/27), `S1-014-analysis-target` at `f926601` | Open; model, first SQL migration, two persistence tests. PR reports 44 backend tests passing; SQLite tests do not verify real PostgreSQL migration/auth schema |
| `Bhavyaa-branch` at `dd66e66` | Unmerged S1-004/S1-006 work: `AI_ASSISTED_DEVELOPMENT.md`, `DEVELOPMENT.md`, root pytest/Ruff config, extracted `scripts/import_sprint_issues.py`, five importer tests, simplified importer workflow. No corresponding PR in the inspected PR list |

The Bhavyaa branch derives from an earlier base and does not contain the current application tree. Its `DEVELOPMENT.md` says the importer is the only executable code; that is branch-local historical context, not today's main architecture. When integrating, preserve the newer frontend/backend files and CI. Reconcile overlapping `.gitignore` and importer workflow changes; add root tooling checks to CI without replacing application checks.

The branch-only AI policy names Copilot as default, describes review/dependency validation, requires test evidence and AI-session disclosure/retention with a PR, and calls for additional review on security-sensitive changes. It is not merged policy on main at this snapshot. The user's explicit authorization for the current tool/task governs this session; do not use that draft to demand redundant approval. If adopting the document, retain the project context and update stale assumptions rather than silently treating it as already integrated.

Do not merge or cherry-pick teammates' work merely to make documentation match. Recheck PR status and coordinate changes touching the same files.

## 12. Issue-import automation

`Import Sprint Issues` is a manual workflow with `csv_path` defaulting to `Sprint1Issues.csv` and `dry_run` defaulting to true. It requires CSV columns `story_id,title,body,labels,sprint`, handles UTF-8 BOM, reads comma-separated labels, paginates existing issues/labels, excludes PRs, skips exact existing titles, creates missing labels/issues when not dry-running, and writes a workflow summary.

Its permissions are `contents: read` and `issues: write`; it uses the workflow's GitHub token. It does not implement review ingestion, automatically assign team members, or add issues to the project board. The `sprint` column is required input but not separately converted into a milestone/project field. Renaming an issue title can bypass exact-title duplicate detection. Do not run the importer against GitHub unless issue creation is part of the requested task.

## 13. Known gaps and agent working checklist

Before implementing a story:

1. Read current git status, the active story/CSV requirements, relevant context, and affected tests. Recheck open PRs and branch-only work for overlap.
2. Distinguish required new behavior from existing implementation. Target/review/ingestion endpoints and tenant isolation are not already available just because the README describes them.
3. Preserve verified identity, backend ownership checks, safe user errors, real-data behavior, and deterministic test boundaries.
4. Make a focused change, update configuration examples/docs when contracts change, and run relevant quality checks. Report unrun checks and external integration limits accurately.
5. Review the complete diff and provide concrete test evidence in the PR. Include AI assistance disclosure/transcript or a sanitized prompt-and-verification summary when following the branch AI-review policy. Do not commit raw session logs by default.
6. Update this guide's snapshot and implemented/planned distinctions when work merges. Do not alter board states, close issues, publish, or change deployment settings as an incidental documentation action.

Key unresolved items to keep visible:

- Engineering standards #1 have no dedicated document on main; this guide summarizes observed conventions without claiming that story was approved or closed.
- Done stories #4/#6 have branch-only artifacts; application lint/tests exist on main, but root importer tests/AI policy do not.
- #7 CI exists and passes historically, while merge protection was reported disabled.
- #10 has baseline dashboard and `/api/me` protection; future domain routes still require protection and tests.
- No target/review/run schema on main; PR #27 still needs real PostgreSQL verification.
- No selected provider adapter, review normalization/persistence, complete CSV schema, ingestion caps, or run-processing implementation.
- No committed tenant RLS policy, cross-user domain tests, or proven live logout-token invalidation test.
- UI spec exceeds implementation: password reset, sidebar, target/workspace pages, shared UI inventory, responsive requirements, and several form behaviors remain unfinished.
- No verified live deployment or end-to-end system test.

Research basis: the complete tracked main source/config/test tree, all Sprint 1 issue bodies and CSV, public project board data (all 23 items), repository issue/PR metadata, the sole issue discussion on #20, both open PR diffs, all listed branch heads and relevant unique branch work, and the main-commit CI job results. Authenticated Projects API access lacked `read:project`; public board HTML supplied the board snapshot instead. No private course documents or live service configuration were assumed.

## S1-018 handoff update (2026-11-02, branch work)

The dedicated handoff branch continues the original S1-018 workspace foundation
and merges current main into that feature branch. There is one workspace route,
an additive `platform` field on the authorized target-read contract, persisted
status retrieval, and working CSV import. Missing/forbidden presentation is
identical, and route/account changes clear stale state. See
[the handoff](docs/handoffs/s1-018-workspace.md) for provenance, test evidence,
scope limits, and commands for the original author to update draft PR #30.
No new PR is created for this handoff; main and the original remote branch are
not updated. This branch supersedes the snapshot's unavailable workspace status.

## Local implementation update (2026-11-01, unmerged)

The original main snapshot above predates the current local Nidhi changes. See
[docs/nidhi-ticket-status.md](docs/nidhi-ticket-status.md) for current delivery,
branch provenance, validation and outstanding dependencies. Local code now adds
protected target creation/read APIs, authoritative input validation, persisted
CSV ingestion runs/reviews, latest-result retrieval, and protected browser forms.
Primary URL ingestion and real PostgreSQL migration verification remain pending.


### S1-017 target-list update (2026-11-02, branch work)

`GET /api/targets` returns only the verified user's persisted targets, filtered
by owner in SQL and ordered by `created_at DESC, id DESC`. Response fields are
`id`, `name`, `platform`, `source_url`, and `created_at`. The Dashboard uses typed
API calls and shared target cards with loading/empty/error/retry states; account
changes clear old list state and stale responses are ignored. See
[README — My analysis targets](README.md#my-analysis-targets-s1-017).
Backend isolation tests live in `backend/tests/test_target_listing.py` and reuse
the SQLite/PostgreSQL fixture; dashboard tests are colocated with the page.
This branch supersedes the historical inventory's placeholder-dashboard and
missing-list-endpoint descriptions without implying it is already merged.

### S1-023 verification update (2026-11-02)

PR #28 is merged. Actual SQL migrations and ingestion outcome transactions now
have PostgreSQL integration coverage in `backend/tests/test_target_workflow.py`.
Set `TEST_POSTGRES_URL` to a disposable server with database-creation permission;
the tests create/drop isolated databases. Backend CI supplies PostgreSQL 18.
Hosted Supabase auth remains mocked; do not describe this as live Supabase testing.
S1-023 acceptance is satisfied by CSV ingestion results; primary URL-provider
integration remains S1-020 work, not an absolute prerequisite for S1-023 closure.

### S1-013 authorization update (2026-11-02, branch work)

`GET /api/targets/{target_id}/reviews` authorizes the parent with the existing
`owned` helper before querying target-scoped reviews. It returns a JSON array of
`id`, `target_id`, `run_id`, `review_text`, and `rating`, ordered by review UUID;
`limit` defaults to 50 (1–100), and `offset` defaults to 0 (nonnegative).
See [README — Review and ingestion authorization](README.md#review-and-ingestion-authorization-s1-013)
for the child-operation contract. Direct review mutation APIs are not exposed;
CSV ingestion remains the only implemented write path. Two-user tests in
`backend/tests/test_target_workflow.py` cover data isolation and denied operations
leaving all stored rows unchanged on SQLite and PostgreSQL. This supersedes the
older snapshot's statement that review listing is unimplemented when this branch
is present; it does not imply a merged release or frontend review-list UI.
