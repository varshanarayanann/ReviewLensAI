import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import type { PersistedReviewResponse } from '../lib/api/client'
import { emptyReviewFilters, validateReviewFilterDraft } from '../lib/reviewFilters'
import { createFakeAuth, fakeSession } from '../test/fakeAuth'

const config = { apiBaseUrl: 'http://api.test', supabaseUrl: 'https://auth.test', supabaseAnonKey: 'public' }
const target = { id: 'cafe', name: 'Cafe', platform: 'google_maps', source_url: 'https://google.com/maps/place/Cafe' }
const other = { ...target, id: 'shop', name: 'Other shop' }
const day = '2026-11-05'
function review(id: string, text: string, rating: number, date: string | null = day, targetId = target.id): PersistedReviewResponse {
  return { id, target_id: targetId, run_id: 'run', review_text: text, rating, review_date: date }
}
const low = review('low', 'Slow pickup', 1)
const undated = review('undated', 'Undated rating', 5, null)
const ranked = Array.from({ length: 23 }, (_, index) => review(`match-${index}`, `Quick pickup ${index + 1}`, 4))
const data = [low, undated, ...ranked, review('late', 'Later pickup', 5, '2026-12-01')]
const otherReview = review('other', 'Only the other shop', 2, day, other.id)
const evidence = { review_id: low.id, review_text: low.review_text, rating: low.rating, review_date: low.review_date }
const exchange = {
  id: 'question', target_id: target.id, question: 'Saved pickup question', answer: 'Saved answer', status: 'answered',
  review_count: data.length, created_at: '2026-11-19T12:00:00Z', evidence: [evidence], has_matching_reviews: true,
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
let fetchMock: ReturnType<typeof vi.fn<typeof respond>>

function respond(url: string, options?: RequestInit): Promise<Response> {
  const { pathname, searchParams } = new URL(url)
  const active = pathname.includes('/shop') ? other : target
  const rows = active === target ? data : [otherReview]
  const matches = (items: PersistedReviewResponse[]) => items.filter((row) => {
    const min = searchParams.get('min_rating'), max = searchParams.get('max_rating')
    const start = searchParams.get('start_date'), end = searchParams.get('end_date')
    return (!min || row.rating >= Number(min)) && (!max || row.rating <= Number(max)) &&
      (!start || (row.review_date && row.review_date >= start)) &&
      (!end || (row.review_date && row.review_date <= end))
  })
  const results = matches(rows)
  const offset = Number(searchParams.get('offset') ?? 0)
  const limit = Number(searchParams.get('limit') ?? 20)
  if (pathname.endsWith('/reviews/summary')) return Promise.resolve(json({ target_id: active.id, review_count: results.length, average_rating: 4 }))
  if (pathname.endsWith('/matching-reviews')) {
    const selection = matches([low, ranked[0], undated])
    return Promise.resolve(json({ total: selection.length, reviews: selection.slice(offset, offset + limit).map((row) => ({ ...row, review_id: row.id })) }))
  }
  if (pathname.endsWith('/reviews')) return Promise.resolve(json(results.slice(offset, offset + limit)))
  if (pathname.endsWith('/questions')) return Promise.resolve(json(options?.method === 'POST' ? exchange : active === target ? [exchange] : []))
  if (pathname.endsWith('/latest')) return Promise.resolve(json(null))
  if (pathname.endsWith('/api/targets')) return Promise.resolve(json([target, other]))
  return Promise.resolve(json(active))
}

beforeEach(() => {
  fetchMock = vi.fn(respond)
  vi.stubGlobal('fetch', fetchMock)
})

function show() {
  const fake = createFakeAuth(fakeSession())
  render(<MemoryRouter initialEntries={['/targets/cafe']}>
    <Link to="/targets/shop">Open other shop</Link>
    <App config={config} authClient={fake.client} />
  </MemoryRouter>)
  return fake
}

function setFilter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function apply() { fireEvent.click(screen.getByRole('button', { name: 'Apply filters' })) }
const appliedRequests = () => fetchMock.mock.calls.filter(([url]) => /[?&](min_rating|max_rating|start_date|end_date)=/.test(url))

it('shares applied filters across preview and all review pages, supports cancel, resets pages, and clears', async () => {
  show()
  const initial = within(await screen.findByRole('list', { name: 'Review preview' }))
  expect(initial.getByText(low.review_text)).toBeInTheDocument()
  setFilter('Minimum rating', '4')
  setFilter('Start publication date', day)
  setFilter('End publication date', day)
  expect(screen.getByText('Pending changes')).toBeInTheDocument()
  expect(initial.getByText(low.review_text)).toBeInTheDocument()
  expect(appliedRequests()).toHaveLength(0)
  apply()

  expect(await screen.findByRole('heading', { name: 'Filtered reviews (23)' })).toBeInTheDocument()
  const preview = within(await screen.findByRole('list', { name: 'Review preview' }))
  expect(preview.getAllByRole('listitem')).toHaveLength(3)
  expect(preview.getByText(ranked[0].review_text)).toBeInTheDocument()
  expect(preview.queryByText(undated.review_text)).not.toBeInTheDocument()
  expect(preview.queryByText(low.review_text)).not.toBeInTheDocument()
  expect(within(screen.getByRole('list', { name: 'Applied review filters' })).getByText('Minimum rating 4')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'View saved reviews' }))
  const first = within(await screen.findByRole('list', { name: 'Saved reviews' }))
  expect(first.getAllByRole('listitem')).toHaveLength(20)
  expect(first.getByText(ranked[0].review_text)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Next reviews' }))
  const second = within(await screen.findByRole('list', { name: 'Saved reviews' }))
  expect(second.getAllByRole('listitem')).toHaveLength(3)
  expect(screen.getByText('Showing reviews 21–23 of 23')).toBeInTheDocument()
  const reads = appliedRequests().length
  setFilter('Minimum rating', '5')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByLabelText('Minimum rating')).toHaveValue(4)
  expect(screen.getByText('Showing reviews 21–23 of 23')).toBeInTheDocument()
  expect(appliedRequests()).toHaveLength(reads)

  setFilter('Start publication date', '')
  setFilter('End publication date', '')
  apply()
  expect(await screen.findByText('Showing reviews 1–20 of 25')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Previous reviews' })).toBeDisabled()
  setFilter('Minimum rating', '5')
  setFilter('End publication date', day)
  apply()
  expect(await screen.findByRole('heading', { name: 'Filtered reviews (0)' })).toBeInTheDocument()
  expect(screen.getByText('No reviews match the applied filters.')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ask question' })).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(await screen.findByText('Showing reviews 1–20 of 26')).toBeInTheDocument()
  expect(screen.getByText('No review filters applied.')).toBeInTheDocument()
  expect(within(screen.getByRole('list', { name: 'Saved reviews' })).getByText(low.review_text)).toBeInTheDocument()
})

it('rejects invalid draft values without applying them', async () => {
  show()
  await screen.findByRole('list', { name: 'Review preview' })
  setFilter('Minimum rating', '1.5')
  apply()
  expect(screen.getByRole('alert')).toHaveTextContent('Enter whole-star ratings from 1 to 5.')
  setFilter('Minimum rating', '4')
  setFilter('Maximum rating', '2')
  apply()
  expect(screen.getByRole('alert')).toHaveTextContent('Minimum rating must be at most the maximum rating.')
  setFilter('Maximum rating', '')
  setFilter('Start publication date', '2026-11-06')
  setFilter('End publication date', day)
  apply()
  expect(screen.getByRole('alert')).toHaveTextContent('Start date must be on or before the end date.')
  expect(validateReviewFilterDraft({ ...emptyReviewFilters, start_date: '2026-02-30' })).toBe('Enter valid publication dates.')
  expect(validateReviewFilterDraft({ ...emptyReviewFilters, end_date: 'tomorrow' })).toBe('Enter valid publication dates.')
  expect(appliedRequests()).toHaveLength(0)
})

it('can request the unfiltered CSV even when the applied filters match zero reviews', async () => {
  const endpoint = 'http://api.test/api/targets/cafe/reviews/export.csv'
  fetchMock.mockImplementation((url, options) => url === endpoint
    ? Promise.resolve(json({}, 503)) : respond(url, options))
  show()
  await screen.findByRole('list', { name: 'Review preview' })
  setFilter('Minimum rating', '5')
  setFilter('End publication date', day)
  apply()
  expect(await screen.findByText('No reviews match the applied filters.')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Export reviews as CSV' }))
  expect(fetchMock).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    headers: { Authorization: `Bearer ${fakeSession().access_token}` },
  }))
  await screen.findByRole('alert')
})

