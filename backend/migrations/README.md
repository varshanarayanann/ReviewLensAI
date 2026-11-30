# Database migrations

Version-controlled SQL migrations for the ReviewLens Postgres database (Supabase).

- One file per schema change, applied in filename order:
  `0001_create_analysis_targets.sql`, `0002_create_ingestion_runs.sql`, ...
- Never edit a migration that has already been applied to a shared database; add a new one instead.
- Apply a migration by running its SQL against the database in `DATABASE_URL`
  (Supabase Dashboard > SQL Editor, or `psql "$DATABASE_URL" -f <file>`).

Migration `0001_create_analysis_targets.sql` creates the AnalysisTarget table
with its Supabase Auth owner reference. Later migrations add IngestionRun and
Review as part of S1-022 and S1-023.

Migration `0003_enable_row_level_security.sql` turns on row level security with no
policies, so Supabase's public Data API roles cannot read or write ReviewLens tables
directly; only the backend can. **Every new table must enable RLS the same way.**

Migration `0005_create_question_exchanges.sql` adds target-owned saved Q&A pairs,
their stable history-order index, and RLS without public policies. Apply it before
deploying S3-006 backend changes: Q&A now commits history before returning success,
and target deletion explicitly removes history in its transaction. The migration
does not backfill exchanges from before persistence existed or change review data.

Migration `0006_create_action_items.sql` adds analysis-owned action items with
title, optional description, priority, status, timestamps, cascade delete with
the parent AnalysisTarget, and RLS without public policies. New rows default to
`open` status and `medium` priority. Apply it before deploying action-item APIs.

Migration `0007_link_action_items_to_reviews.sql` adds many-to-many action-item
evidence links. Each link stores the shared target ID and uses composite foreign
keys to prevent linking a review from another analysis. Its composite primary
key prevents duplicate links. Deleting an action or review removes its links.
RLS is enabled without public policies.

Migration `0008_add_review_date.sql` adds nullable `reviews.review_date` as a
PostgreSQL `DATE`. Existing reviews have a null publication date. Apply it before
deploying the backend that reads and writes review dates.

Migration `0009_add_question_evidence_review_ids.sql` adds an ordered JSONB list
of supporting review IDs to each question exchange. Existing exchanges get an
empty list. Apply it after `0008` and before deploying the S3-013 backend. Review
text and metadata are read from the authorized reviews when displaying evidence.

Migration `0010_add_question_matching_review_ids.sql` adds an ordered JSONB list
of matching review IDs to each question exchange. Existing exchanges get an
empty list and retain their representative evidence. Apply it after `0009` and
before deploying the S3-014 backend.

For an environment with `0007_link_action_items_to_reviews.sql` recorded as
applied, resume at `0008`. Confirm the applied filenames and expected schema
before running any outstanding SQL. Deploy the combined backend once the schema
is current through `0010`.
