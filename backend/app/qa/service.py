from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AnalysisTarget, QuestionExchange
from app.models.ingestion import Review
from app.qa.context import review_context
from app.qa.llm import LLMClient, LLMRequest, ReplyOutcome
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
    if response.outcome is ReplyOutcome.ANSWERED and response.evidence_review_ids:
        context_ids = {review.review_id for review in reviews}
        selected_ids = list(
            dict.fromkeys(
                str(review_id)
                for review_id in response.evidence_review_ids
                if review_id in context_ids
            )
        )[:MAX_EVIDENCE_REVIEWS]
        sources = load_review_evidence(db, owner_id, target.id, selected_ids)
        evidence = [
            sources[review_id] for review_id in selected_ids if review_id in sources
        ]
    result = QuestionAnswer(
        target_id=target.id,
        status=AnswerStatus(response.outcome.value),
        answer=response.text,
        review_count=len(reviews),
        evidence=evidence,
    )
    save_exchange(db, question, result)
    return result


def load_review_evidence(
    db: Session, owner_id: UUID, target_id: UUID, review_ids: Iterable[str]
) -> dict[str, ReviewEvidence]:
    ids = {UUID(review_id) for review_id in review_ids}
    if not ids:
        return {}
    rows = db.execute(
        select(Review.id, Review.review_text, Review.rating, Review.review_date)
        .join(AnalysisTarget, Review.target_id == AnalysisTarget.id)
        .where(
            Review.target_id == target_id,
            AnalysisTarget.owner_id == owner_id,
            Review.id.in_(ids),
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


def save_exchange(db: Session, question: str, result: QuestionAnswer) -> None:
    db.add(
        QuestionExchange(
            target_id=result.target_id,
            question=question,
            answer=result.answer,
            status=result.status.value,
            review_count=result.review_count,
            evidence_review_ids=[str(source.review_id) for source in result.evidence],
        )
    )
    # A successful response is returned only after the complete pair is durable.
    db.commit()
