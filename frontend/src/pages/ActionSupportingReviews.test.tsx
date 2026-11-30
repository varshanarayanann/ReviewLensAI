import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import App from '../App'
import type { ActionItemResponse, PersistedReviewResponse } from '../lib/api/client'
import { MESSAGES } from '../lib/messages'
import { createFakeAuth, fakeSession } from '../test/fakeAuth'

const config = { apiBaseUrl: 'http://api.test', supabaseUrl: 'https://auth.test', supabaseAnonKey: 'public' }
const cafe = { id: 'cafe', name: 'Corner Cafe', platform: 'google_maps', source_url: 'https://google.com/maps/place/Cafe' }
const bakery = { ...cafe, id: 'bakery', name: 'Main Street Bakery' }
const pickup: ActionItemResponse = {
  id: 'pickup', target_id: cafe.id, title: 'Improve pickup', description: null, priority: 'medium', status: 'open',
  created_at: '2026-11-28T08:00:00Z', updated_at: '2026-11-28T08:00:00Z', supporting_review_ids: [],
}
const hours = { ...pickup, id: 'hours', title: 'Update opening hours' }
const signs = { ...pickup, id: 'signs', title: 'Replace signs', target_id: bakery.id }
const originalText = 'Pickup was quick and the staff were friendly.\n' + 'The marked pickup shelf made the order easy to find. '.repeat(6)
const dated: PersistedReviewResponse = {
  id: 'dated', target_id: cafe.id, run_id: 'cafe-run', review_text: originalText, rating: 5, review_date: '2026-11-05',
}
const ratingOnly: PersistedReviewResponse = { ...dated, id: 'rating-only', review_text: '', rating: 2, review_date: null }
const seating: PersistedReviewResponse = { ...dated, id: 'seating', review_text: 'More seats would help.', rating: 3, review_date: null }
const otherReview: PersistedReviewResponse = { ...dated, target_id: bakery.id, id: 'bakery-review', review_text: 'The bakery sign is hard to read.' }
const manyReviews = [dated, seating, ...Array.from({ length: 18 }, (_, index) => ({
  ...seating, id: `cafe-review-${index}`, review_text: `Saved cafe review ${index + 1}`,
})), ratingOnly]

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const actionReviews = (action: ActionItemResponse) => `${config.apiBaseUrl}/api/targets/${action.target_id}/actions/${action.id}/reviews`
const pickerUrl = (targetId: string, offset = 0) => `${config.apiBaseUrl}/api/targets/${targetId}/reviews?limit=21&offset=${offset}`
type Fetcher = (url: string, options?: RequestInit) => Promise<Response>