it('filters saved matching reviews while retaining representative evidence and the Q&A request', async () => {
  show()
  const saved = within(await screen.findByRole('list', { name: 'Saved Q&A history' }))
  fireEvent.click(saved.getByRole('button', { name: 'Show reviews' }))
  fireEvent.click(saved.getByRole('button', { name: 'View matching reviews' }))
  expect(within(await saved.findByRole('list', { name: 'Matching reviews' })).getAllByRole('listitem')).toHaveLength(3)
  setFilter('Minimum rating', '4')
  setFilter('Start publication date', day)
  apply()
  expect(await saved.findByText('Showing matching reviews 1–1 of 1')).toBeInTheDocument()
  const result = within(saved.getByRole('list', { name: 'Matching reviews' }))
  expect(result.getByText(ranked[0].review_text)).toBeInTheDocument()
  expect(result.queryByText(low.review_text)).not.toBeInTheDocument()
  expect(within(saved.getByRole('list', { name: 'Supporting reviews' })).getByText(low.review_text)).toBeInTheDocument()
  expect(saved.getByText(exchange.answer)).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Question *' }), { target: { value: 'Ask about the whole dataset' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
  expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/targets/cafe/questions',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ question: 'Ask about the whole dataset' }) }))
})

it.each(['filters', 'target', 'account'])('ignores a pending filtered result after %s change', async (change) => {
  let complete!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { complete = resolve })
  fetchMock.mockImplementation((url, options) => url.includes('/reviews?') && url.includes('min_rating=4')
    ? pending : respond(url, options))
  const fake = show()
  await screen.findByRole('list', { name: 'Review preview' })
  setFilter('Minimum rating', '4')
  apply()
  await waitFor(() => expect(appliedRequests().some(([url]) => url.includes('/reviews?'))).toBe(true))
  const oldRequest = appliedRequests().find(([url]) => url.includes('/reviews?'))!
  if (change === 'filters') {
    setFilter('Minimum rating', '')
    setFilter('Maximum rating', '2')
    apply()
    expect(await screen.findByRole('heading', { name: 'Filtered reviews (1)' })).toBeInTheDocument()
    expect(within(await screen.findByRole('list', { name: 'Review preview' })).getByText(low.review_text)).toBeInTheDocument()
  } else if (change === 'target') {
    fireEvent.click(screen.getByRole('link', { name: 'Open other shop' }))
    expect(within(await screen.findByRole('list', { name: 'Review preview' })).getByText(otherReview.review_text)).toBeInTheDocument()
    expect(screen.getByLabelText('Minimum rating')).toHaveValue(null)
  } else {
    fetchMock.mockResolvedValue(json({}, 404))
    const next = fakeSession('user.b@example.com')
    next.user.id = 'user-b'
    next.access_token = 'user-b-token'
    act(() => fake.emit('SIGNED_IN', next))
    expect(await screen.findByRole('heading', { name: 'Analysis target not found' })).toBeInTheDocument()
  }
  await act(async () => complete(json([ranked[0]])))
  expect(oldRequest[1]?.signal?.aborted).toBe(true)
  expect(screen.queryByText(ranked[0].review_text)).not.toBeInTheDocument()
})

it('retries a failed filtered count and ignores its completion after a new filter is applied', async () => {
  let complete!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { complete = resolve })
  let attempts = 0
  fetchMock.mockImplementation((url, options) => url.includes('/reviews/summary?min_rating=4')
    ? (++attempts === 1 ? Promise.resolve(json({}, 503)) : pending)
    : respond(url, options))
  show()
  await screen.findByRole('list', { name: 'Review preview' })
  setFilter('Minimum rating', '4')
  apply()
  fireEvent.click(await screen.findByRole('button', { name: 'Retry filtered reviews' }))
  await waitFor(() => expect(attempts).toBe(2))
  const oldRequest = appliedRequests().at(-1)!
  setFilter('Minimum rating', '')
  setFilter('Maximum rating', '2')
  apply()
  expect(await screen.findByRole('heading', { name: 'Filtered reviews (1)' })).toBeInTheDocument()
  await act(async () => complete(json({ target_id: target.id, review_count: 99, average_rating: 4 })))
  expect(oldRequest[1]?.signal?.aborted).toBe(true)
  expect(screen.queryByRole('heading', { name: 'Filtered reviews (99)' })).not.toBeInTheDocument()
})
