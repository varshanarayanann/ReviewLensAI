# Action Tracker release verification (S3-030)

The Action Tracker runs inside the saved analysis workspace. It uses the existing
Netlify frontend, Render API, and Supabase Auth and PostgreSQL project. Record
the frontend and backend revision, the verified migration baseline, and the
results of the two-account workflow on [S3-030](https://github.com/varshanarayanann/ReviewLensAI/issues/129).

The S3-030 workflow passed local verification with a production frontend build,
localhost Chrome, FastAPI, disposable PostgreSQL, and test authentication.
Public verification is pending. The hosted migration history, deployed release
SHA, and signed-in workflow still need to be checked on the approved release.

## Local verification

- From `backend/`, run `python -m ruff check --output-format=github .`,
  `python -m ruff format --check .`, `python -m compileall -q app tests evals`,
  and `python -m pytest -ra --cov --cov-report=xml --cov-report=term`. Point
  `TEST_POSTGRES_URL` only at a disposable PostgreSQL server. The integration
  fixtures apply the SQL chain to new databases. The upgrade test exercises
  existing data through `0006` and `0007` before applying the remaining files.
- From `frontend/`, run `npm run lint`, `npm run test:coverage`, and `npm run build`.
  Run both suites' [changed-code coverage gates](coverage-gate.md) against the
  intended PR base. Tests use deterministic collection and model inputs and can
  run without live credentials or provider calls.

## Prepare the approved release

1. Record the release SHA. Inspect the migration records and actual schema for
   the selected Supabase database. Take a verified backup before an approved
   schema rollout. The hosts do not run SQL migrations automatically.
2. Use the ordered SQL in [the migration directory](../backend/migrations/README.md).
   For a database confirmed through `0006`, apply `0007_link_action_items_to_reviews.sql`,
   `0008_add_review_date.sql`, `0009_add_question_evidence_review_ids.sql`, and
   `0010_add_question_matching_review_ids.sql`. For a database with the action
   link migration already applied, resume at `0008`. Verify applied identities
   and schema before running any files on a database with a different history.
   Record each applied filename against the deployment.
3. Check `public.action_item_reviews` has RLS enabled, primary key
   `(action_item_id, review_id)`, and composite foreign keys to
   `action_items(id, target_id)` and `reviews(id, target_id)`, both with `ON DELETE
   CASCADE`. Check `public.reviews.review_date` is a nullable `date` and
   `public.question_exchanges.evidence_review_ids` and `matching_review_ids` are
   `jsonb`. These read-only catalog queries can confirm the schema.

   ```sql
   SELECT relrowsecurity
   FROM pg_class WHERE oid = to_regclass('public.action_item_reviews');

   SELECT conname, pg_get_constraintdef(oid)
   FROM pg_constraint WHERE conrelid = to_regclass('public.action_item_reviews');

   SELECT table_name, column_name, data_type, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public'
     AND (table_name, column_name) IN (
       ('reviews', 'review_date'),
       ('question_exchanges', 'evidence_review_ids'),
       ('question_exchanges', 'matching_review_ids')
     );
   ```

4. Deploy the API on Render after the schema passes. The root [Render Blueprint](../render.yaml)
   installs backend requirements and starts Uvicorn with `/api/health` as its
   health check. Verify Render uses the intended Supabase URL, publishable key,
   database pooler, and `CORS_ORIGINS` matching the Netlify origin. Keep provider
   and database credentials in the host's configured secrets.
5. Deploy the same release SHA on Netlify. The root [Netlify configuration](../netlify.toml)
   builds `frontend/` with Node 22 and rewrites direct workspace routes to
   `index.html`. Verify `VITE_API_BASE_URL` points to the deployed Render API and
   the public Supabase URL and key match that API. Confirm the Netlify origin is
   the Supabase Auth site URL and its exact `/login` callback is allowed.

## Verify the deployed application

Use separate browser profiles for two authorized test accounts. Use test analyses
with identifiable names and review fixtures or approved provider data.

1. Verify from the host dashboards that both deployments use the approved SHA.
   Check the public Render URLs `/api/health` and `/api/health/db` return `200`.
   Signed out, `/api/me` and the action and evidence endpoints must return `401`.
2. As the owner, open a saved analysis by its direct URL and open **Action Tracker**.
   Create a task with a title, description, and priority. Open **View supporting
   reviews** and use **Select supporting reviews** to link two persisted reviews.
   Check the saved text, rating, and available publication date in the evidence
   panel. Confirm an already linked review is marked in the selector.
3. Edit the task details, move it through **In Progress** and **Resolved**, and
   apply the status filter. Switch to another owned analysis. Its tracker and
   review selector must show only that analysis's records.
4. Sign out and reopen the first analysis from a fresh owner session. Confirm
   the edited task, resolved status, and evidence are saved. With the second
   account, open the owner's workspace URL and confirm the unavailable-target
   view. Check the owner's action list and evidence routes return `404` using
   the second account's session, then confirm the owner's records are intact.
5. As the owner, unlink one review. Verify it remains in saved reviews and is
   selectable again. Confirm deletion of the action. Reopen the analysis and
   confirm the action and its links are gone and the original reviews remain.
6. Verify ingestion and refresh, review summary and browsing, rating/date filters,
   and a grounded Q&A exchange with saved evidence. Reopen the Q&A history and
   check matching reviews when present. Download both exports. CSV includes the
   complete saved dataset and a `review_date` column. Markdown includes saved
   Q&A and the available representative evidence in citation order.
7. Clean up the test records and report the actual results, with no bearer tokens
   or database connection strings in the verification record. A successful health
   check alone does not verify the signed-in workflow or its schema.

The prior deployment evidence is recorded in [S3-020](https://github.com/varshanarayanann/ReviewLensAI/issues/109).
Verify the Action Tracker against its own approved deployed revision.
