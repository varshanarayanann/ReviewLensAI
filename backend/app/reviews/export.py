import csv
from typing import TextIO
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AnalysisTarget
from app.models.ingestion import Review


def write_review_csv(
    db: Session, target: AnalysisTarget, owner_id: UUID, output: TextIO
) -> str:
    statement = (
        select(Review.id, Review.rating, Review.review_text, Review.review_date)
        .join(AnalysisTarget, AnalysisTarget.id == Review.target_id)
        .where(Review.target_id == target.id, AnalysisTarget.owner_id == owner_id)
        .order_by(Review.id)
        .execution_options(yield_per=256)
    )
    writer = csv.writer(output)
    writer.writerow(("id", "rating", "review_text", "review_date"))
    with db.execute(statement) as rows:
        for review_id, rating, text, review_date in rows:
            # A quoted CSV cell can still be evaluated by a spreadsheet.
            if text.lstrip().startswith(
                ("=", "+", "-", "@", "＝", "＋", "－", "＠")
            ) or text.startswith(("\t", "\r", "\n")):
                text = "'" + text
            writer.writerow((review_id, rating, text, review_date))
    return target.name
