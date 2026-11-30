import { useEffect, useState } from 'react'
import {
  ApiError, getMatchingReviews, MATCHING_REVIEW_PAGE_SIZE,
  type MatchingReviewPage, type ReviewAnswerResponse,
} from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { Alert } from '../ui/Alert'
import { ReviewItem } from './ReviewItem'

const noMatches = 'No additional matching reviews are available for this answer.'

interface RequestProps {
  apiBaseUrl: string
  token: string
  filterQuery: string
}

function MatchingReviewBrowser({ apiBaseUrl, token, filterQuery, targetId, questionId }: RequestProps & { targetId: string; questionId: string }) {
  const { expireSession } = useAuth()
  const [offset, setOffset] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<
    { kind: 'loading' | 'error' } | { kind: 'ready'; page: MatchingReviewPage }
  >({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    getMatchingReviews(apiBaseUrl, targetId, questionId, token, offset, controller.signal, filterQuery)
      .then((page) => { if (!controller.signal.aborted) setState({ kind: 'ready', page }) })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) void expireSession().catch(() => {})
        else if (error instanceof ApiError && error.status === 404) setState({ kind: 'ready', page: { reviews: [], total: 0 } })
        else setState({ kind: 'error' })
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, questionId, token, offset, attempt, expireSession, filterQuery])

  function changePage(next: number) {
    setState({ kind: 'loading' })
    setOffset(next)
  }

  return <div aria-live="polite" aria-busy={state.kind === 'loading'}>
    {state.kind === 'loading' && <p role="status">Loading matching reviews…</p>}
    {state.kind === 'error' && <>
      <Alert variant="danger">Matching reviews could not be loaded.</Alert>
      <button type="button" className="button button--secondary" onClick={() => {
        setState({ kind: 'loading' })
        setAttempt((value) => value + 1)
      }}>Retry matching reviews</button>
    </>}
    {state.kind === 'ready' && (state.page.total === 0 ? <p className="muted">{filterQuery ? 'No reviews for this answer match the applied filters.' : noMatches}</p> : <>
      {state.page.reviews.length > 0 ? <>
        <p>Showing matching reviews {offset + 1}–{offset + state.page.reviews.length} of {state.page.total}</p>
        <ul className="saved-review-list" aria-label="Matching reviews">
          {state.page.reviews.map((review) => <ReviewItem key={review.review_id} review={review} />)}
        </ul>
      </> : <p>No matching reviews on this page.</p>}
      <div className="saved-review-pagination">
        <button type="button" className="button button--secondary" disabled={offset === 0}
          onClick={() => changePage(Math.max(0, offset - MATCHING_REVIEW_PAGE_SIZE))}>Previous matching reviews</button>
        <button type="button" className="button button--secondary" disabled={offset + MATCHING_REVIEW_PAGE_SIZE >= state.page.total}
          onClick={() => changePage(offset + MATCHING_REVIEW_PAGE_SIZE)}>Next matching reviews</button>
      </div>
    </>)}
  </div>
}

export function MatchingReviews({ answer, apiBaseUrl, token, filterQuery }: RequestProps & { answer: ReviewAnswerResponse }) {
  const [open, setOpen] = useState(false)
  if (answer.status !== 'answered') return null
  if (!answer.id || !answer.has_matching_reviews) return <p className="muted">{noMatches}</p>

  return <>
    <button type="button" className="button button--secondary" aria-expanded={open}
      onClick={() => setOpen((value) => !value)}>{open ? 'Hide matching reviews' : 'View matching reviews'}</button>
    {open && <MatchingReviewBrowser key={filterQuery} apiBaseUrl={apiBaseUrl} token={token} filterQuery={filterQuery}
      targetId={answer.target_id} questionId={answer.id} />}
  </>
}
