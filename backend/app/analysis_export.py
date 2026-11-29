from datetime import UTC, datetime
from itertools import chain
from typing import TextIO
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import NoResultFound
from sqlalchemy.orm import Session

from app.models import AnalysisTarget, QuestionExchange
from app.models.ingestion import IngestionRun, Review


def literal_block(value: str) -> str:
    """Keep stored text literal in Markdown, including HTML and fenced blocks."""
    lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\n".join("    " + line for line in lines)


def write_analysis_markdown(
    db: Session, target_id: UUID, owner_id: UUID, output: TextIO
) -> str:
    """Write the owner-scoped snapshot and return its analysis name for the download."""
    ratings = (
        select(
            Review.target_id,
            func.count().label("count"),
            func.avg(Review.rating).label("average"),
        )
        .where(Review.target_id == target_id)
        .group_by(Review.target_id)
        .subquery()
    )
    latest = (
        select(IngestionRun.id)
        .where(IngestionRun.target_id == AnalysisTarget.id)
        .order_by(IngestionRun.created_at.desc(), IngestionRun.id.desc())
        .limit(1)
        .correlate(AnalysisTarget)
        .scalar_subquery()
    )
    statement = (
        select(
            AnalysisTarget,
            ratings.c.count,
            ratings.c.average,
            IngestionRun,
            QuestionExchange,
        )
        .select_from(AnalysisTarget)
        .outerjoin(ratings, ratings.c.target_id == AnalysisTarget.id)
        .outerjoin(IngestionRun, IngestionRun.id == latest)
        .outerjoin(QuestionExchange, QuestionExchange.target_id == AnalysisTarget.id)
        .where(AnalysisTarget.id == target_id, AnalysisTarget.owner_id == owner_id)
        .order_by(QuestionExchange.created_at, QuestionExchange.id)
        .execution_options(yield_per=128)
    )
    with db.execute(statement) as rows:
        first = next(rows, None)
        if first is None:
            raise NoResultFound
        target, count, average, run, first_exchange = first
        output.write(
            "# ReviewLens analysis\n\n"
            f"Exported: {datetime.now(UTC).isoformat(timespec='seconds')}\n\n"
            "## Analysis name\n\n"
            f"{literal_block(target.name)}\n\n"
        )
        platform = target.platform.value.replace("_", " ").title()
        output.write(
            f"## Source\n\nPlatform: {platform}\n\n"
            f"{literal_block(target.source_url)}\n\n"
        )
        output.write(f"## Ingestion summary\n\n- Saved reviews: {count or 0}\n")
        if average is not None:
            output.write(f"- Average rating: {average:.1f} / 5\n")
        if run is None:
            output.write("- No ingestion recorded.\n")
        else:
            output.write(f"- Latest ingestion: {run.state}\n")
            output.write(f"- Reviews saved in that run: {run.persisted_count}\n")
            output.write(f"- Records rejected in that run: {run.rejected_count}\n")
        output.write("\n## Q&A history\n\n")
        if first_exchange is None:
            output.write("No saved questions or answers.\n")
            return target.name
        exchanges = chain((first_exchange,), (row.QuestionExchange for row in rows))
        for index, exchange in enumerate(exchanges, 1):
            timestamp = exchange.created_at
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=UTC)
            outcome = exchange.status.replace("_", " ").capitalize()
            output.write(
                f"### Question {index}\n\n{literal_block(exchange.question)}\n\n"
            )
            output.write(f"- Saved: {timestamp.astimezone(UTC).isoformat()}\n")
            output.write(
                f"- Outcome: {outcome}\n"
                f"- Reviews at answer time: {exchange.review_count}\n\n"
            )
            answer = (
                literal_block(exchange.answer)
                if exchange.answer is not None
                else "No reviews were available when this question was asked."
            )
            output.write(f"**Answer**\n\n{answer}\n\n")
        return target.name
