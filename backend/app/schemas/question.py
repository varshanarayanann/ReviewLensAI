from datetime import UTC, date, datetime
from enum import Enum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class QuestionRequest(BaseModel):
    """Only the question is accepted; target and user come from the path and auth."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    question: str = Field(min_length=1, max_length=1000)


class AnswerStatus(str, Enum):
    ANSWERED = "answered"
    INSUFFICIENT_EVIDENCE = "insufficient_evidence"
    OUT_OF_SCOPE = "out_of_scope"
    NO_REVIEWS = "no_reviews"


class ReviewEvidence(BaseModel):
    review_id: UUID
    review_text: str
    rating: int
    review_date: date | None


class QuestionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    target_id: UUID
    status: AnswerStatus
    answer: str | None
    review_count: int = Field(ge=0)
    evidence: list[ReviewEvidence] = Field(default_factory=list)
    has_matching_reviews: bool = False


class MatchingReviewPage(BaseModel):
    reviews: list[ReviewEvidence]
    total: int = Field(ge=0)


class QuestionExchangeRead(QuestionAnswer):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)

    question: str
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def utc_timestamp(cls, value: datetime) -> datetime:
        # SQLite drops timezone information; stored timestamps are always UTC.
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value
