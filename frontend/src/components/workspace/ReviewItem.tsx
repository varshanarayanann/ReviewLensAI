import { useState, type ReactNode } from 'react'
import type { ReviewContent } from '../../lib/api/client'
import { MESSAGES } from '../../lib/messages'

export function ReviewItem({ review, children }: { review: ReviewContent; children?: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  const long = review.review_text.length > 240 || review.review_text.split('\n').length > 4
  const reviewDate = review.review_date
  const dateLabel = reviewDate
    ? new Date(reviewDate).toLocaleDateString('en-US', {
        timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
      })
    : null
  return <li className="saved-review-item">
    <p><span className="saved-review-stars" aria-hidden="true">{'★'.repeat(review.rating)}</span> {review.rating} out of 5</p>
    {reviewDate && <p className="muted"><time dateTime={reviewDate}>{dateLabel}</time></p>}
    <p className={`saved-review-text${expanded ? '' : ' saved-review-text--clamped'}`}>
      {review.review_text || MESSAGES.ratingOnlyReview}
    </p>
    {long && <button type="button" className="button button--secondary" aria-expanded={expanded}
      onClick={() => setExpanded((value) => !value)}>{expanded ? 'Show less' : 'Show more'}</button>}
    {children}
  </li>
}
