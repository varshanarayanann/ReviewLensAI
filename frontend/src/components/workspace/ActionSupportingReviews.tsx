import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  ApiError, getActionSupportingReviews, getSavedReviews, linkActionReviews, unlinkActionReview,
  type PersistedReviewResponse,
} from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { MESSAGES } from '../../lib/messages'
import { Alert } from '../ui/Alert'
import { ReviewItem } from './ReviewItem'

const PAGE_SIZE = 20

type ReviewLoad = { kind: 'loading' } | { kind: 'error'; message: string }
  | { kind: 'ready'; reviews: PersistedReviewResponse[] }

type EvidenceChange = { kind: 'link'; reviewIds: string[] } | { kind: 'unlink'; reviewId: string }

interface ReviewScope {
  apiBaseUrl: string
  targetId: string
  token: string
  onAccessDenied: () => void
}

interface SupportingReviewProps extends ReviewScope {
  actionId: string
  open: boolean
  onToggle: () => void
}

interface PickerProps extends ReviewScope {
  linkedIds: ReadonlySet<string>
  linking: boolean
  problem: string
  onFailure: (failure: unknown) => boolean
  onLink: (reviewIds: string[]) => void
}

function requireScopedReviews(reviews: PersistedReviewResponse[], targetId: string) {
  if (!Array.isArray(reviews) || reviews.some((review) => review?.target_id !== targetId)) throw new ApiError(503)
  return reviews
}

function ActionReviewPicker({ apiBaseUrl, targetId, token, onAccessDenied, linkedIds, linking, problem, onFailure, onLink }: PickerProps) {
  const [page, setPage] = useState<ReviewLoad>({ kind: 'loading' })
  const [offset, setOffset] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set())
  const headingId = useId()
  const selectedIds = [...selection].filter((id) => !linkedIds.has(id))

  useEffect(() => {
    const controller = new AbortController()
    // One extra record indicates whether another page exists without a count query.
    getSavedReviews(apiBaseUrl, targetId, token, offset, controller.signal, '', PAGE_SIZE + 1)
      .then((reviews) => {
        if (controller.signal.aborted) return
        setPage({ kind: 'ready', reviews: requireScopedReviews(reviews, targetId) })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted || onFailure(failure)) return
        if (failure instanceof ApiError && failure.status === 404) onAccessDenied()
        else setPage({ kind: 'error', message: failure instanceof ApiError ? MESSAGES.actionReviewPickerLoadFailed : MESSAGES.offline })
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, token, offset, attempt, onAccessDenied, onFailure])

  function changePage(next: number) {
    setPage({ kind: 'loading' })
    setOffset(next)
  }

  function selectReview(id: string, checked: boolean) {
    if (linkedIds.has(id)) return
    setSelection((previous) => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selectedIds.length && page.kind === 'ready' && !linking) onLink(selectedIds)
  }

  const moreReviews = page.kind === 'ready' && page.reviews.length > PAGE_SIZE
  const visibleReviews = page.kind === 'ready' ? page.reviews.slice(0, PAGE_SIZE) : []
  return <form className="action-review-picker" aria-labelledby={headingId} onSubmit={submit}>
    <h5 id={headingId}>Select saved reviews</h5>
    {problem && <Alert variant="danger">{problem}</Alert>}
    <div aria-busy={page.kind === 'loading'}>
      {page.kind === 'loading' && <p role="status">Loading saved reviews for selection…</p>}
      {page.kind === 'error' && <>
        <Alert variant="danger">{page.message}</Alert>
        <button type="button" className="button button--secondary" onClick={() => {
          setPage({ kind: 'loading' })
          setAttempt((value) => value + 1)
        }}>Retry saved reviews for selection</button>
      </>}
      {page.kind === 'ready' && (visibleReviews.length === 0
        ? <p role="status" className="muted">{offset ? 'No saved reviews on this page.' : 'No saved reviews are available to link.'}</p>
        : <>
          <p>Showing saved reviews {offset + 1}–{offset + visibleReviews.length}</p>
          <ul className="saved-review-list" aria-label="Saved reviews for selection">
            {visibleReviews.map((review, index) => {
              const linked = linkedIds.has(review.id)
              return <ReviewItem key={review.id} review={review}>
                {linked ? <p className="muted">Already linked</p> : <label className="action-review-choice">
                  <input type="checkbox" checked={selection.has(review.id)} disabled={linking}
                    onChange={(event) => selectReview(review.id, event.target.checked)} />
                  Select review {offset + index + 1}
                </label>}
              </ReviewItem>
            })}
          </ul>
        </>)}
    </div>
    {(offset > 0 || moreReviews) && <div className="action-tracker-buttons">
      <button type="button" className="button button--secondary" disabled={linking || offset === 0 || page.kind === 'loading'}
        onClick={() => changePage(offset - PAGE_SIZE)}>Previous reviews to select</button>
      <button type="button" className="button button--secondary" disabled={linking || !moreReviews}
        onClick={() => changePage(offset + PAGE_SIZE)}>Next reviews to select</button>
    </div>}
    <div className="action-tracker-buttons">
      <span role="status">{selectedIds.length} selected</span>
      <button type="submit" className="button button--primary" disabled={linking || !selectedIds.length || page.kind !== 'ready'}>
        {linking ? 'Linking reviews…' : 'Link selected reviews'}
      </button>
    </div>
  </form>
}

