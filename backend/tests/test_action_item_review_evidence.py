from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import ActionItem, ActionItemReview
from app.models.ingestion import Review
from tests.test_google_maps_ingestion import request_collection
from tests.test_google_maps_ingestion import source as source
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_review_dataset_integration import create_target, review_rows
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


def test_retrieves_only_linked_full_reviews_in_stable_order(
    client, database, source_targets, source
):
    headers, target_id = source_targets[0]
    source.collect.return_value = [
        {"review_text": "Quick service", "rating": 4, "review_date": "2026-11-05"},
        {"review_text": "", "rating": 2},
        {"review_text": "Unlinked review", "rating": 3},
    ]
    ingestion = request_collection(client, headers, target_id)
    assert ingestion.status_code == 200
    assert ingestion.json()["persisted_count"] == 3
    action = create_action(client, headers, target_id)
    path = action_path(target_id, action["id"]) + "/reviews"

    empty = client.get(path, headers=headers)
    assert empty.status_code == 200
    assert empty.json() == []

    saved = review_rows(client, headers, target_id)
    expected = sorted(
        (row for row in saved if row["rating"] in {2, 4}), key=lambda row: row["id"]
    )
    assert {
        (row["rating"], row["review_text"], row["review_date"]) for row in expected
    } == {
        (2, "", None),
        (4, "Quick service", "2026-11-05"),
    }
    review_ids = [row["id"] for row in reversed(expected)]
    for _ in range(2):
        attached = client.post(
            path, headers=headers, json={"review_ids": [*review_ids, review_ids[0]]}
        )
        assert attached.status_code == 200
        retrieved = client.get(path, headers=headers)
        assert retrieved.status_code == 200
        assert retrieved.json() == expected

    removed_id = expected[0]["id"]
    assert client.delete(f"{path}/{removed_id}", headers=headers).status_code == 204
    assert client.delete(f"{path}/{removed_id}", headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == expected[1:]
    assert review_rows(client, headers, target_id) == saved
    actions = client.get(action_path(target_id), headers=headers).json()
    assert actions == [{**action, "supporting_review_ids": [expected[1]["id"]]}]


def test_evidence_operations_reject_inaccessible_targets_and_actions(
    client, database, source_targets
):
    headers, target_id = source_targets[0]
    other_headers, _ = source_targets[1]
    other_owned_target = create_target(client, headers, "Other owned analysis")
    action = create_action(client, headers, target_id)
    review_id = create_review(client, headers, target_id, "Persisted evidence")
    path = action_path(target_id, action["id"]) + "/reviews"
    body = {"review_ids": [review_id]}
    assert client.post(path, headers=headers, json=body).status_code == 200

    for target, action_id, caller, status in (
        (target_id, action["id"], other_headers, 404),
        (other_owned_target, action["id"], headers, 404),
        (target_id, str(uuid4()), headers, 404),
        (str(uuid4()), action["id"], headers, 404),
        (target_id, action["id"], {}, 401),
    ):
        denied_path = action_path(target, action_id) + "/reviews"
        assert client.get(denied_path, headers=caller).status_code == status
        assert client.post(denied_path, headers=caller, json=body).status_code == status
        assert (
            client.delete(f"{denied_path}/{review_id}", headers=caller).status_code
            == status
        )

    assert [row["id"] for row in client.get(path, headers=headers).json()] == [
        review_id
    ]


def test_invalid_evidence_batch_preserves_existing_links(
    client, database, source_targets
):
    headers, target_id = source_targets[0]
    other_target_id = create_target(client, headers, "Other owned analysis")
    foreign_id = create_review(client, headers, other_target_id, "Another analysis")
    existing = create_review(client, headers, target_id, "Existing link")
    unlinked = create_review(client, headers, target_id, "Still unlinked")
    action = create_action(client, headers, target_id)
    path = action_path(target_id, action["id"]) + "/reviews"
    assert (
        client.post(path, headers=headers, json={"review_ids": [existing]}).status_code
        == 200
    )

    for invalid in (foreign_id, str(uuid4())):
        rejected = client.post(
            path, headers=headers, json={"review_ids": [unlinked, invalid, existing]}
        )
        assert rejected.status_code == 404
        assert [row["id"] for row in client.get(path, headers=headers).json()] == [
            existing
        ]
        assert client.delete(f"{path}/{invalid}", headers=headers).status_code == 204
        assert [row["id"] for row in client.get(path, headers=headers).json()] == [
            existing
        ]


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
