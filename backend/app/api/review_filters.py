from typing import Annotated

from fastapi import HTTPException, Query
from pydantic import ValidationError

from app.schemas.review import ReviewFilters

RatingParam = Annotated[str | None, Query(pattern=r"^[1-5]$")]
DateParam = Annotated[str | None, Query(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


def get_review_filters(
    min_rating: RatingParam = None,
    max_rating: RatingParam = None,
    start_date: DateParam = None,
    end_date: DateParam = None,
) -> ReviewFilters:
    try:
        return ReviewFilters.model_validate(
            {
                "min_rating": min_rating,
                "max_rating": max_rating,
                "start_date": start_date,
                "end_date": end_date,
            }
        )
    except ValidationError:
        raise HTTPException(
            422, "Enter valid rating and publication date ranges."
        ) from None
