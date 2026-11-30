from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import ActionItem, ActionItemReview
from app.models.ingestion import Review
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_target_workflow import database as database


def action_path(target_id: str, action_id: str | None = None) -> str:
    path = f"/api/targets/{target_id}/actions"
    return f"{path}/{action_id}" if action_id else path


def create_review(client, headers, target_id: str, text: str) -> str:
    before = {
        row["id"]
        for row in client.get(
            f"/api/targets/{target_id}/reviews", headers=headers
        ).json()
    }
    response = client.post(
        f"/api/targets/{target_id}/ingestions",
        headers=headers,
        json={"csv_text": f"rating,review_text\n5,{text}"},
    )
    assert response.status_code == 200
    after = client.get(f"/api/targets/{target_id}/reviews", headers=headers).json()
    return next(row["id"] for row in after if row["id"] not in before)


def create_action(client, headers, target_id: str) -> dict:
    response = client.post(
        action_path(target_id), headers=headers, json={"title": "Improve service"}
    )
    assert response.status_code == 201
    return response.json()


def test_evidence_is_many_to_many_persistent_and_duplicate_safe(
    client, database, source_targets
):
    headers, target_id = source_targets[0]
    review_one = create_review(client, headers, target_id, "Long wait")
    review_two = create_review(client, headers, target_id, "Cold coffee")
    first_action = create_action(client, headers, target_id)
    second_action = create_action(client, headers, target_id)
    assert first_action["supporting_review_ids"] == []

    evidence_path = action_path(target_id, first_action["id"]) + "/reviews"
    attached = client.post(
        evidence_path,
        headers=headers,
        json={"review_ids": [review_one, review_two, review_one]},
    )
    assert attached.status_code == 200
    assert set(attached.json()["supporting_review_ids"]) == {
        review_one,
        review_two,
    }

    # Repeating the request is idempotent and a review may support another action.
    repeated = client.post(
        evidence_path, headers=headers, json={"review_ids": [review_one]}
    )
    second_evidence_path = action_path(target_id, second_action["id"]) + "/reviews"
    other_action = client.post(
        second_evidence_path, headers=headers, json={"review_ids": [review_one]}
    )
    assert repeated.status_code == 200
    assert other_action.status_code == 200
    assert other_action.json()["supporting_review_ids"] == [review_one]

    listed = client.get(action_path(target_id), headers=headers)
    assert listed.status_code == 200
    persisted_actions = {item["id"]: item for item in listed.json()}
    assert set(persisted_actions[first_action["id"]]["supporting_review_ids"]) == {
        review_one,
        review_two,
    }
    assert persisted_actions[second_action["id"]]["supporting_review_ids"] == [
        review_one
    ]
    with Session(database) as db:
        assert db.scalar(select(func.count()).select_from(ActionItemReview)) == 3


def test_evidence_cannot_cross_target_and_removal_keeps_review(
    client, database, source_targets
):
    headers, target_id = source_targets[0]
    other_headers, other_target_id = source_targets[1]
    review_id = create_review(client, other_headers, other_target_id, "Other target")
    action = create_action(client, headers, target_id)
    evidence_path = action_path(target_id, action["id"]) + "/reviews"

    assert (
        client.post(
            evidence_path, headers=headers, json={"review_ids": [review_id]}
        ).status_code
        == 404
    )
    missing_id = str(uuid4())
    assert (
        client.post(
            evidence_path, headers=headers, json={"review_ids": [missing_id]}
        ).status_code
        == 404
    )
    assert (
        client.get(action_path(target_id), headers=headers).json()[0][
            "supporting_review_ids"
        ]
        == []
    )

    other_review_id = create_review(client, headers, target_id, "Same target")
    attached = client.post(
        evidence_path, headers=headers, json={"review_ids": [other_review_id]}
    )
    assert attached.status_code == 200
    removed = client.delete(evidence_path + f"/{other_review_id}", headers=headers)
    assert removed.status_code == 204
    with Session(database) as db:
        assert db.get(Review, UUID(other_review_id)) is not None
        assert db.scalar(select(ActionItemReview)) is None

    # Deleting an action removes links, not the underlying review.
    client.post(evidence_path, headers=headers, json={"review_ids": [other_review_id]})
    deleted = client.delete(action_path(target_id, action["id"]), headers=headers)
    assert deleted.status_code == 204
    with Session(database) as db:
        assert db.get(Review, UUID(other_review_id)) is not None
        assert db.scalar(select(ActionItemReview)) is None


def test_database_constraints_reject_invalid_and_duplicate_links(
    client, database, source_targets
):
    headers, target_id = source_targets[0]
    other_headers, other_target_id = source_targets[1]
    review_id = create_review(client, headers, target_id, "Valid review")
    other_review_id = create_review(
        client, other_headers, other_target_id, "Review from another analysis"
    )
    action = create_action(client, headers, target_id)

    if database.dialect.name == "sqlite":
        with database.connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.commit()

    with Session(database) as db:
        db.add(
            ActionItemReview(
                action_item_id=uuid4(),
                review_id=UUID(review_id),
                target_id=UUID(target_id),
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()

    with Session(database) as db:
        db.add(
            ActionItemReview(
                action_item_id=UUID(action["id"]),
                review_id=UUID(other_review_id),
                target_id=UUID(target_id),
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()

    link = ActionItemReview(
        action_item_id=UUID(action["id"]),
        review_id=UUID(review_id),
        target_id=UUID(target_id),
    )
    with Session(database) as db:
        db.add(link)
        db.commit()
    with Session(database) as db:
        db.add(
            ActionItemReview(
                action_item_id=UUID(action["id"]),
                review_id=UUID(review_id),
                target_id=UUID(target_id),
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
        assert db.get(Review, UUID(review_id)) is not None
        assert db.get(ActionItem, UUID(action["id"])) is not None
