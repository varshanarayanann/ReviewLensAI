import json
from uuid import UUID

from app.qa.llm import LLMResponse, LLMUnavailableError, ReplyOutcome


def parse_model_reply(
    raw: str, numbered_review_ids: tuple[UUID, ...] = ()
) -> LLMResponse:
    """Parse the JSON reply format defined in the system prompt.

    Provider adapters call this on the model's raw text. A reply that breaks the
    contract is treated as a failed model call rather than shown to the user.
    """
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`").removeprefix("json").strip()
    try:
        data = json.loads(text)
        outcome = ReplyOutcome(data["outcome"])
        answer = data["answer"].strip()
    except (ValueError, KeyError, TypeError, AttributeError):
        raise LLMUnavailableError("Model reply did not follow the format.") from None
    if not answer:
        raise LLMUnavailableError("Model reply had an empty answer.")
    evidence_ids: list[UUID] = []
    raw_ids = data.get("evidence_review_ids")
    if outcome is ReplyOutcome.ANSWERED and isinstance(raw_ids, list):
        for value in raw_ids:
            if isinstance(value, str):
                try:
                    evidence_ids.append(UUID(value))
                except ValueError:
                    continue
    matched_ids: tuple[UUID, ...] = ()
    numbers = data.get("matching_review_numbers")
    if outcome is ReplyOutcome.ANSWERED and isinstance(numbers, list):
        matched_ids = tuple(
            numbered_review_ids[number - 1]
            for number in numbers
            if type(number) is int and 1 <= number <= len(numbered_review_ids)
        )
    return LLMResponse(outcome, answer, tuple(evidence_ids), matched_ids)
