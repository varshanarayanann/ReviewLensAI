import type { ReviewAnswerResponse } from '../../lib/api/client'
import { ReviewItem } from './ReviewItem'

export function SupportingReviews({ answer }: { answer: ReviewAnswerResponse }) {
  if (answer.status !== 'answered') return null

  const reviews = answer.evidence ?? []
  if (reviews.length === 0) {
    return <p className="muted">No supporting reviews are available for this answer.</p>
  }

  return <>
    <h4>Supporting reviews</h4>
    <ul className="saved-review-list" aria-label="Supporting reviews">
      {reviews.map((review) => <ReviewItem key={review.review_id} review={review} />)}
    </ul>
  </>
}
