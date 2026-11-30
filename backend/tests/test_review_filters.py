from uuid import UUID

import pytest
from sqlalchemy.orm import Session

from app.models import QuestionExchange
from app.qa.llm import LLMResponse, ReplyOutcome
from tests.test_matching_reviews import matches
from tests.test_question_history import history
from tests.test_review_dataset_integration import as_user as as_user
from tests.test_review_dataset_integration import (
    ask,
    create_target,
    ingest,
    latest,
    review_rows,
    summary,
)
from tests.test_target_workflow import USER_B_ID
from tests.test_target_workflow import database as database

SAMPLE_CSV = (
    "rating,review_text,review_date\n"
    "1,Old review,2026-10-31\n"
    "2,Start boundary,2026-11-01\n"
    "3,Undated three,\n"
    "3,Between boundaries,2026-11-03\n"
    "4,End boundary,2026-11-05\n"
    "5,New review,2026-11-06\n"
    "5,Undated five,\n"
)


def filtered(client, owner, target, filters, *, limit=20, offset=0):
    return client.get(
        f"/api/targets/{target}/reviews",
        headers=owner,
        params={**filters, "limit": limit, "offset": offset},
    )


def filtered_summary(client, owner, target, filters):
    return client.get(
        f"/api/targets/{target}/reviews/summary", headers=owner, params=filters
    )


@pytest.mark.parametrize(
    ("filters", "expected"),
    [
        ({"min_rating": 4}, {"End boundary", "New review", "Undated five"}),
        ({"max_rating": 2}, {"Old review", "Start boundary"}),
        ({"min_rating": 1, "max_rating": 2}, {"Old review", "Start boundary"}),
        (
            {"min_rating": 4, "max_rating": 5},
            {"End boundary", "New review", "Undated five"},
        ),
        ({"min_rating": 3, "max_rating": 3}, {"Undated three", "Between boundaries"}),
        (
            {"start_date": "2026-11-01", "end_date": "2026-11-05"},
            {"Start boundary", "Between boundaries", "End boundary"},
        ),
        ({"start_date": "2026-11-05"}, {"End boundary", "New review"}),
        ({"end_date": "2026-11-01"}, {"Old review", "Start boundary"}),
        ({"start_date": "2026-11-05", "end_date": "2026-11-05"}, {"End boundary"}),
        (
            {
                "min_rating": 3,
                "max_rating": 4,
                "start_date": "2026-11-01",
                "end_date": "2026-11-05",
            },
            {"Between boundaries", "End boundary"},
        ),
        ({"min_rating": 5, "end_date": "2026-11-05"}, set()),
    ],
)
def test_inclusive_rating_and_date_filters_agree_with_count(
    client, as_user, filters, expected
):
    owner = as_user()
    target = create_target(client, owner, "Coffee shop")
    ingest(client, owner, target, SAMPLE_CSV)

    page = filtered(client, owner, target, filters)
    count = filtered_summary(client, owner, target, filters)
    assert page.status_code == count.status_code == 200
    assert {review["review_text"] for review in page.json()} == expected
    assert count.json()["review_count"] == len(expected)
    if not expected:
        assert count.json()["average_rating"] is None


def test_filtering_precedes_pagination_and_clear_restores_every_row(client, as_user):
    owner = as_user()
    target = create_target(client, owner, "Busy cafe")
    for batch in range(2):
        rows = "\n".join(
            f"{4 if i < 22 else 1},Review {batch}-{i},2026-11-02" for i in range(35)
        )
        ingest(client, owner, target, f"rating,review_text,review_date\n{rows}")
    all_rows = review_rows(client, owner, target)
    filters = {"min_rating": 4, "start_date": "2026-11-02"}
    observed = []
    for offset in (0, 20, 40, 60):
        page = filtered(client, owner, target, filters, offset=offset)
        assert page.status_code == 200
        assert len(page.json()) == max(0, min(20, 44 - offset))
        observed.extend(page.json())
    assert observed == [row for row in all_rows if row["rating"] == 4]
    assert filtered_summary(client, owner, target, filters).json()["review_count"] == 44
    assert filtered(client, owner, target, {}, limit=100).json() == all_rows
    assert filtered_summary(client, owner, target, {}).json()["review_count"] == 70


