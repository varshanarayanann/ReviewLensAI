from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ReviewFilters(BaseModel):
    min_rating: int | None = Field(default=None, ge=1, le=5)
    max_rating: int | None = Field(default=None, ge=1, le=5)
    start_date: date | None = None
    end_date: date | None = None

    @model_validator(mode="after")
    def validate_ranges(self) -> "ReviewFilters":
        if self.min_rating is not None and self.max_rating is not None:
            if self.min_rating > self.max_rating:
                raise ValueError("Minimum rating must be at most the maximum rating.")
        if self.start_date is not None and self.end_date is not None:
            if self.start_date > self.end_date:
                raise ValueError("Start date must be on or before the end date.")
        return self


class ReviewResponse(BaseModel):
    """Persisted review returned only after authorizing its parent target."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    target_id: UUID
    run_id: UUID
    review_text: str
    rating: int
    review_date: date | None = None