function SupportingReviewPanel({ apiBaseUrl, targetId, token, actionId, onAccessDenied }: ReviewScope & { actionId: string }) {
  const { expireSession } = useAuth()
  const [evidence, setEvidence] = useState<ReviewLoad>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pending, setPending] = useState<EvidenceChange | null>(null)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const writeRequest = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const pickerId = useId()

  const handleAccess = useCallback((failure: unknown) => {
    if (!(failure instanceof ApiError)) return false
    if (failure.status === 401) void expireSession().catch(() => {})
    else if (failure.status === 403) onAccessDenied()
    else return false
    return true
  }, [expireSession, onAccessDenied])

  useEffect(() => {
    const controller = new AbortController()
    getActionSupportingReviews(apiBaseUrl, targetId, token, actionId, controller.signal)
      .then((reviews) => {
        if (controller.signal.aborted) return
        setEvidence({ kind: 'ready', reviews: requireScopedReviews(reviews, targetId) })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted || handleAccess(failure)) return
        setEvidence({ kind: 'error', message: failure instanceof ApiError ? MESSAGES.actionReviewsLoadFailed : MESSAGES.offline })
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, token, actionId, attempt, handleAccess])

  useEffect(() => () => writeRequest.current?.abort(), [])

  function reloadEvidence() {
    setEvidence({ kind: 'loading' })
    setAttempt((value) => value + 1)
  }

  function togglePicker() {
    setNotice('')
    setProblem('')
    setPickerOpen((open) => !open)
  }

  async function save(change: EvidenceChange) {
    if (writeRequest.current) return
    const controller = new AbortController()
    writeRequest.current = controller
    setPending(change)
    setProblem('')
    setNotice('')
    try {
      if (change.kind === 'link') {
        await linkActionReviews(apiBaseUrl, targetId, token, actionId, change.reviewIds, controller.signal)
      } else {
        await unlinkActionReview(apiBaseUrl, targetId, token, actionId, change.reviewId, controller.signal)
      }
      if (controller.signal.aborted) return
      setPickerOpen(false)
      setNotice(change.kind === 'link' ? 'Supporting reviews linked.' : 'Review unlinked.')
      reloadEvidence()
      heading.current?.focus()
    } catch (failure) {
      if (controller.signal.aborted || handleAccess(failure)) return
      if (!(failure instanceof ApiError)) setProblem(MESSAGES.offline)
      else if (change.kind === 'unlink') setProblem(MESSAGES.actionReviewUnlinkFailed)
      else if (failure.status === 404 || failure.status === 422) setProblem(MESSAGES.actionReviewsInvalid)
      else setProblem(MESSAGES.actionReviewsLinkFailed)
    } finally {
      writeRequest.current = null
      if (!controller.signal.aborted) setPending(null)
    }
  }

  return <section className="action-supporting-reviews" aria-labelledby={headingId}>
    <h4 id={headingId} ref={heading} tabIndex={-1}>Supporting reviews</h4>
    {notice && <Alert variant="success">{notice}</Alert>}
    {!pickerOpen && problem && <Alert variant="danger">{problem}</Alert>}
    {evidence.kind === 'loading' && <p role="status">Loading supporting reviews…</p>}
    {evidence.kind === 'error' && <>
      <Alert variant="danger">{evidence.message}</Alert>
      <button type="button" className="button button--secondary" onClick={reloadEvidence}>Retry supporting reviews</button>
    </>}
    {evidence.kind === 'ready' && <>
      {evidence.reviews.length === 0 ? <p role="status" className="muted">No supporting reviews linked.</p>
        : <ul className="saved-review-list" aria-label="Linked supporting reviews">
          {evidence.reviews.map((review, index) => <ReviewItem key={review.id} review={review}>
            <button type="button" className="button button--secondary" disabled={pickerOpen || pending !== null}
              aria-label={`Unlink review ${index + 1}`}
              onClick={() => void save({ kind: 'unlink', reviewId: review.id })}>
              {pending?.kind === 'unlink' && pending.reviewId === review.id ? 'Unlinking…' : 'Unlink review'}
            </button>
          </ReviewItem>)}
        </ul>}
      <button type="button" className="button button--secondary" onClick={togglePicker} disabled={pending !== null}
        aria-controls={pickerId} aria-expanded={pickerOpen}>
        {pickerOpen ? 'Cancel review selection' : 'Select supporting reviews'}
      </button>
      <div id={pickerId} hidden={!pickerOpen}>
        {pickerOpen && <ActionReviewPicker apiBaseUrl={apiBaseUrl} targetId={targetId} token={token}
          linkedIds={new Set(evidence.reviews.map((review) => review.id))} linking={pending?.kind === 'link'}
          problem={problem} onAccessDenied={onAccessDenied} onFailure={handleAccess}
          onLink={(reviewIds) => void save({ kind: 'link', reviewIds })} />}
      </div>
    </>}
  </section>
}

export function ActionSupportingReviews({ open, onToggle, ...scope }: SupportingReviewProps) {
  const panelId = useId()
  return <div>
    <button type="button" className="button button--secondary" onClick={onToggle} aria-expanded={open} aria-controls={panelId}>
      {open ? 'Hide supporting reviews' : 'View supporting reviews'}
    </button>
    <div id={panelId} hidden={!open}>
      {open && <SupportingReviewPanel key={`${scope.targetId}:${scope.actionId}:${scope.token}`} {...scope} />}
    </div>
  </div>
}
