-- Optional Google/provider review identity for refresh deduplication.
ALTER TABLE reviews
    ADD COLUMN IF NOT EXISTS source_review_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS reviews_target_source_review_id_uidx
    ON reviews (target_id, source_review_id)
    WHERE source_review_id IS NOT NULL;