function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function show({ reviews = [dated, seating, ratingOnly], links = {}, intercept }: {
  reviews?: PersistedReviewResponse[]
  links?: Record<string, string[]>
  intercept?: (url: string, options?: RequestInit) => Response | Promise<Response> | undefined
} = {}) {
  const fake = createFakeAuth(fakeSession())
  const saved = new Map(Object.entries(links))
  const actionsByTarget: Record<string, ActionItemResponse[]> = { [cafe.id]: [pickup, hours], [bakery.id]: [signs] }
  let createdCount = 0
  const fetchMock = vi.fn<Fetcher>(async (url, options) => {
    const intercepted = intercept?.(url, options)
    if (intercepted) return intercepted
    const { pathname, searchParams } = new URL(url)
    const [, , , targetId, resource, actionId, child, reviewId] = pathname.split('/')
    if (pathname === '/api/targets') return json([cafe, bakery])
    const target = targetId === cafe.id ? cafe : bakery
    const targetReviews = targetId === cafe.id ? reviews : [otherReview]
    const targetActions = actionsByTarget[targetId]
    if (!resource) return json(target)
    if (resource === 'ingestions' && actionId === 'latest') return json(null)
    if (resource === 'questions') return json([])
    if (resource === 'reviews') {
      const minRating = Number(searchParams.get('min_rating') ?? 1)
      const rows = targetReviews.filter((review) => review.rating >= minRating)
      if (actionId === 'summary') return json({ target_id: targetId, review_count: rows.length, average_rating: rows.length ? 4 : null })
      const offset = Number(searchParams.get('offset'))
      const limit = Number(searchParams.get('limit'))
      return json(rows.slice(offset, offset + limit))
    }
    if (resource === 'actions' && !actionId) {
      if (options?.method === 'POST') {
        const { title, description, priority } = JSON.parse(String(options.body))
        const action = { ...pickup, id: `created-${++createdCount}`, target_id: targetId, title, description, priority }
        targetActions.push(action)
        return json(action, 201)
      }
      const status = searchParams.get('status')
      const visible = status ? targetActions.filter((item) => item.status === status) : targetActions
      return json(visible.map((action) => ({ ...action, supporting_review_ids: saved.get(action.id) ?? [] })))
    }
    const action = targetActions.find((item) => item.id === actionId)
    if (resource === 'actions' && action && !child) {
      if (options?.method === 'PATCH') {
        const updated = { ...action, ...JSON.parse(String(options.body)) }
        actionsByTarget[targetId] = targetActions.map((item) => item.id === actionId ? updated : item)
        return json({ ...updated, supporting_review_ids: saved.get(action.id) ?? [] })
      }
      if (options?.method === 'DELETE') {
        actionsByTarget[targetId] = targetActions.filter((item) => item.id !== actionId)
        saved.delete(action.id)
        return new Response(null, { status: 204 })
      }
    }
    if (action && child === 'reviews') {
      const existing = saved.get(action.id) ?? []
      if (options?.method === 'POST') {
        const ids: string[] = JSON.parse(String(options.body)).review_ids
        if (ids.length === 0 || ids.some((id) => !targetReviews.some((review) => review.id === id))) return json({}, 404)
        const next = [...new Set([...existing, ...ids])]
        saved.set(action.id, next)
        return json({ ...action, supporting_review_ids: next })
      }
      if (options?.method === 'DELETE') {
        saved.set(action.id, existing.filter((id) => id !== reviewId))
        return new Response(null, { status: 204 })
      }
      return json(targetReviews.filter((review) => existing.includes(review.id)))
    }
    throw new Error(`Unexpected test request ${options?.method ?? 'GET'} ${pathname}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<MemoryRouter initialEntries={['/targets/cafe']}>
    <Link to="/targets/cafe">Open cafe analysis</Link>
    <Link to="/targets/bakery">Open bakery analysis</Link>
    <App config={config} authClient={fake.client} />
  </MemoryRouter>)
  return { fake, fetchMock }
}

async function openTracker() {
  fireEvent.click(await screen.findByRole('button', { name: 'Open Action Tracker' }))
  return within(await screen.findByRole('region', { name: 'Action Tracker' }))
}

async function viewEvidence(action = pickup) {
  const card = within(await screen.findByRole('listitem', { name: action.title }))
  fireEvent.click(card.getByRole('button', { name: 'View supporting reviews' }))
  return within(card.getByRole('region', { name: 'Supporting reviews' }))
}

function openPicker(panel: ReturnType<typeof within>) {
  fireEvent.click(panel.getByRole('button', { name: 'Select supporting reviews' }))
  return within(panel.getByRole('form', { name: 'Select saved reviews' }))
}

it('completes the Action Tracker workflow across a new authenticated session', async () => {
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: function (this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value: function (this: HTMLDialogElement) { this.open = false } },
  })
  try {
    const { fake, fetchMock } = show()
    const created = { ...pickup, id: 'created-1', title: 'Mark the pickup shelf' }
    const edited = { ...created, title: 'Label the pickup shelf' }
    let tracker = await openTracker()
    fireEvent.click(await tracker.findByRole('button', { name: 'Add action item' }))
    const form = within(tracker.getByRole('form', { name: 'New action item' }))
    fireEvent.change(form.getByRole('textbox', { name: 'Title' }), { target: { value: created.title } })
    fireEvent.click(form.getByRole('button', { name: 'Create action item' }))

    let panel = await viewEvidence(created)
    await panel.findByText('No supporting reviews linked.')
    const picker = openPicker(panel)
    fireEvent.click(await picker.findByRole('checkbox', { name: 'Select review 1' }))
    fireEvent.click(picker.getByRole('checkbox', { name: 'Select review 2' }))
    fireEvent.click(picker.getByRole('button', { name: 'Link selected reviews' }))
    await panel.findByRole('list', { name: 'Linked supporting reviews' })

    fireEvent.click(tracker.getByRole('button', { name: `Edit ${created.title}` }))
    const edit = within(tracker.getByRole('form', { name: `Edit ${created.title}` }))
    fireEvent.change(edit.getByRole('textbox', { name: 'Title' }), { target: { value: edited.title } })
    fireEvent.change(edit.getByLabelText('Status'), { target: { value: 'done' } })
    fireEvent.click(edit.getByRole('button', { name: 'Save changes' }))
    await tracker.findByRole('listitem', { name: edited.title })

    fireEvent.click(screen.getByRole('link', { name: 'Open bakery analysis' }))
    await screen.findByRole('listitem', { name: signs.title })
    expect(screen.queryByRole('listitem', { name: edited.title })).not.toBeInTheDocument()
    const nextSession = { ...fakeSession(), access_token: 'reopened-owner-token' }
    act(() => fake.emit('SIGNED_IN', nextSession))
    fireEvent.click(screen.getByRole('link', { name: 'Open cafe analysis' }))
    tracker = await openTracker()
    fireEvent.change(tracker.getByLabelText('Filter by status'), { target: { value: 'done' } })
    panel = await viewEvidence(edited)
    expect(within(tracker.getByRole('listitem', { name: edited.title })).getByText('Resolved')).toBeInTheDocument()
    const evidence = within(await panel.findByRole('list', { name: 'Linked supporting reviews' }))
    expect(evidence.getByText('Nov 5, 2026')).toBeInTheDocument()
    expect(evidence.getByText(seating.review_text)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(actionReviews(edited), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${nextSession.access_token}` }),
    }))

    fireEvent.click(evidence.getByRole('button', { name: 'Unlink review 1' }))
    await panel.findByText('Review unlinked.')
    const remaining = within(await panel.findByRole('list', { name: 'Linked supporting reviews' }))
    expect(remaining.getAllByRole('listitem')).toHaveLength(1)
    expect(remaining.getByText(seating.review_text)).toBeInTheDocument()
    fireEvent.click(tracker.getByRole('button', { name: `Delete ${edited.title}` }))
    const dialog = within(tracker.getByRole('dialog', { name: `Delete “${edited.title}”?` }))
    fireEvent.click(dialog.getByRole('button', { name: 'Delete action item' }))
    expect(await tracker.findByText('No action items match this status.')).toBeInTheDocument()
    expect(tracker.queryByRole('listitem', { name: edited.title })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View saved reviews' }))
    const reviews = within(await screen.findByRole('list', { name: 'Saved reviews' }))
    expect(reviews.getByText('Nov 5, 2026')).toBeInTheDocument()
    expect(reviews.getByText(seating.review_text)).toBeInTheDocument()
  } finally {
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    if (close) Object.defineProperty(HTMLDialogElement.prototype, 'close', close)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  }
})

