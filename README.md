# ReviewLens AI

Direct Google Maps ingestion is available through Apify. Add `APIFY_API_TOKEN`
to the ignored backend environment, restart the API, and use **Ingest reviews**
in a target workspace. See [Google Maps collection](docs/google-maps-ingestion.md)
for setup, per-run limits, and provider requirements.

A multi-user Review Intelligence Portal (CS 490 capstone). Users create analysis
targets for Google Maps businesses, ingest their reviews, and (from Sprint 2) ask
questions grounded only in those reviews.

## Repository structure

Before modifying code, read the [Engineering Coding Standards](docs/context/engineering-coding-standards.md)
(S1-001). For screen changes, also follow the [UI/UX Standards](docs/context/ui-ux-standards.md).

| Path | Responsibility |
| --- | --- |
| `frontend/` | React + TypeScript single-page app (Vite). UI only; talks to the backend over HTTP. |
| `backend/` | Python FastAPI API: authentication checks, ownership rules, ingestion, persistence. |
| `backend/app/config.py` | All backend configuration, loaded from environment variables / `backend/.env`. |
| `backend/app/db.py` | Database connection (PostgreSQL on Supabase) and request-scoped sessions. |
| `backend/migrations/` | Version-controlled SQL migrations for the database schema. |
| `docs/` | Team context documents (UI/UX standards, design notes). |
| `.github/workflows/` | GitHub Actions: `ci.yml` (pull request checks), `import-sprint-issues.yml`. |

| Concern | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite, Vitest, oxlint |
| Backend | Python 3.12+, FastAPI, SQLAlchemy, pytest, Ruff |
| Database | PostgreSQL (Supabase) |
| Authentication | Supabase Auth |
| Deployment (Sprint 3) | Netlify (frontend), Render (backend) |

## Prerequisites

- **Node.js 22+** (includes npm)
- **Python 3.12+** from python.org. On Windows use the `py` launcher (`py -3.12` or `py -3.13`).
  The MSYS2/MinGW Python cannot install Ruff and is not supported.
- **Git**
- Access to the team's **Supabase project** (ask a teammate to invite you) for the
  database connection string and API keys.

## First-time setup

### 1. Backend

```powershell
cd backend
py -3.13 -m venv .venv                 # macOS/Linux: python3 -m venv .venv
.\.venv\Scripts\Activate.ps1           # macOS/Linux: source .venv/bin/activate
python -m pip install -r requirements-dev.txt
Copy-Item .env.example .env            # macOS/Linux: cp .env.example .env
```

