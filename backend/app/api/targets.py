import logging
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from functools import partial
from tempfile import SpooledTemporaryFile
from typing import TextIO
from uuid import UUID, uuid4

import fastapi
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import NoResultFound, SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from app.analysis_export import write_analysis_markdown
from app.api.review_filters import get_review_filters
from app.auth.dependencies import get_current_user
from app.auth.tokens import CurrentUser
from app.db import get_db
from app.export_names import ExportSuffix, export_disposition
from app.models import ActionItem, ActionItemReview, AnalysisTarget, QuestionExchange
from app.models.ingestion import IngestionRun, Review
from app.reviews.csv_source import ReviewSourceError, parse_csv_reviews
from app.reviews.export import write_review_csv
from app.reviews.filters import review_filter_conditions
from app.reviews.google_maps import ApifyReviewSource, ReviewCollectionError
from app.reviews.normalization import normalize_reviews
from app.schemas import target_list
from app.schemas.analysis_target import (
    AnalysisTargetCopy,
    AnalysisTargetCreate,
    AnalysisTargetRead,
    AnalysisTargetUpdate,
)
from app.schemas.ingestion_result import IngestionResult
from app.schemas.review import ReviewFilters, ReviewResponse
from app.schemas.review_summary import ReviewSummary

router = APIRouter(prefix="/api/targets", dependencies=[Depends(get_current_user)])
logger = logging.getLogger(__name__)
INGESTION_UNAVAILABLE_DETAIL = (
    "Ingestion could not be recorded. Please try again shortly."
)


def rollback_safely(db: Session, target_id: UUID, run_id: UUID, stage: str) -> None:
    try:
        db.rollback()
    except SQLAlchemyError as exc:
        logger.error(
            "Ingestion %s for target %s rollback failed during %s (%s)",
            run_id,
            target_id,
            stage,
            type(exc).__name__,
        )


def owned(target_id: UUID, user: CurrentUser, db: Session) -> AnalysisTarget:
    target = db.scalar(
        select(AnalysisTarget).where(
            AnalysisTarget.id == target_id, AnalysisTarget.owner_id == UUID(user.id)
        )
    )
    if target is None:
        raise HTTPException(404, "Analysis target not found.")
    return target