it('selects and links reviews across pages and excludes already linked IDs', async () => {
  const { fetchMock } = show({ reviews: manyReviews, links: { [pickup.id]: [dated.id] } })
  await openTracker()
  await screen.findByRole('listitem', { name: pickup.title })
  expect(fetchMock.mock.calls.some(([url]) => url === actionReviews(pickup) || url === pickerUrl(cafe.id))).toBe(false)
  const panel = await viewEvidence()
  await panel.findByRole('list', { name: 'Linked supporting reviews' })
  expect(fetchMock.mock.calls.some(([url]) => url === pickerUrl(cafe.id))).toBe(false)
  const picker = openPicker(panel)
  const firstPage = within(await picker.findByRole('list', { name: 'Saved reviews for selection' }))
  expect(firstPage.getAllByRole('listitem')).toHaveLength(20)
  expect(firstPage.getByText('Already linked')).toBeInTheDocument()
  expect(firstPage.queryByRole('checkbox', { name: 'Select review 1' })).not.toBeInTheDocument()
  expect(picker.getByRole('button', { name: 'Link selected reviews' })).toBeDisabled()
  fireEvent.click(firstPage.getByRole('checkbox', { name: 'Select review 2' }))
  fireEvent.click(picker.getByRole('button', { name: 'Next reviews to select' }))
  const last = await picker.findByRole('checkbox', { name: 'Select review 21' })
  expect(picker.getByText('1 selected')).toBeInTheDocument()
  expect(picker.getByRole('button', { name: 'Next reviews to select' })).toBeDisabled()
  fireEvent.click(last)
  fireEvent.click(picker.getByRole('button', { name: 'Previous reviews to select' }))
  expect(await picker.findByRole('checkbox', { name: 'Select review 2' })).toBeChecked()
  expect(picker.getByText('2 selected')).toBeInTheDocument()
  fireEvent.click(picker.getByRole('button', { name: 'Link selected reviews' }))
  expect(await panel.findByText('Supporting reviews linked.')).toBeInTheDocument()
  expect(await panel.findByText(seating.review_text)).toBeInTheDocument()
  expect(panel.getByText(MESSAGES.ratingOnlyReview)).toBeInTheDocument()
  expect(panel.queryByRole('form')).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(pickerUrl(cafe.id, 20), expect.objectContaining({ method: 'GET' }))
  expect(fetchMock).toHaveBeenCalledWith(actionReviews(pickup), expect.objectContaining({
    method: 'POST', body: JSON.stringify({ review_ids: [seating.id, ratingOnly.id] }),
    headers: expect.objectContaining({ Authorization: `Bearer ${fakeSession().access_token}` }),
  }))
})

