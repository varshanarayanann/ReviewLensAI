from datetime import UTC, date, datetime
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base

if TYPE_CHECKING:
    from app.models.action_item import ActionItem


class IngestionRun(Base):
    __tablename__ = "ingestion_runs"
    __table_args__ = (
        CheckConstraint(
            "state IN ('processing', 'succeeded', 'partial', 'failed')",
            name="ingestion_runs_state_check",
        ),
        CheckConstraint(
            "persisted_count >= 0", name="ingestion_runs_persisted_count_check"
        ),
        CheckConstraint(
            "rejected_count >= 0", name="ingestion_runs_rejected_count_check"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    target_id: Mapped[UUID] = mapped_column(ForeignKey("analysis_targets.id"))
    state: Mapped[str] = mapped_column(String(16), default="processing")
    persisted_count: Mapped[int] = mapped_column(Integer, default=0)
    rejected_count: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        default=lambda: datetime.now(UTC),
    )


class Review(Base):
    __tablename__ = "reviews"
    __table_args__ = (
        UniqueConstraint("id", "target_id", name="reviews_id_target_unique"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    target_id: Mapped[UUID] = mapped_column(ForeignKey("analysis_targets.id"))
    run_id: Mapped[UUID] = mapped_column(ForeignKey("ingestion_runs.id"))
    review_text: Mapped[str] = mapped_column(Text)
    rating: Mapped[int] = mapped_column(Integer)
    review_date: Mapped[date | None] = mapped_column(Date)
    source_review_id: Mapped[str | None] = mapped_column(String(128), nullable=True)


class ActionItemReview(Base):
    __tablename__ = "action_item_reviews"
    __table_args__ = (
        ForeignKeyConstraint(
            ["action_item_id", "target_id"],
            ["action_items.id", "action_items.target_id"],
            name="action_item_reviews_action_target_fk",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["review_id", "target_id"],
            ["reviews.id", "reviews.target_id"],
            name="action_item_reviews_review_target_fk",
            ondelete="CASCADE",
        ),
        Index("action_item_reviews_review_idx", "review_id", "target_id"),
    )

    action_item_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    review_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    target_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    action_item: Mapped["ActionItem"] = relationship(back_populates="review_evidence")
    review: Mapped[Review] = relationship(overlaps="action_item,review_evidence")
