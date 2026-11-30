ALTER TABLE question_exchanges
    ADD COLUMN matching_review_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
