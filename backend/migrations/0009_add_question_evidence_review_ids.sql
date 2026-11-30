ALTER TABLE question_exchanges
    ADD COLUMN evidence_review_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
