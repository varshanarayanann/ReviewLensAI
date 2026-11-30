import { useEffect, useState } from 'react'
import { ApiError, getReviewSummary, getSavedReviews, type PersistedReviewResponse } from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { MESSAGES } from '../../lib/messages'
import { Alert } from '../ui/Alert'
import { ExportAction } from './ExportAction'
import { ReviewItem } from './ReviewItem'

interface DatasetProps {
  apiBaseUrl: string
  targetId: string
  token: string
  total: number
  filterQuery: string
  onAccessDenied: () => void
}

function ReviewPage({ apiBaseUrl, targetId, token, total, filterQuery, onAccessDenied, preview }: DatasetProps & { preview: boolean }) {
  const { expireSession } = useAuth()
  const [offset, setOffset] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; reviews: PersistedReviewResponse[] }
  >({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    getSavedReviews(apiBaseUrl, targetId, token, offset, controller.signal, filterQuery, preview ? 3 : 20)
      .then((reviews) => {
        if (controller.signal.aborted) return
        if (!Array.isArray(reviews) || reviews.some((review) => review.target_id !== targetId)) throw new ApiError(503)
        setState({ kind: 'ready', reviews })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) void expireSession().catch(() => {})
        else if (error instanceof ApiError && [403, 404].includes(error.status)) onAccessDenied()
        else setState({ kind: 'error', message: error instanceof ApiError ? MESSAGES.savedReviewsUnavailable : MESSAGES.offline })
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, token, offset, attempt, expireSession, onAccessDenied, filterQuery, preview])

  return <div aria-live="polite" aria-busy={state.kind === 'loading'}>
    {state.kind === 'loading' && <p role="status">{preview ? 'Loading review preview…' : 'Loading saved reviews…'}</p>}
    {state.kind === 'error' && <>
      <Alert variant="danger">{state.message}</Alert>
      <button type="button" className="button button--secondary" onClick={() => {
        setState({ kind: 'loading' }); setAttempt((value) => value + 1)
      }}>{preview ? 'Retry review preview' : 'Retry saved reviews'}</button>
    </>}
    {state.kind === 'ready' && (state.reviews.length === 0
      ? <p>No reviews on this page. Refresh the workspace to reload the current dataset.</p>
      : <>
        {!preview && <p>Showing reviews {offset + 1}–{offset + state.reviews.length} of {total}</p>}
        <ul className="saved-review-list" aria-label={preview ? 'Review preview' : 'Saved reviews'}>
          {state.reviews.map((review) => <ReviewItem key={review.id} review={review} />)}
        </ul>
      </>)}
    {!preview && <div className="saved-review-pagination">
      <button type="button" className="button button--secondary" disabled={offset === 0 || state.kind === 'loading'}
        onClick={() => { setState({ kind: 'loading' }); setOffset((value) => Math.max(0, value - 20)) }}>Previous reviews</button>
      <button type="button" className="button button--secondary"
        disabled={state.kind !== 'ready' || offset + state.reviews.length >= total || state.reviews.length === 0}
        onClick={() => { setState({ kind: 'loading' }); setOffset((value) => value + 20) }}>Next reviews</button>
    </div>}
  </div>
}

function ReviewResults({ props, open, onToggle }: { props: DatasetProps; open: boolean; onToggle: () => void }) {
  const { apiBaseUrl, targetId, token, filterQuery, onAccessDenied } = props
  const { expireSession } = useAuth()
  const [filteredTotal, setFilteredTotal] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!filterQuery) return
    const controller = new AbortController()
    getReviewSummary(apiBaseUrl, targetId, token, filterQuery, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setFilteredTotal(result.review_count) })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof ApiError && failure.status === 401) void expireSession().catch(() => {})
        else if (failure instanceof ApiError && [403, 404].includes(failure.status)) onAccessDenied()
        else setError(failure instanceof ApiError ? MESSAGES.savedReviewsUnavailable : MESSAGES.offline)
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, token, filterQuery, attempt, expireSession, onAccessDenied])

  const total = filterQuery ? filteredTotal : props.total
  const emptyMessage = filterQuery ? 'No reviews match the applied filters.' : MESSAGES.savedReviewsEmpty
  return <>
    <h2 id="saved-reviews-title">{total === null ? 'Filtered reviews' : `${filterQuery ? 'Filtered reviews' : 'Reviews'} (${total})`}</h2>
    {total === null ? (error ? <>
      <Alert variant="danger">{error}</Alert>
      <button type="button" className="button button--secondary" onClick={() => {
        setError('')
        setAttempt((value) => value + 1)
      }}>Retry filtered reviews</button>
    </> : <p role="status">Loading filtered reviews…</p>) : <>
      {(total > 0 || open) &&
      <button type="button" className="button button--secondary" aria-expanded={open}
        onClick={onToggle}>{open ? 'Hide saved reviews' : 'View saved reviews'}</button>}
      {open ? (total === 0 ? <p role="status">{emptyMessage}</p> : <ReviewPage {...props} total={total} preview={false} />)
        : <section aria-labelledby="review-preview-title">
          <h3 id="review-preview-title">Review Preview</h3>
          {total === 0 ? <p role="status">{emptyMessage}</p> : <ReviewPage {...props} total={total} preview />}
        </section>}
    </>}
  </>
}

export function SavedReviewDataset(props: DatasetProps) {
  const [open, setOpen] = useState(false)
  return <section className="workspace-saved-reviews" aria-labelledby="saved-reviews-title">
    <ReviewResults key={props.filterQuery} props={props} open={open} onToggle={() => setOpen((value) => !value)} />
    <div className="saved-review-actions">
      <ExportAction format="csv" apiBaseUrl={props.apiBaseUrl} targetId={props.targetId}
        token={props.token} onAccessDenied={props.onAccessDenied} />
    </div>
  </section>
}