@router.patch("/{target_id}", response_model=AnalysisTargetRead)
def rename_target(
    target_id: UUID,
    body: AnalysisTargetUpdate,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = owned(target_id, user, db)
    target.name = body.name
    db.commit()
    db.refresh(target)
    return target


@router.post("/{target_id}/copies", status_code=201, response_model=AnalysisTargetRead)
def copy_target(
    target_id: UUID,
    body: AnalysisTargetCopy,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Save As: copy reviews and Q&A into a new identity; leave action items empty."""
    source = owned(target_id, user, db)
    try:
        copy = AnalysisTarget(
            id=uuid4(),
            owner_id=source.owner_id,
            name=body.name,
            platform=source.platform,
            source_url=source.source_url,
        )
        db.add(copy)
        db.flush()

        reviews = db.scalars(
            select(Review).where(Review.target_id == source.id).order_by(Review.id)
        ).all()
        review_ids: dict[str, str] = {}
        if reviews:
            run = IngestionRun(
                target_id=copy.id,
                state="succeeded",
                persisted_count=len(reviews),
                rejected_count=0,
            )
            db.add(run)
            db.flush()
            for review in reviews:
                new_id = uuid4()
                review_ids[str(review.id)] = str(new_id)
                db.add(
                    Review(
                        id=new_id,
                        target_id=copy.id,
                        run_id=run.id,
                        review_text=review.review_text,
                        rating=review.rating,
                        review_date=review.review_date,
                        source_review_id=review.source_review_id,
                    )
                )

        for exchange in db.scalars(
            select(QuestionExchange)
            .where(QuestionExchange.target_id == source.id)
            .order_by(QuestionExchange.created_at, QuestionExchange.id)
        ).all():
            db.add(
                QuestionExchange(
                    target_id=copy.id,
                    question=exchange.question,
                    answer=exchange.answer,
                    status=exchange.status,
                    review_count=exchange.review_count,
                    evidence_review_ids=[
                        review_ids[review_id]
                        for review_id in exchange.evidence_review_ids
                        if review_id in review_ids
                    ],
                    matching_review_ids=[
                        review_ids[review_id]
                        for review_id in exchange.matching_review_ids
                        if review_id in review_ids
                    ],
                    created_at=exchange.created_at,
                )
            )

        db.commit()
        db.refresh(copy)
    except SQLAlchemyError as exc:
        try:
            db.rollback()
        except SQLAlchemyError as rollback_error:
            logger.error(
                "Target copy rollback failed (%s)", type(rollback_error).__name__
            )
        logger.warning("Target %s copy failed (%s)", target_id, type(exc).__name__)
        raise HTTPException(
            503, "The analysis could not be copied. Try again shortly."
        ) from None
    return copy


@router.delete("/{target_id}", status_code=204)
def delete_target(
    target_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        target = db.scalar(
            select(AnalysisTarget)
            .where(
                AnalysisTarget.id == target_id,
                AnalysisTarget.owner_id == UUID(user.id),
            )
            .with_for_update()
        )
        if target is None:
            raise HTTPException(404, "Analysis target not found.")
        # The provider is bounded to 135 seconds. Protect a current attempt,
        # while allowing cleanup of abandoned runs after a crashed process.
        active_run = db.scalar(
            select(IngestionRun.id).where(
                IngestionRun.target_id == target_id,
                IngestionRun.state == "processing",
                IngestionRun.created_at > datetime.now(UTC) - timedelta(minutes=3),
            )
        )
        if active_run is not None:
            raise HTTPException(
                409, "Reviews are being collected. Try deleting the target later."
            )
        db.execute(
            delete(QuestionExchange).where(QuestionExchange.target_id == target_id)
        )
        db.execute(
            delete(ActionItemReview).where(ActionItemReview.target_id == target_id)
        )
        db.execute(delete(ActionItem).where(ActionItem.target_id == target_id))
        db.execute(delete(Review).where(Review.target_id == target_id))
        db.execute(delete(IngestionRun).where(IngestionRun.target_id == target_id))
        db.execute(delete(AnalysisTarget).where(AnalysisTarget.id == target_id))
        db.commit()
    except SQLAlchemyError as exc:
        try:
            db.rollback()
        except SQLAlchemyError as rollback_error:
            logger.error(
                "Target deletion rollback failed (%s)", type(rollback_error).__name__
            )
        logger.warning("Target %s deletion failed (%s)", target_id, type(exc).__name__)
        raise HTTPException(
            503, "The analysis target could not be deleted. Try again shortly."
        ) from None
    return Response(status_code=204)


@router.get("/{target_id}/reviews", response_model=list[ReviewResponse])
def list_reviews(
    target_id: UUID,
    limit: int = fastapi.Query(default=50, ge=1, le=100),
    offset: int = fastapi.Query(default=0, ge=0),
    filters: ReviewFilters = Depends(get_review_filters),
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = owned(target_id, user, db)
    return db.scalars(
        select(Review)
        .where(Review.target_id == target.id, *review_filter_conditions(filters))
        .order_by(Review.id)
        .limit(limit)
        .offset(offset)
    ).all()


def export_attachment(
    target_id: UUID,
    suffix: ExportSuffix,
    media_type: str,
    write: Callable[[TextIO], str],
) -> StreamingResponse:
    # Finish the database read before sending headers; large files spill to disk.
    output = SpooledTemporaryFile(
        max_size=1024 * 1024, mode="w+", encoding="utf-8", newline=""
    )
    try:
        name = write(output)
        output.seek(0)
        return StreamingResponse(
            iter(partial(output.read, 64 * 1024), ""),
            media_type=media_type,
            headers={
                "Content-Disposition": export_disposition(name, target_id, suffix),
                "Cache-Control": "private, no-store",
            },
            background=BackgroundTask(output.close),
        )
    except BaseException:
        output.close()
        raise


@router.get(
    "/{target_id}/reviews/export.csv",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/csv": {}}}},
)
def export_reviews(
    target_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = owned(target_id, user, db)
    return export_attachment(
        target.id,
        "reviews.csv",
        "text/csv; charset=utf-8",
        partial(write_review_csv, db, target, UUID(user.id)),
    )


@router.get(
    "/{target_id}/export.md",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/markdown": {}}}},
)
def export_analysis(
    target_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return export_attachment(
            target_id,
            "analysis.md",
            "text/markdown; charset=utf-8",
            partial(write_analysis_markdown, db, target_id, UUID(user.id)),
        )
    except NoResultFound:
        raise HTTPException(404, "Analysis target not found.") from None
    except SQLAlchemyError:
        raise HTTPException(
            503, "The analysis could not be exported. Try again."
        ) from None


@router.get("/{target_id}/reviews/summary", response_model=ReviewSummary)
def review_summary(
    target_id: UUID,
    filters: ReviewFilters = Depends(get_review_filters),
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = owned(target_id, user, db)
    review_count, average_rating = db.execute(
        select(func.count(Review.id), func.avg(Review.rating)).where(
            Review.target_id == target.id, *review_filter_conditions(filters)
        )
    ).one()
    return ReviewSummary(
        target_id=target.id,
        review_count=review_count,
        average_rating=average_rating,
    )


@router.post("", status_code=201)
def create_target(
    body: AnalysisTargetCreate,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Ownership comes only from verified auth; copy editable fields explicitly.
    target = AnalysisTarget(
        id=uuid4(),
        owner_id=UUID(user.id),
        name=body.name,
        platform=body.platform,
        source_url=body.source_url,
    )
    db.add(target)
    db.commit()
    db.refresh(target)
    return {"id": target.id, "name": target.name, "source_url": target.source_url}


class CsvImport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    csv_text: str = Field(min_length=1, max_length=1_000_000)


class GoogleMapsImport(BaseModel):
    model_config = ConfigDict(extra="forbid")


def get_google_maps_source(request: Request) -> ApifyReviewSource:
    settings = request.app.state.settings
    return ApifyReviewSource(
        settings.apify_api_token,
        settings.review_max_per_run,
        settings.review_max_charge_usd,
    )


@router.post("/{target_id}/ingestions/google-maps", response_model=IngestionResult)
def ingest_google_maps(
    target_id: UUID,
    body: GoogleMapsImport,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    source: ApifyReviewSource = Depends(get_google_maps_source),
):
    target = owned(target_id, user, db)
    if not source.configured:
        raise HTTPException(
            503, "Google Maps collection is unavailable. Upload a CSV instead."
        )
    return persist_ingestion(
        db, target, lambda: source.collect(target.source_url), allow_rating_only=True
    )


@router.post("/{target_id}/ingestions", response_model=IngestionResult)
def ingest(
    target_id: UUID,
    body: CsvImport,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Child records inherit ownership from this authorized, persisted target.
    target = owned(target_id, user, db)
    try:
        records = parse_csv_reviews(body.csv_text)
    except ReviewSourceError:
        raise HTTPException(
            422,
            "Provide a CSV with rating and review_text columns and 1–1,000 "
            "reviews (maximum 1 MB).",
        ) from None
    return persist_ingestion(db, target, lambda: records, csv_ratings=True)


def source_review_id_of(metadata: Mapping[str, object]) -> str | None:
    value = metadata.get("source_review_id")
    if isinstance(value, str):
        cleaned = value.strip()
        return cleaned or None
    return None


def identity_keys(
    review_text: str,
    rating: int,
    review_date: object,
    source_review_id: str | None,
) -> set[tuple[object, ...]]:
    """Keys used to recognize a review already saved for this analysis."""
    keys: set[tuple[object, ...]] = set()
    if source_review_id:
        keys.add(("source", source_review_id))
    if review_text:
        # Ignore publication-day drift across refreshes for written reviews.
        keys.add(("text", review_text, rating))
    else:
        keys.add(("rating_only", rating, review_date))
    return keys


def existing_review_keys(db: Session, target_id: UUID) -> set[tuple[object, ...]]:
    keys: set[tuple[object, ...]] = set()
    for row in db.execute(
        select(
            Review.review_text,
            Review.rating,
            Review.review_date,
            Review.source_review_id,
        ).where(Review.target_id == target_id)
    ):
        keys.update(
            identity_keys(
                row.review_text, row.rating, row.review_date, row.source_review_id
            )
        )
    return keys


def persist_ingestion(
    db: Session,
    target: AnalysisTarget,
    load_records: Callable[[], list[object]],
    *,
    csv_ratings: bool = False,
    allow_rating_only: bool = False,
) -> IngestionResult:
    target_id = target.id
    run = IngestionRun(target_id=target.id)
    db.add(run)
    try:
        db.commit()
        db.refresh(run)
    except SQLAlchemyError as exc:
        logger.error(
            "Ingestion %s for target %s run creation failed (%s)",
            run.id,
            target.id,
            type(exc).__name__,
        )
        rollback_safely(db, target.id, run.id, "run creation")
        raise HTTPException(503, INGESTION_UNAVAILABLE_DETAIL) from None
    run_id = run.id
    try:
        records = load_records()
        route_records: list[object] = []
        for record in records:
            if csv_ratings and isinstance(record, Mapping) and "rating" in record:
                record = dict(record)
                try:
                    record["rating"] = int(record.get("rating") or "")
                except (TypeError, ValueError):
                    # Preserve the route's integer-form rating contract.
                    record["rating"] = None
            route_records.append(record)

        normalized = normalize_reviews(
            route_records, allow_rating_only=allow_rating_only
        )
        existing_keys = existing_review_keys(db, target.id)
        rows: list[Review] = []
        skipped_duplicates = 0
        for review in normalized.reviews:
            source_review_id = source_review_id_of(review.source_metadata)
            keys = identity_keys(
                review.review_text, review.rating, review.review_date, source_review_id
            )
            # Only skip against reviews already saved for this target. Identical
            # rows in the same import batch remain distinct records.
            if keys & existing_keys:
                skipped_duplicates += 1
                continue
            rows.append(
                Review(
                    target_id=target.id,
                    run_id=run_id,
                    review_text=review.review_text,
                    rating=review.rating,
                    review_date=review.review_date,
                    source_review_id=source_review_id,
                )
            )
        if rows:
            db.add_all(rows)
        logger.info(
            "Ingestion %s target %s: accepted=%s new=%s "
            "skipped_duplicates=%s rejected=%s",
            run_id,
            target.id,
            len(normalized.reviews),
            len(rows),
            skipped_duplicates,
            len(normalized.rejected),
        )
        if not normalized.reviews:
            run.state = "failed"
        elif normalized.rejected and rows:
            run.state = "partial"
        elif normalized.rejected and not rows:
            # Source had rejects and every accepted row was already saved.
            run.state = "partial"
        else:
            # New rows, or a refresh that only found duplicates.
            run.state = "succeeded"
        run.persisted_count = len(rows)
        run.rejected_count = len(normalized.rejected)
        db.commit()
    except (SQLAlchemyError, ReviewCollectionError) as exc:
        rollback_safely(db, target.id, run_id, "review persistence")
        # Do not log CSV contents, driver parameters, or raw provider errors.
        logger.warning("Ingestion %s failed (%s)", run_id, type(exc).__name__)
        try:
            run = db.get(IngestionRun, run_id)
            run.state = "failed"
            run.persisted_count = 0
            run.rejected_count = 0
            db.commit()
        except SQLAlchemyError as recovery_error:
            logger.error(
                "Ingestion %s for target %s failure outcome could not be recorded (%s)",
                run_id,
                target.id,
                type(recovery_error).__name__,
            )
            rollback_safely(db, target.id, run_id, "failure outcome")
            raise HTTPException(503, INGESTION_UNAVAILABLE_DETAIL) from None
    return IngestionResult(
        run_id=run_id,
        target_id=target_id,
        state=run.state,
        persisted_count=run.persisted_count,
        rejected_count=run.rejected_count,
    )


@router.get("/{target_id}/ingestions/latest", response_model=IngestionResult | None)
def latest(
    target_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    owned(target_id, user, db)
    run = db.scalar(
        select(IngestionRun)
        .where(IngestionRun.target_id == target_id)
        .order_by(IngestionRun.created_at.desc(), IngestionRun.id.desc())
    )
    if run is None:
        return None
    return IngestionResult(
        run_id=run.id,
        target_id=target_id,
        state=run.state,
        persisted_count=run.persisted_count,
        rejected_count=run.rejected_count,
    )


@router.get("/{target_id}", response_model=AnalysisTargetRead)
def read_target(
    target_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = owned(target_id, user, db)
    return target


@router.get("", response_model=list[target_list.AnalysisTargetResponse])
def list_targets(
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return db.scalars(
        select(AnalysisTarget)
        .where(AnalysisTarget.owner_id == UUID(user.id))
        .order_by(AnalysisTarget.created_at.desc(), AnalysisTarget.id.desc())
    ).all()
