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
