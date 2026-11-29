import csv
from tempfile import SpooledTemporaryFile
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AnalysisTarget
from app.models.ingestion import Review


def build_review_csv(db: Session, target_id: UUID, owner_id: UUID):
    statement = (
        select(Review.id, Review.rating, Review.review_text)
        .join(AnalysisTarget, AnalysisTarget.id == Review.target_id)
        .where(Review.target_id == target_id, AnalysisTarget.owner_id == owner_id)
        .order_by(Review.id)
        .execution_options(yield_per=256)
    )
    # Finish one database snapshot before sending a downloadable response.
    output = SpooledTemporaryFile(
        max_size=1024 * 1024, mode="w+", encoding="utf-8", newline=""
    )
    try:
        writer = csv.writer(output)
        writer.writerow(("id", "rating", "review_text"))
        with db.execute(statement) as rows:
            for review_id, rating, text in rows:
                # A quoted CSV cell can still be evaluated by a spreadsheet.
                if text.lstrip().startswith(
                    ("=", "+", "-", "@", "＝", "＋", "－", "＠")
                ) or text.startswith(("\t", "\r", "\n")):
                    text = "'" + text
                writer.writerow((review_id, rating, text))
        output.seek(0)
        return output
    except BaseException:
        output.close()
        raise
