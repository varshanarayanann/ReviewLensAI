from uuid import UUID

import pytest
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models import ActionItem, ActionItemReview
from app.models.ingestion import Review
from app.reviews.google_maps import ReviewCollectionError
from tests.test_action_item_review_evidence import (
    action_path,
    create_action,
    create_review,
)
from tests.test_google_maps_ingestion import request_collection
from tests.test_google_maps_ingestion import source as source
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_target_workflow import database as database


def attach_review(client, headers, target_id: str, action_id: str, review_id: str):
    return client.post(
        action_path(target_id, action_id) + "/reviews",
        headers=headers,
        json={"review_ids": [review_id]},
    )


def review_ids_for_action(client, headers, target_id: str, action_id: str) -> set[str]:
    actions = client.get(action_path(target_id), headers=headers).json()
    item = next(row for row in actions if row["id"] == action_id)
    return set(item["supporting_review_ids"])


def test_refresh_preserves_action_fields_and_evidence_and_accepts_new_reviews(
    client, database, source_targets, source
):
    headers, target_id = source_targets[0]
    other_headers, other_target = source_targets[1]
    original_review = create_review(client, headers, target_id, "Long wait")
    action = create_action(client, headers, target_id)
    other_review = create_review(
        client, other_headers, other_target, "Keep other analysis separate"
    )
    other_action = create_action(client, other_headers, other_target)
    assert (
        attach_review(
            client, other_headers, other_target, other_action["id"], other_review
        ).status_code
        == 200
    )
    updated = client.patch(
        action_path(target_id, action["id"]),
        headers=headers,
        json={
            "title": "Shorten peak waits",
            "description": "Review staffing at lunch.",
            "priority": "high",
            "status": "in_progress",
        },
    )
    assert updated.status_code == 200
    assert (
        attach_review(
            client, headers, target_id, action["id"], original_review
        ).status_code
        == 200
    )

    source.collect.return_value = [
        {"review_text": "Long wait", "rating": 5},
        {"review_text": "Great accessibility", "rating": 4},
    ]
    refreshed = request_collection(client, headers, target_id)
    assert refreshed.status_code == 200
    assert refreshed.json()["state"] == "succeeded"

    # Re-ingesting the same source data must not duplicate the relationship.
    repeated = request_collection(client, headers, target_id)
    assert repeated.status_code == 200
    new_review = create_review(client, headers, target_id, "More seating needed")
    linked_new = attach_review(client, headers, target_id, action["id"], new_review)
    assert linked_new.status_code == 200

    with Session(database) as db:
        persisted_action = db.get(ActionItem, UUID(action["id"]))
        assert persisted_action is not None
        assert (
            persisted_action.title,
            persisted_action.description,
            persisted_action.priority,
            persisted_action.status,
        ) == (
            "Shorten peak waits",
            "Review staffing at lunch.",
            "high",
            "in_progress",
        )
        links = db.scalars(
            select(ActionItemReview).where(
                ActionItemReview.action_item_id == UUID(action["id"])
            )
        ).all()
        assert len(links) == 2
        assert {str(link.review_id) for link in links} == {
            original_review,
            new_review,
        }
        assert db.get(Review, UUID(original_review)) is not None
        assert db.get(Review, UUID(new_review)) is not None
    assert review_ids_for_action(client, headers, target_id, action["id"]) == {
        original_review,
        new_review,
    }
    assert review_ids_for_action(
        client, other_headers, other_target, other_action["id"]
    ) == {other_review}


@pytest.mark.parametrize("failure", ["provider", "empty"])
def test_failed_refresh_preserves_actions_reviews_and_evidence(
    client, database, source_targets, source, failure
):
    headers, target_id = source_targets[0]
    review_id = create_review(client, headers, target_id, "Previously saved review")
    action = create_action(client, headers, target_id)
    assert (
        attach_review(client, headers, target_id, action["id"], review_id).status_code
        == 200
    )

    with Session(database) as db:
        before_action = db.get(ActionItem, UUID(action["id"]))
        action_snapshot = (
            before_action.title,
            before_action.description,
            before_action.priority,
            before_action.status,
        )
        before_reviews = db.scalars(
            select(Review).where(Review.target_id == UUID(target_id))
        ).all()
        review_snapshot = [
            (row.id, row.run_id, row.review_text, row.rating) for row in before_reviews
        ]
        link_snapshot = db.scalars(
            select(ActionItemReview).where(
                ActionItemReview.action_item_id == UUID(action["id"])
            )
        ).all()
        link_ids = [
            (row.action_item_id, row.review_id, row.target_id) for row in link_snapshot
        ]

    source.collect.return_value = []
    if failure == "provider":
        source.collect.side_effect = ReviewCollectionError("provider failure")
    response = request_collection(client, headers, target_id)
    assert response.status_code == 200
    assert response.json()["state"] == "failed"
    assert response.json()["message"]

    with Session(database) as db:
        persisted_action = db.get(ActionItem, UUID(action["id"]))
        assert persisted_action is not None
        assert (
            persisted_action.title,
            persisted_action.description,
            persisted_action.priority,
            persisted_action.status,
        ) == action_snapshot
        after_reviews = db.scalars(
            select(Review).where(Review.target_id == UUID(target_id))
        ).all()
        assert [
            (row.id, row.run_id, row.review_text, row.rating) for row in after_reviews
        ] == review_snapshot
        after_links = db.scalars(
            select(ActionItemReview).where(
                ActionItemReview.action_item_id == UUID(action["id"])
            )
        ).all()
        assert [
            (row.action_item_id, row.review_id, row.target_id) for row in after_links
        ] == link_ids


def test_removing_referenced_review_keeps_action_and_cleans_only_its_link(
    client, database, source_targets, source
):
    headers, target_id = source_targets[0]
    other_headers, other_target = source_targets[1]
    review_id = create_review(client, headers, target_id, "Support this task")
    action = create_action(client, headers, target_id)
    other_action = create_action(client, other_headers, other_target)
    assert (
        attach_review(client, headers, target_id, action["id"], review_id).status_code
        == 200
    )

    if database.dialect.name == "sqlite":
        with database.connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.commit()
    with Session(database) as db:
        db.execute(delete(Review).where(Review.id == UUID(review_id)))
        db.commit()

    with Session(database) as db:
        assert db.get(ActionItem, UUID(action["id"])) is not None
        assert (
            db.scalar(
                select(ActionItemReview).where(
                    ActionItemReview.action_item_id == UUID(action["id"])
                )
            )
            is None
        )
        assert db.get(ActionItem, UUID(other_action["id"])) is not None
    assert (
        client.get(action_path(target_id), headers=headers).json()[0]["id"]
        == action["id"]
    )
    assert (
        client.get(action_path(other_target), headers=other_headers).json()[0]["id"]
        == other_action["id"]
    )