Edit `backend/.env` and fill in the values (see [Environment variables](#environment-variables)).

### 2. Frontend

```powershell
cd frontend
npm install
Copy-Item .env.example .env            # macOS/Linux: cp .env.example .env
```

Edit `frontend/.env` and fill in the Supabase values. Change `VITE_API_BASE_URL`
if your backend does not run on `http://localhost:8010`.

### 3. Supabase Auth

Accounts, passwords, and sessions are managed by Supabase Auth; ReviewLens never
stores passwords. One team member sets up the shared Supabase project:

1. **Authentication > Sign In / Providers > Email**: enable the Email provider.
   Keep **Confirm email** on (recommended) so new accounts must confirm their address.
2. **Authentication > URL Configuration**: set **Site URL** to
   `http://localhost:5173` for local development and add the deployed Netlify URL
   (for example `https://<site>.netlify.app/login`) to **Redirect URLs**.
3. **Project Settings > API Keys**: make sure the project uses the new
   asymmetric **JWT signing keys** (ECC or RSA). The backend verifies login tokens
   with the project's public keys at `/auth/v1/.well-known/jwks.json`, so it needs
   no Supabase secret.
4. Copy the values into your `.env` files:
   - `backend/.env`: `SUPABASE_URL` = the Project URL and
     `SUPABASE_PUBLISHABLE_KEY` = the publishable key.
   - `frontend/.env`: `VITE_SUPABASE_URL` = the Project URL and
     `VITE_SUPABASE_ANON_KEY` = the anon or publishable key.
     Never use the service-role or `sb_secret_` key.

## Public demo deployment (S3-020)

Use the same release branch for the Netlify frontend and Render API. The team’s
Supabase project supplies the database and login sessions.

1. In Netlify, import the GitHub repository and select the release branch. The
   root [Netlify configuration](netlify.toml) builds the Vite app from
   `frontend/` and serves React routes such as `/targets/:id` on direct visits.
   Record the assigned HTTPS site origin for the API and Supabase settings.
2. In Render, create a Blueprint from that branch and the root
   [Render configuration](render.yaml). Supply the production Supabase session
   pooler `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_PUBLISHABLE_KEY` in the
   Render dashboard. Set `CORS_ORIGINS` to the exact Netlify HTTPS origin.
   Configure `APIFY_API_TOKEN` for ingestion. For Q&A, supply the provider's
   key as `OPENAI_API_KEY`, its HTTPS `LLM_BASE_URL`, and a Responses-compatible
   `LLM_MODEL` from the same account during the initial Blueprint sync. Use
   `https://api.openai.com/v1` for OpenAI or the provider's own base URL for
   a compatible service. Verify that the
   release database has the migrations through `0010`; apply any outstanding
   migrations in order using the [migration guide](backend/migrations/README.md).
3. In Netlify’s build environment set `VITE_API_BASE_URL` to the assigned
   Render HTTPS origin, and `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
   to the public values for the same Supabase project. Trigger a new build so
   Vite bundles these values. Set Supabase Auth’s Site URL to the production
   Netlify origin and allow its exact `/login` callback.
4. From the public URLs, check that the API returns 200 at `/api/health` and
   `/api/health/db`, and 401 at `/api/me` before login. With a demo account,
   reopen a saved analysis by its direct URL, ingest and refresh reviews, check
   the summary and review list, ask a grounded question and an out-of-scope
   question, reload the saved history, and download both exports. Verify the
   analysis is inaccessible to a second account. Record the public frontend URL
   and the deployed revision on #109 after verifying the live workflows.

For the Action Tracker release, follow the [S3-030 migration and verification
runbook](docs/action-tracker-release.md). It covers the schema checks, same-revision
deployment, two-account workflow, and existing-feature smoke checks.

The service settings follow the hosts’ documented FastAPI and Vite deployment
conventions. [Render FastAPI guide](https://render.com/docs/deploy-fastapi) ·
[Netlify Vite guide](https://docs.netlify.com/build/frameworks/framework-setup-guides/vite/)

## Running locally

Use two terminals.

**Terminal 1 - backend** (http://localhost:8010, API docs at http://localhost:8010/docs):

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
uvicorn app.main:create_app --factory --reload --port 8010
```

**Terminal 2 - frontend** (http://localhost:5173):

```powershell
cd frontend
npm run dev
```

Open http://localhost:5173. Logged-out visitors land on **Log in**; use
**Register** to create an account. After logging in, the dashboard shows
**Logged in as &lt;your email&gt;**, which the backend confirms by verifying your
login token. **Log out** is in the header.

Quick checks:

- `GET http://localhost:8010/api/health` returns `{"status":"ok"}`.
- `GET http://localhost:8010/api/me` returns `401` without a login token, and
  `{"id": "...", "email": "..."}` with `Authorization: Bearer <access token>`.
- `GET http://localhost:8010/api/health/db` returns `{"database":"ok"}` when
  `DATABASE_URL` is correct, or `503 {"database":"unavailable"}` when it is not.

If port 8010 is already in use, start the backend with another port and set
`VITE_API_BASE_URL` to that URL in `frontend/.env`.

## Review and ingestion authorization (S1-013)

Review ownership is inherited through `AnalysisTarget.owner_id`. Every implemented
child operation authenticates the caller and checks the parent target by both ID
and verified owner before accessing review data or starting ingestion:

| Operation | Contract |
| --- | --- |
| `GET /api/targets/{target_id}/reviews` | Returns only that owned target's persisted reviews as a JSON array. Each record contains `id`, `target_id`, `run_id`, `review_text`, and `rating`. |
| `POST /api/targets/{target_id}/ingestions` | Creates reviews through CSV ingestion only after parent authorization. |
| `GET /api/targets/{target_id}/ingestions/latest` | Returns only the authorized target's latest ingestion result. |

Review listing uses UUID order for deterministic paging: `limit` defaults to 50
(1–100 allowed), and `offset` defaults to 0 (nonnegative). An owned target with no
reviews returns `[]`. Missing and inaccessible targets both return
`404 {"detail":"Analysis target not found."}`; missing/invalid authentication
returns 401. Identity/target query parameters do not override the authenticated
user or path target. Direct review creation, editing, and deletion endpoints are
not exposed; ingestion is the only implemented review-write operation.

Two-user regression tests in `backend/tests/test_target_workflow.py` verify reads,
ingestion denial before CSV processing, unchanged stored targets/reviews/runs
after denial, unavailable direct writes, and authentication requirements. They
run against SQLite and PostgreSQL using the existing disposable-database fixture.

## Quality checks

Run these before opening a pull request.

**Backend** (from `backend/`, with the virtual environment active):

```powershell
python -m ruff check .
python -m ruff format --check .
python -m pytest --cov --cov-report=xml --cov-report=term
diff-cover coverage.xml --compare-branch=origin/main --fail-under=80
```

**Frontend** (from `frontend/`):

```powershell
npm run lint
npm run test:coverage
..\backend\.venv\Scripts\diff-cover.exe coverage\cobertura-coverage.xml --compare-branch=origin/main --fail-under=80
npm run build
```

Run `git fetch origin` before the `diff-cover` commands so they compare against
the current `main`.

## My analysis targets (S1-017)

The protected Dashboard loads `GET /api/targets` with the current bearer token.
The backend applies `AnalysisTarget.owner_id == CurrentUser.id` in its SQL query;
it never sends all users' targets to the browser for filtering. Identity headers
or query parameters cannot override the verified owner. Missing/invalid tokens
return 401, while an authenticated user with no targets receives `[]`.

The response is a JSON array containing `id`, `name`, `platform`, `source_url`,
and `created_at`, ordered newest first (UUID descending breaks timestamp ties).
It contains all of the current user's targets, without a hidden page limit.
Cards show the name, Google Maps platform, source reference, and created date;
selecting a card opens `/targets/:targetId`. Loading, empty, safe error/retry,
and expired-session states are implemented. Changing accounts or API configuration
remounts the list, and late responses from the previous account are ignored.

The list does not add target deletion, ingestion statistics, or workspace redesign.
Tests cover two-user persisted isolation on SQLite/PostgreSQL and dashboard
navigation, failures, and session changes using deterministic fixtures.

## Continuous integration

`.github/workflows/ci.yml` runs automatically on every pull request, on every push
to `main`, and on demand from the Actions tab. `Frontend` and `Backend` each run
lint, build, and unit tests for one part of the repo:

| Check | Lint | Build | Unit tests | Changed-code coverage (pull requests) |
| --- | --- | --- | --- | --- |
| `Frontend` | `npm run lint` (oxlint) | `npm run build` (TypeScript type check + Vite build) | `npm run test:coverage` (Vitest) | `diff-cover`, 80% of changed lines |
| `Backend` | `ruff check` + `ruff format --check` | `compileall` + import of `app.main` | `pytest --cov` | `diff-cover`, 80% of changed lines |

The coverage gate fails a pull request when fewer than 80% of the lines it adds or
changes are run by tests. See [Changed-code coverage gate](docs/coverage-gate.md)
for the policy, exclusions, and how to run it locally (S2-001).

`Secrets` fails if any `.env` file (other than `.env.example`) is committed, and
scans the full git history with [gitleaks](https://github.com/gitleaks/gitleaks)
for leaked keys, tokens, and passwords. If it fails, remove the secret **and
rotate it** in the provider's dashboard; deleting it from a later commit does not
remove it from history.

Any failing step fails its check. Open the failed check on the pull request to
see which step failed; Ruff problems are also annotated on the changed lines.

### Merge protection

`main` must be protected so pull requests cannot be merged while a check fails.
A repository admin sets this in **Settings > Branches > Add branch protection rule**
(or **Settings > Rules > Rulesets**) for `main`:

- Require a pull request before merging.
- Require status checks to pass before merging: `Frontend`, `Backend`, `Secrets`.
- Require branches to be up to date before merging.
- Do not allow bypassing the above settings.

A check name only appears in that list after the workflow has run once, so open
a pull request first. When new code areas are added (for example the repo tooling
in `scripts/` and `tests/` from S1-006), add their lint, build, and test steps to
`ci.yml` in the same pull request and mark any new job as required.

## Environment variables

Real values live only in `backend/.env` and `frontend/.env`, which are git-ignored.
The committed `.env.example` files list every required name. Never commit secrets.

### Backend (`backend/.env`) - server-side only

| Name | Required | Description |
| --- | --- | --- |
| `ENVIRONMENT` | No (default `local`) | `local`, `test`, or `production` |
| `DATABASE_URL` | Yes | **Secret.** Postgres connection string from Supabase Dashboard > Connect (Session pooler) |
| `CORS_ORIGINS` | Yes | Comma-separated frontend origins allowed to call the API, e.g. `http://localhost:5173` |
| `SUPABASE_URL` | Yes | Supabase project URL, e.g. `https://<project-ref>.supabase.co`. Used to fetch the public keys that verify login tokens |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase publishable (or anon) key, the same public value as `VITE_SUPABASE_ANON_KEY`. Used to confirm with Supabase Auth that a login session is still active, so a token stops working as soon as its user logs out. The backend refuses an `sb_secret_` key here |
| `OPENAI_API_KEY` | No | **Secret.** Enables review-grounded Q&A through OpenAI or a compatible provider. Without it, nonempty Q&A returns a safe 503. Set it only in `backend/.env`; review content is sent to the configured provider when a question is asked |
| `LLM_BASE_URL` | No | HTTPS base URL for a Responses-API-compatible provider, e.g. `https://api.x.ai/v1` or `https://api.groq.com/openai/v1`. Unset uses OpenAI |
| `LLM_MODEL` | No | Provider model name, e.g. `grok-4.7` or `openai/gpt-oss-120b`. Unset uses `gpt-5.6-terra` |
| `APIFY_API_TOKEN` | No | Server-side secret enabling direct Google Maps collection through the Compass actor |
| `REVIEW_MAX_PER_RUN` | No | Google Maps record limit per collection, defaults to 100, maximum 1,000 |
| `REVIEW_MAX_CHARGE_USD` | No | Maximum Apify charge per attempt, defaults to USD 0.10, maximum USD 5 |

The backend refuses to start and names the missing variables if a required value is absent.
`DATABASE_URL` is stored as a secret value, so it prints as `**********` in logs and errors.

### Frontend (`frontend/.env`) - bundled into browser code

| Name | Required | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | Yes | Backend base URL, e.g. `http://localhost:8010` |
| `VITE_SUPABASE_URL` | Yes | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Yes | Supabase anon or publishable (public) key. The app refuses to start if a service-role or `sb_secret_` key is put here |

Every `VITE_*` value is visible in the browser. Only public values belong here;
the Supabase service-role key and database password must never appear in the frontend.

## Review source import (S1-020)

ReviewLens obtains individual review text/rating records from user-supplied CSV
exports for an authorized Google Maps target. The pure adapter in
`backend/app/reviews/csv_source.py` handles CSV structure independently of the UI,
HTTP routes, and persistence; it preserves optional metadata for normalization.
Source rejection never inserts sample reviews or substitutes test fixtures.

See [the selected ingestion approach](docs/review-ingestion-approach.md) and
[CSV format](docs/csv-import-format.md) for limits, fixture provenance, and normalization
integration notes. Direct URL collection uses the configured
[Apify integration](docs/google-maps-ingestion.md). No provider key is needed for CSV.

## Ingestion source submission (S1-019)

The web UI no longer offers CSV upload. The CSV import API accepts JSON `csv_text` at
`POST /api/targets/{target_id}/ingestions` with the current bearer token. The
backend verifies target ownership before parsing, then checks required CSV
structure and limits before creating an attempt. Rejected sources return 422
without altering reviews or the previous latest result. Missing/cross-user
targets share the same 404 response and start no processing.

See [the CSV source contract](docs/csv-import-format.md) for exact columns, limits,
and outcome semantics, and [the S1-019 handoff](docs/handoffs/s1-019-ingestion.md)
for the original issue author's branch/PR instructions. Primary URL collection
uses the configured Apify integration; no provider credentials are needed for CSV.

## Database migrations

### Record ownership (S1-011)

`AnalysisTarget.owner_id` stores the verified Supabase user's JWT subject as a
UUID, referencing `auth.users.id`. `POST /api/targets` derives it from
`Depends(get_current_user)`; clients supply only the editable target fields.
Ownership fields such as `owner_id` or `userId` in the JSON body are rejected with
422. Query parameters and identity headers cannot override the verified subject.

Reviews and ingestion runs inherit ownership through their persisted target.
The backend checks target ID and owner before creating either child record;
another user's target returns 404 and creates no records. CSV requests accept
only `csv_text`, rejecting client-supplied ownership or association fields.
No separate application User table or duplicated child owner field is required.

Regression tests in `backend/tests/test_target_workflow.py` check persisted owners
for two signed identities, spoofed inputs, unauthenticated creation, and child
associations against SQLite and, when `TEST_POSTGRES_URL` is configured, PostgreSQL.

### Applying schema changes

Schema changes are SQL files in `backend/migrations/`, applied in filename order.
See `backend/migrations/README.md`.

## Analysis workspace (S1-018)

`/targets/:targetId` loads the authorized target and its latest recorded ingestion
result through FastAPI. The workspace displays the target name, Google Maps
platform, saved source URL, and current basic ingestion status. The protected
`GET /api/targets/{targetId}` response includes `id`, `name`, `platform`, and
`source_url`; inaccessible and missing targets both return 404.

Use **Ingest reviews** to collect reviews from the saved Google Maps URL, then
**Refresh workspace** to reload the persisted result. The workspace no longer
offers CSV upload; the CSV ingestion API below remains for API use and backend
tests. Dashboard card selection is delivered separately by S1-017; direct links
and navigation after target creation work without it.

The original S1-018 author can integrate the completed feature and update her
existing draft PR using [the handoff instructions](docs/handoffs/s1-018-workspace.md).

### Delete an analysis target

Open **Target actions → Delete target** in the workspace. The confirmation names
the target and initially focuses Cancel. Confirming permanently deletes the target,
its reviews, ingestion history, and saved Q&A history, then returns to the dashboard.

`DELETE /api/targets/{target_id}` requires verified authentication and checks the
owner before changing records. Missing and other users' targets both return 404.
Deletion commits the target and its associated records together and returns 204;
database failures roll back and return a safe 503. A processing run started within
the last three minutes blocks deletion with 409, covering the provider's bounded
collection timeout. Older abandoned processing runs can be removed with the
target.

Saved Q&A requires migration `0005_create_question_exchanges.sql` below; target
deletion removes those exchanges in the same transaction once it is installed.

## Reopen a saved analysis (S3-004)

Log in and select an existing analysis target from the dashboard, or open its
saved `/targets/{target_id}` link. A logged-out deep link returns to that same
workspace after login. The workspace reloads the current name, Google Maps source,
latest persisted ingestion result, review count, and average rating from the
protected backend APIs; reopening does not initiate ingestion or recreate a target.

Use **View saved reviews** in **Reviews (N)** to load the persisted dataset in
20-review pages. Numeric ratings, original text, and rating-only entries are
displayed, and long text can be expanded. The full browser loads one page on
demand. Closing or reopening the viewer reloads from
the backend. Failed review requests have safe retry actions. Switching targets or
accounts unmounts the viewer and aborts pending requests to avoid showing old data.

Choose **Export reviews as CSV** in the same section to download every saved
review for the active analysis, independently of the applied review filters.
The authenticated endpoint
`GET /api/targets/{target_id}/reviews/export.csv` returns UTF-8 CSV with columns
`id` (ReviewLens review ID), `rating`, `review_text`, and `review_date`, ordered
by review ID. Publication dates use `YYYY-MM-DD` and are blank when unavailable.
Rating-only rows have a blank text field. An empty analysis produces a file with
just the column headers. The export preserves quotation marks, commas and line
breaks. It prefixes spreadsheet formula-like text with an apostrophe in the
download. The stored review keeps its original text. CSV filenames use the saved
analysis name, for example `blue-bottle-mint-plaza-reviews.csv`. Names containing
only punctuation or symbols use the analysis ID.

Choose **Export analysis as Markdown** in the workspace to download a readable
report. It includes the saved analysis name, Google Maps source, current review
count and average rating, and the outcome of the latest ingestion. The report
lists every saved question and response in chronological order, with its saved
timestamp, outcome, and review count at answer time. An analysis with no reviews
or history can still be exported. The authenticated endpoint is
`GET /api/targets/{target_id}/export.md`. It includes each exchange's available
representative supporting reviews in citation order, with saved text, rating,
and publication date when present. Questions, answers, and review text appear
as literal text. The filename uses the saved analysis name, for example
`blue-bottle-mint-plaza-analysis.md`. The report records its export time in UTC,
separately from the time each answer was saved.

Matching reviews remain available through the workspace and the matching-reviews
API. The Markdown export uses the representative evidence persisted with the Q&A
exchange.

The latest ingestion can be failed while earlier persisted reviews and their
summary remain available. An empty target displays explicit ingestion guidance.
Missing, deleted, and another user's targets remain inaccessible through the
backend ownership checks. Reopening does not use local browser review snapshots
or call an external provider. Saved Q&A UI restoration is S3-007, separate from
this workspace/dataset restoration. Tests cover a fresh HTTP client and verified
session on SQLite/PostgreSQL, plus dashboard and login/deep-link navigation in UI.

## Review Q&A and its test harness (S2-003)

`POST /api/targets/{target_id}/questions` accepts `{"question": "..."}` and answers
from the authenticated owner's persisted reviews for that target only. Another
user's target returns the same 404 as a missing one, and a target with no reviews
returns `status: "no_reviews"` without calling the model. Otherwise `status` is the
model's outcome: `answered`, `insufficient_evidence`, or `out_of_scope`.

[The scope-guard evaluation set](docs/scope-guard-evaluation.md) (S2-004) lists
representative questions for each scope category, checked in CI without a model
and runnable against a real model with `python -m evals.scope_eval`.

The analysis workspace includes an **Ask about reviews** panel for one question
and response at a time. It uses the active target and shows a distinct result
when no saved reviews are available.

The default backend has no live LLM provider, so questions on targets with
reviews return 503 until a provider is configured.
Tests replace the model with a recording fake, so CI needs no API key. See
[the Q&A test harness](docs/qa-test-harness.md) for the model boundary, how to
write Q&A tests, and what a real provider adapter must do.

### Review context limits and isolation (S2-010/012/016/019)

Q&A uses every persisted review for the authorized target, within a limit of
1,000 reviews and 64,000 UTF-8 bytes of compact JSON review records. Oversized
datasets return safe HTTP 422 before the model is called; no sampling or silent
truncation occurs. Context is rebuilt on every request and contains no prior
target's history. Insufficient evidence is reported explicitly instead of
inferred from general knowledge. See [the research and architecture decision](docs/qa-context-design.md)
for limits, provider requirements and deterministic acceptance coverage.

### Saved questions and responses (S3-006)

Apply `backend/migrations/0005_create_question_exchanges.sql` in migration order
**before deploying this backend**. It adds `question_exchanges` and enables RLS
without public policies; application access remains through FastAPI only. This
migration is not applied automatically to an existing/shared database.

The existing `POST /api/targets/{target_id}/questions` automatically saves each
completed exchange before returning it. Stored fields
are a stable UUID, target ID, trimmed question, answer, outcome, review count at
answer time, and UTC creation timestamp. `answered`, `insufficient_evidence`, and
`out_of_scope` preserve the actual returned text. A direct API request against an
empty target saves `no_reviews` with a null answer and zero count, allowing the UI
to reconstruct its empty-data state without claiming an AI answer was generated.
Unauthorized/invalid requests, oversized context, and provider failures create no
exchange. A storage failure rolls back the pair and returns safe 503 rather than
reporting it as saved. Retrying a completed POST creates a separate exchange;
request idempotency is not implemented.

`GET /api/targets/{target_id}/questions?limit=50&offset=0` returns a JSON array of
saved exchanges, oldest creation timestamp first, then UUID for stable ties.
`limit` accepts 1–100 and `offset` is nonnegative. The response includes the saved
answer and its available supporting reviews. An owned target with no history
returns `[]`. Both endpoints derive
ownership from verified authentication; inaccessible and nonexistent targets share
404. Creation time records completion/persistence, not the start of a model call.

Answers are stored as historical results. `review_count` records the number of
available reviews at answer time. Saved history stays out of model context.
Deleting a target deletes its history atomically.

### Restore Q&A history (S3-007)

Opening `/targets/{target_id}` loads **Q&A history** from the protected questions
GET endpoint, including when the target currently has no reviews or the review
summary is unavailable. Questions, saved answers, outcome labels, and creation
timestamps are shown oldest first in the backend's `(created_at, id)` order.
Timestamps display in the browser's local timezone; formatting never changes
the underlying order. `no_reviews` entries show their original lack-of-data state.

History uses 50-record pages with **Previous questions** / **Next questions**;
long histories are not silently truncated. When exactly 50 records end a page,
the next page can be empty and explicitly says no more questions are available.
The current question/response remains separate; after a successful saved response,
the history reloads from its first page. A failed question does not refresh or
discard saved history. **Refresh workspace** reloads history as well.

Switching targets or authentication context unmounts the history view, aborts
pending reads, and loads only the newly selected target's history. Late responses
from the previous target/account are ignored. A page containing another target's
records is rejected rather than displayed. Server authentication/ownership checks
remain authoritative. History failures provide safe retry actions without hiding
the rest of the workspace; 401 expires the session and 403/404 use the same
unavailable-target state as other protected reads. Reading or retrying history
never calls the model, and saved exchanges never become AI prompt context.

### Supporting reviews in Q&A (S3-013)

Apply `backend/migrations/0009_add_question_evidence_review_ids.sql` after `0008`
and before deploying this backend. It adds an ordered list of review IDs to the
saved exchange. Both question endpoints return `evidence` with up to five
representative reviews for an answered question. The model selects IDs from the
question's review context. The backend validates them against that context and
loads the original review text, rating, and optional publication date from the
owned target. Rating-only records can support rating claims and display with no
written review. Other outcomes return an empty evidence list.

The workspace displays the supporting reviews under the current answer and its
saved entry. History resolves the saved IDs against the active dataset. Older
exchanges and answers whose cited reviews are no longer available still show the
saved answer. **Save as new analysis** remaps evidence IDs to the copied reviews.
The saved count and supporting IDs are separate from the full dataset in **View
saved reviews**. The app verifies source ownership and text fidelity. Evidence
selection and whether it supports the generated prose still depend on the model.

### Matching reviews for an answer (S3-014)

Apply `backend/migrations/0010_add_question_matching_review_ids.sql` after `0009`
and before deploying this backend. Q&A still sends the complete authorized
context within its existing budget. The model reports the reviews it identifies
as relevant in a separate list of compact, request-local review numbers. The
backend maps those numbers to persisted IDs and validates them against the active
context. When the selection includes additional reviews, the matching set includes
the validated selection and any representative sources the model omitted from it.
The five-review limit applies to representative evidence. The matching selection
has no additional size cap within the authorized context.

**View matching reviews** is available on current and saved answers with a
recorded matching set. The protected
`GET /api/targets/{target_id}/questions/{question_id}/matching-reviews` endpoint
returns the selected reviews in saved order, 20 per page by default, with a count
of the source records still available. The lookup uses the active target and
owner and reads current review text, ratings, and publication dates. If the
available set contains only representative sources, it is treated as having no
additional matches. Older answers have no matching set. **Save as new analysis**
remaps matching IDs to the copy. **View saved reviews** remains the complete
persisted dataset. Match selection depends on the model's assessment.

### Filter the active review dataset (S3-016)

In **Filter reviews**, edit the pending minimum or maximum rating and the start
or end publication date. **Apply filters** updates review browsing, **Cancel**
restores the applied selections, and **Clear filters** restores the full review
browser. Applying new filters resets open review browsers to the first page.
The three-review **Review Preview** is visible when the full browser is closed.
Applied filters stay in the active workspace and reset on target or account changes.

The existing reviews, reviews summary, and answer matching-reviews GET endpoints
accept optional `min_rating`, `max_rating`, `start_date`, and `end_date`. Ratings
are whole stars from 1 to 5, dates use `YYYY-MM-DD`, and both ranges are inclusive.
Predicates combine with AND and any date boundary excludes undated reviews. The
server checks ownership and applies the predicates before counting or paginating.
Invalid or reversed ranges return 422.

The overall workspace summary and newly asked questions use the full dataset.
Representative supporting reviews remain attached to the saved answer. Browsing
matching reviews intersects that answer's saved associations with the active
filters. These reads keep the original answers, review references, and dataset
intact. This feature uses the existing `reviews.review_date` column.

### Clear Q&A history (S3-008)

Use **Clear Q&A history** below the history section. The confirmation names the
active target, initially focuses Cancel, and explains that only saved questions
and responses will be removed. This differs from **Target actions → Delete target**,
which deletes the analysis and its associated records. Confirming history clearing
resets the current question/response display and draft, reloads saved history from
its first page, and shows a success message. The workspace, source link, persisted
reviews, latest ingestion state, and review summary remain intact.

`DELETE /api/targets/{target_id}/questions` verifies the authenticated owner, locks
the parent target, deletes all of that target's exchanges (not just the displayed
page), and commits once before returning an empty 204. Clearing an already empty
history is also 204. Another user's and nonexistent targets share 404. Database
failures roll back and return a safe 503; the UI retains its existing history and
offers retry in the confirmation dialog. No other tables are written or deleted.

While clearing, the dialog prevents duplicate confirmation and cancellation, and
new questions and workspace refresh are disabled. While a question is processing in this
workspace, clearing is disabled with an explanation. Changing target/account
unmounts the action, aborts its browser request, and ignores stale completion;
aborting the browser request does not guarantee cancellation of the server write.
Clearing removes exchanges visible to its database transaction. It does not cancel
model work in other tabs/clients: a later committed answer is a new history entry.
The saved reviews remain available for subsequent questions. No additional
migration or provider call is needed beyond the existing S3-006 schema.

## Action Tracker APIs (S3-023 / S3-024)

Varsha's backend portion of the Sprint 3 feature uses the existing `action_items`
model and migration `0006_create_action_items.sql`. Migration
`0007_link_action_items_to_reviews.sql` adds the supporting review relationships.

| Method | Endpoint | Result |
| --- | --- | --- |
| POST | `/api/targets/{target_id}/actions` | 201 with the saved action item |
| GET | `/api/targets/{target_id}/actions` | 200 array, all items, oldest `created_at` then UUID |
| PATCH | `/api/targets/{target_id}/actions/{action_id}` | 200 with the updated saved item |
| DELETE | `/api/targets/{target_id}/actions/{action_id}` | Empty 204 after deletion commits |

Creation accepts `title` (trimmed, 1–200 characters), optional `description`
(trimmed, nullable, at most 10,000 characters), and `priority` (`low`, `medium`,
`high`, default `medium`). A newly created item always starts `open`. Request
bodies reject extra fields, including owner/target IDs and creation status.

PATCH accepts any nonempty subset of `title`, `description`, `priority`, and
`status`. Omitted fields remain unchanged. Explicit `null` is allowed only for
`description`, to remove it. Statuses are `open`, `in_progress`, and `done`:
display these as Open, In Progress, and Resolved in the UI. The outline proposed
`resolved`; PATCH also accepts that spelling and normalizes it to `done`, which
the existing model/migration already use. Responses always return canonical
`done`. Reopening a resolved item means PATCH `{"status":"open"}`. GET optionally
filters with `?status=open`, `in_progress`, `done`, or the `resolved` alias.

Responses contain `id`, `target_id`, `title`, `description`, `priority`, `status`,
`created_at`, `updated_at` (UTC timestamps), and `supporting_review_ids`. Accepted patches update
`updated_at` while preserving creation time. An empty owned tracker returns `[]`.
The S3-029 interface uses these response objects. Users create action items
directly from the workspace with no AI/provider call or review ingestion required.

Every operation verifies parent ownership from authenticated identity. Mutations
also match the action ID to the path's target; another owned target cannot be
used to update an unrelated action. Missing/inaccessible parents and missing or
wrong-target items return the same safe 404. Invalid input returns 422; absent
authentication returns 401. Writes use explicit commit/rollback and safe 503 on
database failure, without logging task contents or database diagnostics. Mutations
lock the parent to coordinate with analysis deletion and concurrent task writes.
Successful POST/PATCH responses are serialized after flush and returned only after
commit; retrying POST can create a second task (no idempotency key is implemented).

S3-025 stores supporting review relationships under the target that owns both
the action item and the review. The composite database keys enforce that scope
and prevent duplicate links. Deleting either record removes its links and
preserves the records at the other end of those links. Refresh keeps links to
retained reviews. Save As starts the copied analysis with no action items.

### Action item supporting reviews (S3-027)

| Method | Endpoint | Result |
| --- | --- | --- |
| GET | `/api/targets/{target_id}/actions/{action_id}/reviews` | 200 with the linked reviews in review ID order, or `[]` for an owned action without links |
| POST | `/api/targets/{target_id}/actions/{action_id}/reviews` | 200 with the saved action and its `supporting_review_ids` |
| DELETE | `/api/targets/{target_id}/actions/{action_id}/reviews/{review_id}` | 204 after removing the link. Retrying an absent link also returns 204 for an owned action. |

GET returns the saved review shape, including text, rating, and nullable
publication date. POST accepts `{"review_ids": ["<review UUID>"]}` and validates
every ID against the active analysis before saving any new relationship. Repeated
IDs produce one link per review. All three methods require authentication and a
target owned by the caller. The action must belong to that target. Unlinking
preserves the original review and action.

### Action Tracker in the workspace (S3-029)

Open **Action Tracker** in a saved analysis. Use **Add action item** to enter a
title, an optional description, and a priority. Use **Edit** on an item to change
its details or set its status to Open, In Progress, or Resolved. **Filter by
status** filters the saved list. **Delete** asks for confirmation before removing
the action item and its evidence links. The underlying reviews stay in the analysis.

An open tracker reloads when you switch analyses. Its requests, list, filters,
and drafts are scoped to the active analysis and authenticated session. The
`ActionTracker` component offers a per-item `renderSupportingReviews` slot with
`targetId` and `actionId` for S3-028.

### Manage supporting reviews in the Action Tracker (S3-028)

Select **View supporting reviews** on an action item to load its saved links.
The panel shows the original review text, rating, and publication date when
available. **Select supporting reviews** browses the active analysis's full saved
dataset in pages. Select one or more reviews, then choose **Link selected reviews**.
Selections carry across pages, and already linked reviews cannot be selected.
**Unlink review** removes the association and leaves the saved review available.

Only one action's evidence panel opens at a time. Changing the action, analysis,
or session discards selections and cancels outstanding requests. Reopen the panel
to load the persisted links from the backend.