def test_invalid_filters_are_rejected_by_all_review_browsing_reads(client, as_user):
    owner = as_user()
    target = create_target(client, owner, "Cafe")
    for filters in (
        {"min_rating": "0"},
        {"max_rating": "6"},
        {"min_rating": "1.5"},
        {"max_rating": "2.0"},
        {"start_date": "tomorrow"},
        {"end_date": "2026-02-30"},
        {"start_date": "2026-11-01T00:00:00Z"},
        {"end_date": "1793491200"},
        {"min_rating": 4, "max_rating": 2},
        {"start_date": "2026-11-03", "end_date": "2026-11-02"},
    ):
        assert filtered(client, owner, target, filters).status_code == 422
        assert filtered_summary(client, owner, target, filters).status_code == 422
        assert matches(client, owner, target, target, **filters).status_code == 422


def test_filtered_lists_and_counts_are_scoped_to_current_owner_and_target(
    client, as_user
):
    owner, other_owner = as_user(), as_user(USER_B_ID)
    target = create_target(client, owner, "Current")
    sibling = create_target(client, owner, "Sibling")
    foreign = create_target(client, other_owner, "Private")
    for account, item, text in (
        (owner, target, "Current"),
        (owner, sibling, "Sibling"),
        (other_owner, foreign, "Private"),
    ):
        ingest(
            client,
            account,
            item,
            f"rating,review_text,review_date\n4,{text},2026-11-01\n"
            "2,Low rating,2026-11-01",
        )

    filters = {"min_rating": 4, "start_date": "2026-11-01"}
    for account, item, text in (
        (owner, target, "Current"),
        (owner, sibling, "Sibling"),
        (other_owner, foreign, "Private"),
    ):
        assert [
            row["review_text"]
            for row in filtered(client, account, item, filters).json()
        ] == [text]
        assert (
            filtered_summary(client, account, item, filters).json()["review_count"] == 1
        )
    for account in (owner, None):
        status = 404 if account else 401
        assert filtered(client, account, foreign, filters).status_code == status
        assert filtered_summary(client, account, foreign, filters).status_code == status


def test_answer_matches_filter_before_pagination_and_keep_the_saved_associations(
    client, database, as_user, fake_llm
):
    owner = as_user()
    target = create_target(client, owner, "Cafe")
    ingest(client, owner, target, SAMPLE_CSV)
    rows = review_rows(client, owner, target)
    ids = {row["review_text"]: UUID(row["id"]) for row in rows}
    evidence = ids["End boundary"]
    matching_ids = (ids["Start boundary"], evidence, ids["Undated five"])
    fake_llm.respond_with(
        LLMResponse(ReplyOutcome.ANSWERED, "Saved answer.", (evidence,), matching_ids)
    )
    answer = ask(client, owner, target).json()
    question = answer["id"]
    before_history = history(client, owner, target).json()
    before_summary = summary(client, owner, target)
    before_ingestion = latest(client, owner, target)
    before_target = client.get(f"/api/targets/{target}", headers=owner).json()

    page = matches(
        client, owner, target, question, min_rating=2, end_date="2026-11-05", limit=1
    )
    assert page.status_code == 200
    assert page.json()["total"] == 2
    assert [row["review_id"] for row in page.json()["reviews"]] == [
        str(matching_ids[0])
    ]
    second = matches(
        client,
        owner,
        target,
        question,
        min_rating=2,
        end_date="2026-11-05",
        limit=1,
        offset=1,
    ).json()
    assert second["total"] == 2 and second["reviews"][0]["review_id"] == str(evidence)
    only_representative = matches(
        client, owner, target, question, min_rating=4, end_date="2026-11-05"
    ).json()
    assert only_representative["total"] == 1
    assert only_representative["reviews"][0]["review_id"] == str(evidence)
    assert matches(
        client, owner, target, question, min_rating=5, end_date="2026-11-05"
    ).json() == {"reviews": [], "total": 0}
    sibling = create_target(client, owner, "Other cafe")
    assert matches(client, owner, sibling, question, min_rating=4).status_code == 404
    assert (
        matches(client, as_user(USER_B_ID), target, question, min_rating=4).status_code
        == 404
    )
    cleared = matches(client, owner, target, question).json()
    assert [review["review_id"] for review in cleared["reviews"]] == [
        str(id_) for id_ in matching_ids
    ]

    assert history(client, owner, target).json() == before_history
    assert summary(client, owner, target) == before_summary
    assert latest(client, owner, target) == before_ingestion
    assert client.get(f"/api/targets/{target}", headers=owner).json() == before_target
    assert review_rows(client, owner, target) == rows
    with Session(database) as db:
        exchange = db.get(QuestionExchange, UUID(question))
        assert exchange.evidence_review_ids == [str(evidence)]
        assert exchange.matching_review_ids == [str(id_) for id_ in matching_ids]
    assert len(fake_llm.requests) == 1
    assert ask(client, owner, target, "A fresh question").json()["review_count"] == len(
        rows
    )
