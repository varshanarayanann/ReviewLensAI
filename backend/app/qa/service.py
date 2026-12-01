from collections.abc import Iterable, Sequence
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session

from app.models import AnalysisTarget, QuestionExchange
from app.models.ingestion import Review
from app.qa.context import review_context
from app.qa.llm import LLMClient, LLMRequest, ReplyOutcome, ReviewContext
from app.qa.prompt import build_system_prompt
from app.schemas.question import AnswerStatus, QuestionAnswer, ReviewEvidence

MAX_EVIDENCE_REVIEWS = 5


class TargetNotFoundError(Exception):
    """The target does not exist or belongs to another user."""


def answer_question(
    db: Session, owner_id: UUID, target_id: UUID, question: str, llm: LLMClient
) -> QuestionAnswer:
    target = db.scalar(
        select(AnalysisTarget).where(
            AnalysisTarget.id == target_id, AnalysisTarget.owner_id == owner_id
        )
    )
    if target is None:
        raise TargetNotFoundError
    reviews = review_context(db, owner_id, target.id)
    if not reviews:
        result = QuestionAnswer(
            id=uuid4(),
            target_id=target.id,
            status=AnswerStatus.NO_REVIEWS,
            answer=None,
            review_count=0,
        )
        save_exchange(db, question, result)
        return result
    response = llm.complete(
        LLMRequest(
            system_prompt=build_system_prompt(target),
            question=question,
            reviews=reviews,
        )
    )
    evidence: list[ReviewEvidence] = []
    matching_ids: list[str] = []
    if response.outcome is ReplyOutcome.ANSWERED:
        context_ids = {review.review_id for review in reviews}
        selected_ids = authorized_review_ids(response.evidence_review_ids, context_ids)[
            :MAX_EVIDENCE_REVIEWS
        ]
        matches = authorized_review_ids(response.matching_review_ids, context_ids)
        # Models sometimes omit citations even for grounded answers. Prefer any
        # authorized matching IDs, then fall back to real reviews from this
        # analysis so every answered response can show supporting evidence.
        if not selected_ids:
            selected_ids = matches[:MAX_EVIDENCE_REVIEWS] or representative_review_ids(
                reviews
            )
        sources = load_review_evidence(db, owner_id, target.id, selected_ids)
        evidence = [
            sources[review_id] for review_id in selected_ids if review_id in sources
        ]
        if set(matches).difference(sources):
            matching_ids = list(
                dict.fromkeys(
                    [*matches, *(str(review.review_id) for review in evidence)]
                )
            )
    result = QuestionAnswer(
        id=uuid4(),
        target_id=target.id,
        status=AnswerStatus(response.outcome.value),
        answer=response.text,
        review_count=len(reviews),
        evidence=evidence,
        has_matching_reviews=bool(matching_ids),
    )
    save_exchange(db, question, result, matching_ids)
    return result


def authorized_review_ids(
    selected: tuple[UUID, ...], context_ids: set[UUID]
) -> list[str]:
    return list(
        dict.fromkeys(
            str(review_id) for review_id in selected if review_id in context_ids
        )
    )


def representative_review_ids(reviews: Sequence[ReviewContext]) -> list[str]:
    """Pick real owned reviews when the model returns an answered result without IDs."""
    with_text = [
        str(review.review_id)
        for review in reviews
        if review.text and review.text.strip()
    ]
    chosen = with_text or [str(review.review_id) for review in reviews]
    return chosen[:MAX_EVIDENCE_REVIEWS]


def load_review_evidence(
    db: Session,
    owner_id: UUID,
    target_id: UUID,
    review_ids: Iterable[str],
    *,
    conditions: Sequence[ColumnElement[bool]] = (),
) -> dict[str, ReviewEvidence]:
    ids: set[UUID] = set()
    for review_id in review_ids:
        try:
            ids.add(UUID(review_id))
        except ValueError:
            continue
    if not ids:
        return {}
    rows = db.execute(
        select(Review.id, Review.review_text, Review.rating, Review.review_date)
        .join(AnalysisTarget, Review.target_id == AnalysisTarget.id)
        .where(
            Review.target_id == target_id,
            AnalysisTarget.owner_id == owner_id,
            Review.id.in_(ids),
            *conditions,
        )
    )
    return {
        str(row.id): ReviewEvidence(
            review_id=row.id,
            review_text=row.review_text,
            rating=row.rating,
            review_date=row.review_date,
        )
        for row in rows
    }


def save_exchange(
    db: Session,
    question: str,
    result: QuestionAnswer,
    matching_ids: list[str] | None = None,
) -> None:
    db.add(
        QuestionExchange(
            id=result.id,
            target_id=result.target_id,
            question=question,
            answer=result.answer,
            status=result.status.value,
            review_count=result.review_count,
            evidence_review_ids=[str(source.review_id) for source in result.evidence],
            matching_review_ids=matching_ids or [],
        )
    )
    # A successful response is returned only after the complete pair is durable.
    db.commit()
