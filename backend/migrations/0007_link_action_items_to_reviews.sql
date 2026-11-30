ALTER TABLE action_items
    ADD CONSTRAINT action_items_id_target_unique UNIQUE (id, target_id);
ALTER TABLE reviews
    ADD CONSTRAINT reviews_id_target_unique UNIQUE (id, target_id);

CREATE TABLE action_item_reviews (
    action_item_id UUID NOT NULL,
    review_id UUID NOT NULL,
    target_id UUID NOT NULL,
    PRIMARY KEY (action_item_id, review_id),
    CONSTRAINT action_item_reviews_action_target_fk
        FOREIGN KEY (action_item_id, target_id)
        REFERENCES action_items (id, target_id) ON DELETE CASCADE,
    CONSTRAINT action_item_reviews_review_target_fk
        FOREIGN KEY (review_id, target_id)
        REFERENCES reviews (id, target_id) ON DELETE CASCADE
);
CREATE INDEX action_item_reviews_review_idx
    ON action_item_reviews (review_id, target_id);

-- Only the backend may access evidence links; it enforces verified ownership.
ALTER TABLE action_item_reviews ENABLE ROW LEVEL SECURITY;
