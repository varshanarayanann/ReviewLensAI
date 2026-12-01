from uuid import UUID, uuid4

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.models import QuestionExchange
from app.models.ingestion import Review
from app.qa.llm import LLMResponse, ReplyOutcome
from tests.test_question_history import history
from tests.test_review_dataset_integration import as_user as as_user
from tests.test_review_dataset_integration import (
    ask,
    create_target,
    ingest,
    review_rows,
)
from tests.test_target_workflow import USER_B_ID
from tests.test_target_workflow import database as database


def as_evidence(row):
    return {
        "review_id": row["id"],
        "review_text": row["review_text"],
        "rating": row["rating"],
        "review_date": row["review_date"],
    }


def test_supporting_reviews_restore_in_order_and_remap_to_copied_reviews(
    client, database, as_user, fake_llm
):
    owner = as_user()
    target = create_target(client, owner, "Coffee shop")
    ingest(
        client,
        owner,
        target,
        "rating,review_text,review_date\n"
        "5,Pickup took two minutes!,2026-11-01\n"
        "4,My coffee was ready as soon as I arrived.,\n"
        "4,Nice chairs,2026-11-02",
    )
    reviews = {row["review_text"]: row for row in review_rows(client, owner, target)}
    selected = [
        reviews["My coffee was ready as soon as I arrived."],
        reviews["Pickup took two minutes!"],
    ]
    ids = tuple(UUID(row["id"]) for row in selected)
    fake_llm.respond_with(
        LLMResponse(ReplyOutcome.ANSWERED, "Two reviewers describe fast pickup.", ids)
    )

    response = ask(client, owner, target, "What do reviews say about pickup speed?")
    assert response.status_code == 200
    expected = [as_evidence(row) for row in selected]
    assert response.json()["evidence"] == expected
    assert saved_evidence(client, owner, target) == expected
    with Session(database) as db:
        assert db.scalar(select(QuestionExchange)).evidence_review_ids == [
            str(id_) for id_ in ids
        ]

    copied = client.post(
        f"/api/targets/{target}/copies", headers=owner, json={"name": "Copy"}
    )
    assert copied.status_code == 201
    copy_id = copied.json()["id"]
    copied_reviews = {
        row["review_text"]: row for row in review_rows(client, owner, copy_id)
    }
    copied_evidence = saved_evidence(client, owner, copy_id)
    assert copied_evidence == [
        as_evidence(copied_reviews[row["review_text"]]) for row in selected
    ]
    assert {row["review_id"] for row in copied_evidence}.isdisjoint(
        str(id_) for id_ in ids
    )

    with Session(database) as db:
        db.execute(delete(Review).where(Review.id == ids[0]))
        db.commit()
    assert saved_evidence(client, owner, target) == expected[1:]
    assert saved_evidence(client, owner, copy_id) == copied_evidence


def saved_evidence(client, owner, target):
    restored = history(client, owner, target)
    assert restored.status_code == 200
    return restored.json()[0]["evidence"]


def test_evidence_rejects_foreign_and_invented_ids_across_a_shared_model_client(
    client, database, as_user, fake_llm
):
    owner, other_owner = as_user(), as_user(USER_B_ID)
    active = create_target(client, owner, "Active shop")
    other_target = create_target(client, owner, "Other shop")
    other_account = create_target(client, other_owner, "Private shop")
    targets = [(owner, active), (owner, other_target), (other_owner, other_account)]
    review_ids = []
    for index, (headers, target) in enumerate(targets):
        ingest(client, headers, target, f"rating,review_text\n5,Pickup comment {index}")
        review_ids.append(UUID(review_rows(client, headers, target)[0]["id"]))
    selected = (uuid4(), *reversed(review_ids), review_ids[0])
    model_reply = LLMResponse(
        ReplyOutcome.ANSWERED, "The review mentions pickup.", selected
    )
    fake_llm.respond_with(model_reply, model_reply, model_reply)

    assert ask(client, other_owner, active).status_code == 404
    assert fake_llm.requests == []
    for (headers, target), review_id in zip(targets, review_ids, strict=True):
        response = ask(client, headers, target)
        assert response.status_code == 200
        assert [row["review_id"] for row in response.json()["evidence"]] == [
            str(review_id)
        ]
        assert saved_evidence(client, headers, target) == response.json()["evidence"]
    assert history(client, other_owner, active).status_code == 404

    # History also rechecks ownership and target association for stored references.
    with Session(database) as db:
        db.execute(
            update(QuestionExchange)
            .where(QuestionExchange.target_id == UUID(active))
            .values(evidence_review_ids=[str(review_id) for review_id in selected[:-1]])
        )
        db.commit()
    assert [row["review_id"] for row in saved_evidence(client, owner, active)] == [
        str(review_ids[0])
    ]


def test_evidence_is_capped_in_model_order(client, as_user, fake_llm):
    owner = as_user()
    target = create_target(client, owner, "Coffee shop")
    csv_rows = "\n".join(f"5,Pickup was quick on visit {index}" for index in range(7))
    ingest(client, owner, target, f"rating,review_text\n{csv_rows}")
    reviews = review_rows(client, owner, target)[::-1]
    ids = tuple(UUID(row["id"]) for row in reviews)
    fake_llm.respond_with(
        LLMResponse(
            ReplyOutcome.ANSWERED, "Reviewers praise quick pickup.", (ids[0], *ids)
        )
    )

    response = ask(client, owner, target)
    assert response.status_code == 200
    assert response.json()["evidence"] == [as_evidence(row) for row in reviews[:5]]


def test_answered_without_authorized_ids_falls_back_to_owned_reviews(
    client, as_user, fake_llm
):
    owner = as_user()
    target = create_target(client, owner, "Coffee shop")
    ingest(
        client,
        owner,
        target,
        "rating,review_text\n5,Fast pickup\n4,Friendly staff\n3,Slow wifi",
    )
    rows = review_rows(client, owner, target)
    fake_llm.respond_with(
        LLMResponse(
            ReplyOutcome.ANSWERED, "A reviewer reports fast pickup.", (uuid4(),)
        )
    )

    response = ask(client, owner, target)
    assert response.status_code == 200
    assert response.json()["status"] == "answered"
    expected = [as_evidence(row) for row in rows[:5]]
    assert response.json()["evidence"] == expected
    assert saved_evidence(client, owner, target) == expected
