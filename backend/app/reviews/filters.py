from sqlalchemy import ColumnElement

from app.models.ingestion import Review
from app.schemas.review import ReviewFilters


def review_filter_conditions(filters: ReviewFilters) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = []
    if filters.min_rating is not None:
        conditions.append(Review.rating >= filters.min_rating)
    if filters.max_rating is not None:
        conditions.append(Review.rating <= filters.max_rating)
    if filters.start_date is not None:
        conditions.append(Review.review_date >= filters.start_date)
    if filters.end_date is not None:
        conditions.append(Review.review_date <= filters.end_date)
    return conditions