it('restores saved links when reopening the tracker and the analysis and displays original review content', async () => {
  const { fetchMock } = show({ links: { [pickup.id]: [dated.id, ratingOnly.id] } })
  await openTracker()
  let panel = await viewEvidence()
  let rows = within(await panel.findByRole('list', { name: 'Linked supporting reviews' })).getAllByRole('listitem')
  expect(within(rows[0]).getByText('Nov 5, 2026')).toHaveAttribute('datetime', dated.review_date)
  expect(within(rows[0]).getByText(/5 out of 5/)).toBeInTheDocument()
  fireEvent.click(within(rows[0]).getByRole('button', { name: 'Show more' }))
  expect(rows[0].querySelector('.saved-review-text')?.textContent).toBe(originalText)
  expect(within(rows[1]).getByText(MESSAGES.ratingOnlyReview)).toBeInTheDocument()
  expect(within(rows[1]).getByText(/2 out of 5/)).toBeInTheDocument()
  expect(rows[1].querySelector('time')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Hide Action Tracker' }))
  await openTracker()
  panel = await viewEvidence()
  expect(await panel.findByText(MESSAGES.ratingOnlyReview)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Open bakery analysis' }))
  await screen.findByRole('listitem', { name: signs.title })
  expect(screen.queryByRole('region', { name: 'Supporting reviews' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Open cafe analysis' }))
  panel = await viewEvidence()
  rows = within(await panel.findByRole('list', { name: 'Linked supporting reviews' })).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(fetchMock.mock.calls.filter(([url, options]) => url === actionReviews(pickup) && options?.method === 'GET')).toHaveLength(3)
})

it('unlinks one review after a retry and keeps that saved review eligible for selection', async () => {
  let attempts = 0
  const { fetchMock } = show({ links: { [pickup.id]: [dated.id, seating.id] }, intercept: (url, options) => {
    if (url === `${actionReviews(pickup)}/${seating.id}` && options?.method === 'DELETE' && ++attempts === 1) return json({}, 503)
  } })
  await openTracker()
  const panel = await viewEvidence()
  const rows = (await panel.findByRole('list', { name: 'Linked supporting reviews' }))
  fireEvent.click(within(rows).getByRole('button', { name: 'Unlink review 2' }))
  expect(await panel.findByRole('alert')).toHaveTextContent(MESSAGES.actionReviewUnlinkFailed)
  expect(panel.getByText(seating.review_text)).toBeInTheDocument()
  fireEvent.click(panel.getByRole('button', { name: 'Unlink review 2' }))
  expect(await panel.findByText('Review unlinked.')).toBeInTheDocument()
  expect(await panel.findByText('Nov 5, 2026')).toBeInTheDocument()
  expect(panel.queryByText(seating.review_text)).not.toBeInTheDocument()
  expect(fetchMock.mock.calls.filter(([url, options]) => url === `${actionReviews(pickup)}/${seating.id}` && options?.method === 'DELETE')).toHaveLength(2)
  const picker = openPicker(panel)
  expect(await picker.findByText(seating.review_text)).toBeInTheDocument()
  expect(picker.getByRole('checkbox', { name: 'Select review 2' })).toBeEnabled()
})

it('shows empty evidence and saved-review states and does not submit an empty selection', async () => {
  const { fetchMock } = show({ reviews: [] })
  await openTracker()
  const panel = await viewEvidence()
  expect(await panel.findByText('No supporting reviews linked.')).toBeInTheDocument()
  const picker = openPicker(panel)
  expect(await picker.findByText('No saved reviews are available to link.')).toBeInTheDocument()
  expect(picker.getByRole('button', { name: 'Link selected reviews' })).toBeDisabled()
  fireEvent.submit(panel.getByRole('form', { name: 'Select saved reviews' }))
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
})

it('keeps evidence selection independent of the workspace review filters', async () => {
  const { fetchMock } = show()
  await screen.findByRole('heading', { name: cafe.name })
  fireEvent.change(screen.getByLabelText('Minimum rating'), { target: { value: '5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
  await screen.findByRole('heading', { name: 'Filtered reviews (1)' })
  await openTracker()
  const panel = await viewEvidence()
  await panel.findByText('No supporting reviews linked.')
  const picker = openPicker(panel)
  expect(await picker.findByText(MESSAGES.ratingOnlyReview)).toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(pickerUrl(cafe.id), expect.objectContaining({ method: 'GET' }))
})

it('retries evidence and candidate failures and rejects reviews with the wrong analysis ID', async () => {
  let evidenceReads = 0
  let pickerReads = 0
  show({ intercept: (url, options) => {
    if (url === actionReviews(pickup) && options?.method === 'GET' && ++evidenceReads === 1) return json({}, 503)
    if (url === pickerUrl(cafe.id) && ++pickerReads === 1) return json([otherReview])
  } })
  await openTracker()
  const panel = await viewEvidence()
  expect(await panel.findByRole('alert')).toHaveTextContent(MESSAGES.actionReviewsLoadFailed)
  expect(panel.queryByRole('button', { name: 'Select supporting reviews' })).not.toBeInTheDocument()
  fireEvent.click(panel.getByRole('button', { name: 'Retry supporting reviews' }))
  await panel.findByText('No supporting reviews linked.')
  const picker = openPicker(panel)
  expect(await picker.findByRole('alert')).toHaveTextContent(MESSAGES.actionReviewPickerLoadFailed)
  expect(picker.queryByText(otherReview.review_text)).not.toBeInTheDocument()
  fireEvent.click(picker.getByRole('button', { name: 'Retry saved reviews for selection' }))
  expect(await picker.findByText(seating.review_text)).toBeInTheDocument()
})

it.each([404, 422, 503, 0])('handles a failed link and preserves the selection for retry (%s)', async (status) => {
  let failed = false
  show({ intercept: (url, options) => {
    if (url === actionReviews(pickup) && options?.method === 'POST' && !failed) {
      failed = true
      return status ? json({ detail: 'private server detail' }, status) : Promise.reject(new Error('private network detail'))
    }
  } })
  await openTracker()
  const panel = await viewEvidence()
  await panel.findByText('No supporting reviews linked.')
  const picker = openPicker(panel)
  const choice = await picker.findByRole('checkbox', { name: 'Select review 2' })
  fireEvent.click(choice)
  fireEvent.click(picker.getByRole('button', { name: 'Link selected reviews' }))
  const expected = status === 404 || status === 422 ? MESSAGES.actionReviewsInvalid
    : status === 503 ? MESSAGES.actionReviewsLinkFailed : MESSAGES.offline
  expect(await picker.findByRole('alert')).toHaveTextContent(expected)
  expect(picker.queryByText(/private.*detail/)).not.toBeInTheDocument()
  expect(choice).toBeChecked()
  fireEvent.click(picker.getByRole('button', { name: 'Link selected reviews' }))
  const linked = within(await panel.findByRole('list', { name: 'Linked supporting reviews' }))
  expect(linked.getByText(seating.review_text)).toBeInTheDocument()
})

it('deselects reviews and clears the draft when the selector or evidence panel closes', async () => {
  const { fetchMock } = show()
  await openTracker()
  const panel = await viewEvidence()
  await panel.findByText('No supporting reviews linked.')
  const picker = openPicker(panel)
  const choice = await picker.findByRole('checkbox', { name: 'Select review 2' })
  fireEvent.click(choice)
  expect(picker.getByText('1 selected')).toBeInTheDocument()
  fireEvent.click(choice)
  expect(picker.getByRole('button', { name: 'Link selected reviews' })).toBeDisabled()
  fireEvent.click(choice)
  fireEvent.click(panel.getByRole('button', { name: 'Cancel review selection' }))
  expect(await openPicker(panel).findByRole('checkbox', { name: 'Select review 2' })).not.toBeChecked()

  const card = within(screen.getByRole('listitem', { name: pickup.title }))
  fireEvent.click(card.getByRole('button', { name: 'Hide supporting reviews' }))
  expect(card.queryByRole('form')).not.toBeInTheDocument()
  const reopened = await viewEvidence()
  expect(await reopened.findByText('No supporting reviews linked.')).toBeInTheDocument()
  expect(fetchMock.mock.calls.filter(([url, options]) => url === actionReviews(pickup) && options?.method === 'GET')).toHaveLength(2)
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
})

it('clears selections and cancels a pending candidate page when switching action items', async () => {
  const old = deferred()
  const { fetchMock, fake } = show({ reviews: manyReviews, links: { [hours.id]: [ratingOnly.id] }, intercept: (url) => {
    if (url === pickerUrl(cafe.id, 20)) return old.promise
  } })
  await openTracker()
  const first = await viewEvidence()
  await first.findByText('No supporting reviews linked.')
  const picker = openPicker(first)
  fireEvent.click(await picker.findByRole('checkbox', { name: 'Select review 2' }))
  fireEvent.click(picker.getByRole('button', { name: 'Next reviews to select' }))
  expect(picker.getByText('Loading saved reviews for selection…')).toBeInTheDocument()
  const second = await viewEvidence(hours)
  await second.findByText(MESSAGES.ratingOnlyReview)
  const next = openPicker(second)
  expect(await next.findByRole('checkbox', { name: 'Select review 2' })).not.toBeChecked()
  expect(next.getByText('0 selected')).toBeInTheDocument()
  expect(fetchMock.mock.calls.find(([url]) => url === pickerUrl(cafe.id, 20))?.[1]?.signal?.aborted).toBe(true)
  await act(async () => old.resolve(json({}, 401)))
  expect(fake.auth.signOut).not.toHaveBeenCalled()
  expect(first.queryByRole('form')).not.toBeInTheDocument()
  expect(next.getByRole('button', { name: 'Link selected reviews' })).toBeDisabled()
})

it('ignores a late evidence response after an analysis switch', async () => {
  const old = deferred()
  const { fetchMock } = show({ links: { [signs.id]: [otherReview.id] }, intercept: (url) => {
    if (url === actionReviews(pickup)) return old.promise
  } })
  await openTracker()
  const first = await viewEvidence()
  expect(first.getByText('Loading supporting reviews…')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Open bakery analysis' }))
  const second = await viewEvidence(signs)
  expect(await second.findByText(otherReview.review_text)).toBeInTheDocument()
  expect(fetchMock.mock.calls.find(([url]) => url === actionReviews(pickup))?.[1]?.signal?.aborted).toBe(true)
  await act(async () => old.resolve(json([dated])))
  expect(second.queryByText(/Pickup was quick/)).not.toBeInTheDocument()
  expect(screen.queryByRole('listitem', { name: pickup.title })).not.toBeInTheDocument()
})

it('clears evidence and ignores a late link response after switching users', async () => {
  const old = deferred()
  const newToken = 'new-user-token'
  const { fetchMock, fake } = show({ links: { [pickup.id]: [dated.id], [signs.id]: [otherReview.id] }, intercept: (url, options) => {
    if (url === actionReviews(pickup) && options?.method === 'POST') return old.promise
    if (url === `${config.apiBaseUrl}/api/targets/cafe` && new Headers(options?.headers).get('Authorization') === `Bearer ${newToken}`) return json({}, 404)
  } })
  await openTracker()
  const first = await viewEvidence()
  await first.findByText('Nov 5, 2026')
  const picker = openPicker(first)
  fireEvent.click(await picker.findByRole('checkbox', { name: 'Select review 2' }))
  fireEvent.click(picker.getByRole('button', { name: 'Link selected reviews' }))
  expect(picker.getByRole('button', { name: 'Linking reviews…' })).toBeDisabled()
  const otherSession = { ...fakeSession(), access_token: newToken }
  otherSession.user = { ...otherSession.user, id: 'other-user' }
  act(() => fake.emit('SIGNED_IN', otherSession))
  expect(await screen.findByRole('heading', { name: 'Analysis target not found' })).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Supporting reviews' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Open bakery analysis' }))
  await openTracker()
  const second = await viewEvidence(signs)
  expect(await second.findByText(otherReview.review_text)).toBeInTheDocument()
  const write = fetchMock.mock.calls.find(([url, options]) => url === actionReviews(pickup) && options?.method === 'POST')
  expect(write?.[1]?.signal?.aborted).toBe(true)
  expect(fetchMock).toHaveBeenCalledWith(actionReviews(signs), expect.objectContaining({
    headers: expect.objectContaining({ Authorization: `Bearer ${newToken}` }),
  }))
  await act(async () => old.resolve(json({}, 401)))
  expect(fake.auth.signOut).not.toHaveBeenCalled()
  expect(second.queryByText('Supporting reviews linked.')).not.toBeInTheDocument()
})

it.each([[401, 'Log in'], [403, 'Analysis target not found']])('handles denied evidence requests (%s)', async (status, heading) => {
  show({ intercept: (url) => url === actionReviews(pickup) ? json({}, status) : undefined })
  await openTracker()
  await viewEvidence()
  expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
})

it('clears the workspace if the paginated review API no longer grants access', async () => {
  show({ intercept: (url) => url === pickerUrl(cafe.id) ? json({}, 404) : undefined })
  await openTracker()
  const panel = await viewEvidence()
  await panel.findByText('No supporting reviews linked.')
  openPicker(panel)
  expect(await screen.findByRole('heading', { name: 'Analysis target not found' })).toBeInTheDocument()
  expect(screen.queryByRole('form', { name: 'Select saved reviews' })).not.toBeInTheDocument()
})
