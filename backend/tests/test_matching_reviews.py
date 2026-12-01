from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, update
from sqlalchemy.orm import Session

from app.models import QuestionExchange
from app.models.ingestion import Review
from app.qa.llm import LLMResponse, ReplyOutcome
from tests.test_question_evidence import as_evidence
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


def matches(client, owner, target, question, **params):
    return client.get(
        f"/api/targets/{target}/questions/{question}/matching-reviews",
        headers=owner,
        params=params,
    )


def test_larger_set_paginates_and_restores_with_current_review_metadata(
    client, as_user, fake_llm
):
    owner = as_user()
    target = create_target(client, owner, "Pickup cafe")
    csv_rows = "\n".join(f"5,Quick pickup at visit {i},2026-11-01" for i in range(22))
    ingest(
        client,
        owner,
        target,
        f"rating,review_text,review_date\n{csv_rows}\n"
        "4,Order ready when I arrived,\n3,Music was loud,2026-10-31",
    )
    rows = {row["review_text"]: row for row in review_rows(client, owner, target)}
    relevant = [rows[f"Quick pickup at visit {i}"] for i in reversed(range(22))]
    omitted_evidence = rows["Order ready when I arrived"]
    ids = tuple(UUID(row["id"]) for row in relevant)
    fake_llm.respond_with(
        LLMResponse(
            ReplyOutcome.ANSWERED,
            "Reviewers describe fast pickup.",
            (UUID(omitted_evidence["id"]), ids[2]),
            (ids[0], uuid4(), *ids),
        )
    )

    response = ask(client, owner, target, "What do people say about pickup?")
    assert response.status_code == 200
    answer = response.json()
    question = answer["id"]
    assert answer["review_count"] == 24 and answer["has_matching_reviews"] is True
    assert answer["evidence"] == [
        as_evidence(omitted_evidence),
        as_evidence(relevant[2]),
    ]
    assert history(client, owner, target).json()[0]["id"] == question
    assert history(client, owner, target).json()[0]["has_matching_reviews"] is True

    expected = [as_evidence(row) for row in [*relevant, omitted_evidence]]
    for offset, page in ((0, expected[:20]), (20, expected[20:]), (40, [])):
        stored = matches(client, owner, target, question, offset=offset)
        assert stored.status_code == 200
        assert stored.json() == {"reviews": page, "total": len(expected)}
    assert len(fake_llm.requests) == 1

    copied = client.post(
        f"/api/targets/{target}/copies", headers=owner, json={"name": "Copy"}
    )
    assert copied.status_code == 201
    copy_id = copied.json()["id"]
    copy_question = history(client, owner, copy_id).json()[0]
    copied_rows = {
        row["review_text"]: row for row in review_rows(client, owner, copy_id)
    }
    copied_matches = matches(
        client, owner, copy_id, copy_question["id"], limit=100
    ).json()
    assert copy_question["has_matching_reviews"] is True
    assert copied_matches == {
        "reviews": [as_evidence(copied_rows[row["review_text"]]) for row in expected],
        "total": len(expected),
    }
    assert {row["review_id"] for row in copied_matches["reviews"]}.isdisjoint(
        row["review_id"] for row in expected
    )
    assert matches(client, owner, copy_id, question).status_code == 404


def test_matching_review_references_are_scoped_at_save_and_at_read(
    client, database, as_user, fake_llm
):
    owner, other_owner = as_user(), as_user(USER_B_ID)
    target = create_target(client, owner, "Current")
    same_owner_target = create_target(client, owner, "Same owner other target")
    other_target = create_target(client, other_owner, "Other owner")
    ingest(client, owner, target, "rating,review_text\n5,Fast pickup\n4,Good pickup")
    for account, item in ((owner, same_owner_target), (other_owner, other_target)):
        ingest(client, account, item, "rating,review_text\n2,Private comment")
    own_reviews = review_rows(client, owner, target)
    own_ids = tuple(UUID(row["id"]) for row in own_reviews)
    foreign_ids = [
        UUID(review_rows(client, owner, same_owner_target)[0]["id"]),
        UUID(review_rows(client, other_owner, other_target)[0]["id"]),
    ]
    proposed = (*foreign_ids, uuid4(), *own_ids, own_ids[0])
    reply = LLMResponse(
        ReplyOutcome.ANSWERED, "Pickup was quick.", own_ids[:1], proposed
    )
    fake_llm.respond_with(reply, reply)
    answer = ask(client, owner, target).json()
    question = answer["id"]
    assert answer["has_matching_reviews"] is True
    with Session(database) as db:
        exchange = db.get(QuestionExchange, UUID(question))
        assert exchange.matching_review_ids == [str(id_) for id_ in own_ids]
        db.execute(
            update(QuestionExchange)
            .where(QuestionExchange.id == UUID(question))
            .values(
                matching_review_ids=[
                    "bad review ID",
                    {},
                    *(str(id_) for id_ in proposed),
                ]
            )
        )
        db.commit()

    assert matches(client, owner, target, question).json() == {
        "reviews": [as_evidence(row) for row in own_reviews],
        "total": 2,
    }
    assert matches(client, owner, same_owner_target, question).status_code == 404
    assert matches(client, other_owner, target, question).status_code == 404
    assert matches(client, None, target, question).status_code == 401
    other_answer = ask(client, other_owner, other_target).json()
    # Unauthorized foreign evidence IDs fall back to this target's owned review.
    assert other_answer["evidence"] == [
        as_evidence(review_rows(client, other_owner, other_target)[0])
    ]
    assert (
        matches(client, other_owner, other_target, other_answer["id"]).json()["total"]
        == 0
    )
    assert matches(client, owner, target, question, limit=101).status_code == 422

    with Session(database) as db:
        db.execute(delete(Review).where(Review.id == own_ids[1]))
        db.commit()
    assert matches(client, owner, target, question).json() == {
        "reviews": [],
        "total": 0,
    }
    assert history(client, owner, target).json()[0]["answer"] == "Pickup was quick."


@pytest.mark.parametrize("outcome", list(ReplyOutcome))
def test_legacy_and_no_additional_matches_load_safely(
    client, database, as_user, fake_llm, outcome
):
    owner = as_user()
    target = create_target(client, owner, "Cafe")
    ingest(client, owner, target, "rating,review_text\n5,Fast pickup")
    review_id = UUID(review_rows(client, owner, target)[0]["id"])
    legacy = QuestionExchange(
        id=uuid4(),
        target_id=UUID(target),
        question="Old question",
        answer="Old answer",
        status="answered",
        review_count=1,
        evidence_review_ids=[str(review_id)],
    )
    legacy_id = str(legacy.id)
    with Session(database) as db:
        db.add(legacy)
        db.commit()
    old = history(client, owner, target).json()[0]
    assert old["answer"] == "Old answer" and old["has_matching_reviews"] is False
    assert old["evidence"][0]["review_id"] == str(review_id)
    assert matches(client, owner, target, legacy_id).json() == {
        "reviews": [],
        "total": 0,
    }

    fake_llm.respond_with(LLMResponse(outcome, "Reply.", (review_id,), (review_id,)))
    body = ask(client, owner, target).json()
    assert body["has_matching_reviews"] is False
    assert matches(client, owner, target, body["id"]).json() == {
        "reviews": [],
        "total": 0,
    }
