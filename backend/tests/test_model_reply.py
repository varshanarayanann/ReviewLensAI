import json
from uuid import uuid4

import pytest

from app.qa.llm import LLMUnavailableError, ReplyOutcome
from app.qa.reply import parse_model_reply


@pytest.mark.parametrize(
    "raw",
    [
        '{"outcome": "out_of_scope", "answer": "  Only these reviews.  "}',
        '```json\n{"outcome": "out_of_scope", "answer": "Only these reviews."}\n```',
    ],
)
def test_reply_in_the_prompt_format_is_parsed(raw):
    reply = parse_model_reply(raw)

    assert reply.outcome is ReplyOutcome.OUT_OF_SCOPE
    assert reply.text == "Only these reviews."
    assert reply.evidence_review_ids == ()


@pytest.mark.parametrize("outcome", list(ReplyOutcome))
def test_reply_preserves_only_well_formed_ids_for_answered_outcomes(outcome):
    review_id = uuid4()
    reply = parse_model_reply(
        json.dumps(
            {
                "outcome": outcome.value,
                "answer": "A response.",
                "evidence_review_ids": [
                    None,
                    {"quote": "fabricated"},
                    "bad ID",
                    str(review_id),
                ],
            }
        )
    )
    assert reply.evidence_review_ids == (
        (review_id,) if outcome is ReplyOutcome.ANSWERED else ()
    )


def test_malformed_optional_selection_leaves_the_answer_intact():
    reply = parse_model_reply(
        '{"outcome":"answered","answer":"Answer.","evidence_review_ids":"a string"}'
    )
    assert reply.text == "Answer."
    assert reply.evidence_review_ids == ()


@pytest.mark.parametrize(
    "raw",
    [
        "Customers love the pancakes.",
        '{"outcome": "maybe", "answer": "Unsure."}',
        '{"answer": "No outcome."}',
        '{"outcome": "answered"}',
        '{"outcome": "answered", "answer": "   "}',
        '{"outcome": "answered", "answer": 5}',
        '["answered", "A list, not an object."]',
    ],
)
def test_reply_that_breaks_the_format_is_a_failed_model_call(raw):
    with pytest.raises(LLMUnavailableError):
        parse_model_reply(raw)


@pytest.mark.parametrize("outcome", list(ReplyOutcome))
def test_matching_review_numbers_are_resolved_only_against_this_request(outcome):
    ids = (uuid4(), uuid4(), uuid4())
    reply = parse_model_reply(
        json.dumps(
            {
                "outcome": outcome.value,
                "answer": "Answer.",
                "matching_review_numbers": [
                    3,
                    0,
                    4,
                    True,
                    2.0,
                    "2",
                    str(uuid4()),
                    {},
                    1,
                ],
            }
        ),
        ids,
    )
    assert reply.matching_review_ids == (
        (ids[2], ids[0]) if outcome is ReplyOutcome.ANSWERED else ()
    )


def test_missing_or_malformed_matching_list_preserves_answer():
    ids = (uuid4(),)
    for value in ({}, {"matching_review_numbers": "1"}):
        reply = parse_model_reply(
            json.dumps(
                {
                    "outcome": "answered",
                    "answer": "Answer.",
                    **value,
                }
            ),
            ids,
        )
        assert reply.text == "Answer."
        assert reply.matching_review_ids == ()


def test_evidence_review_numbers_resolve_when_uuids_are_omitted():
    ids = (uuid4(), uuid4(), uuid4())
    reply = parse_model_reply(
        json.dumps(
            {
                "outcome": "answered",
                "answer": "Answer.",
                "evidence_review_ids": [2, "3", "not-a-number", 99],
                "matching_review_numbers": [1],
            }
        ),
        ids,
    )
    assert reply.evidence_review_ids == (ids[1], ids[2])
    assert reply.matching_review_ids == (ids[0],)


def test_matching_numbers_fill_empty_evidence_list():
    ids = (uuid4(), uuid4(), uuid4())
    reply = parse_model_reply(
        json.dumps(
            {
                "outcome": "answered",
                "answer": "Answer.",
                "evidence_review_ids": [],
                "matching_review_numbers": [3, 1, 2, 3],
            }
        ),
        ids,
    )
    assert reply.evidence_review_ids == (ids[2], ids[0], ids[1])
    assert reply.matching_review_ids == (ids[2], ids[0], ids[1], ids[2])
