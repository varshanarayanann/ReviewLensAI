import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import { ActionTracker } from '../components/workspace/ActionTracker'
import type { ActionItemResponse } from '../lib/api/client'
import { AuthProvider } from '../lib/auth/AuthProvider'
import { MESSAGES } from '../lib/messages'
import { createFakeAuth, fakeSession } from '../test/fakeAuth'

const config = { apiBaseUrl: 'http://api.test', supabaseUrl: 'https://auth.test', supabaseAnonKey: 'public' }
const target = { id: 'cafe', name: 'Corner Cafe', platform: 'google_maps', source_url: 'https://google.com/maps/place/Cafe' }
const otherTarget = { ...target, id: 'bakery', name: 'Main Street Bakery' }
const paths = (targetId = target.id) => `${config.apiBaseUrl}/api/targets/${targetId}/actions`
const authHeader = `Bearer ${fakeSession().access_token}`
const item: ActionItemResponse = {
  id: 'task-one', target_id: target.id, title: 'Improve pickup', description: 'Add signs near the counter.', priority: 'medium', status: 'open',
  created_at: '2026-11-28T08:00:00Z', updated_at: '2026-11-28T08:00:00Z', supporting_review_ids: [],
}
const resolved = { ...item, id: 'task-two', title: 'Replace cups', description: null, priority: 'low', status: 'done' } as const
const otherItem = { ...item, target_id: otherTarget.id, id: 'task-three', title: 'Revise bakery hours' }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
type Fetcher = (url: string, options?: RequestInit) => Promise<Response>

beforeEach(() => {
  // Use the same native modal stand-in as the workspace deletion tests.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: function (this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value: function (this: HTMLDialogElement) { this.open = false } },
  })
})

afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function workspaceResponse(url: string, options?: RequestInit) {
  const { pathname } = new URL(url)
  const active = pathname.includes('/bakery') ? otherTarget : target
  if (pathname.endsWith('/api/targets')) return json([target, otherTarget])
  if (pathname.endsWith('/summary')) return json({ target_id: active.id, review_count: 0, average_rating: null })
  if (pathname.endsWith('/latest')) return json(null)
  if (pathname.endsWith('/questions') && options?.method === 'GET') return json([])
  if (pathname === `/api/targets/${active.id}`) return json(active)
  throw new Error(`Unexpected test request ${options?.method ?? 'GET'} ${pathname}`)
}

function show(actions: Fetcher) {
  const fake = createFakeAuth(fakeSession())
  const fetchMock = vi.fn<Fetcher>((url, options) => url.includes('/actions')
    ? actions(url, options) : Promise.resolve(workspaceResponse(url, options)))
  vi.stubGlobal('fetch', fetchMock)
  render(<MemoryRouter initialEntries={['/targets/cafe']}>
    <Link to="/targets/bakery">Open bakery analysis</Link>
    <App config={config} authClient={fake.client} />
  </MemoryRouter>)
  return { fake, fetchMock }
}

async function openTracker() {
  const tracker = await screen.findByRole('region', { name: 'Action Tracker' })
  fireEvent.click(within(tracker).getByRole('button', { name: 'Open Action Tracker' }))
  return within(tracker)
}

function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

it('opens tasks for the active workspace and requests canonical status filters', async () => {
  const { fetchMock } = show(async (url) => {
    const status = new URL(url).searchParams.get('status')
    return json(status ? [item, resolved].filter((row) => row.status === status) : [item, resolved])
  })
  await screen.findByRole('heading', { name: 'Action Tracker' })
  expect(fetchMock.mock.calls.some(([url]) => url === paths())).toBe(false)
  const tracker = await openTracker()
  const list = within(await tracker.findByRole('list', { name: 'Action items' }))
  expect(list.getByRole('heading', { name: item.title })).toBeInTheDocument()
  expect(list.getByText(item.description!)).toBeInTheDocument()
  expect(list.getByText('Medium priority')).toBeInTheDocument()
  expect(list.getByText('Open')).toBeInTheDocument()
  expect(list.getByText('Resolved')).toBeInTheDocument()

  const filter = tracker.getByLabelText('Filter by status')
  fireEvent.change(filter, { target: { value: 'done' } })
  expect(await tracker.findByRole('heading', { name: resolved.title })).toBeInTheDocument()
  expect(tracker.queryByRole('heading', { name: item.title })).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(`${paths()}?status=done`, expect.objectContaining({
    method: 'GET', headers: expect.objectContaining({ Authorization: authHeader }),
  }))
  fireEvent.change(filter, { target: { value: 'in_progress' } })
  expect(await tracker.findByText('No action items match this status.')).toBeInTheDocument()
  fireEvent.change(filter, { target: { value: '' } })
  expect(await tracker.findByRole('heading', { name: item.title })).toBeInTheDocument()
})

it('validates and creates a task with trimmed details, then reloads the saved list', async () => {
  const first = deferred()
  const post = deferred()
  let reads = 0
  const { fetchMock } = show(async (_url, options) => {
    if (options?.method === 'POST') return post.promise
    reads += 1
    return reads === 1 ? first.promise : json([{ ...item, priority: 'high' }])
  })
  const tracker = await openTracker()
  expect(tracker.getByText('Loading action items…')).toBeInTheDocument()
  await act(async () => first.resolve(json([])))
  expect(await tracker.findByText('No action items yet.')).toBeInTheDocument()
  fireEvent.click(tracker.getByRole('button', { name: 'Add action item' }))
  const form = within(tracker.getByRole('form', { name: 'New action item' }))
  const input = form.getByRole('textbox', { name: 'Title' })
  const description = form.getByRole('textbox', { name: 'Description (optional)' })
  expect(input).toHaveFocus()
  expect(form.getByLabelText('Priority')).toHaveValue('medium')
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.click(form.getByRole('button', { name: 'Create action item' }))
  expect(form.getByRole('alert')).toHaveTextContent(MESSAGES.formSummary)
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: 'x'.repeat(201) } })
  fireEvent.blur(input)
  expect(form.getByText(MESSAGES.actionTitleInvalid)).toBeInTheDocument()
  fireEvent.change(input, { target: { value: ` ${item.title} ` } })
  fireEvent.change(description, { target: { value: 'x'.repeat(10_001) } })
  fireEvent.blur(description)
  expect(form.getByText(MESSAGES.actionDescriptionInvalid)).toBeInTheDocument()
  expect(description).toHaveAttribute('aria-invalid', 'true')
  fireEvent.click(form.getByRole('button', { name: 'Create action item' }))
  expect(description).toHaveFocus()
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)

  fireEvent.change(description, { target: { value: ` ${item.description} ` } })
  fireEvent.change(form.getByLabelText('Priority'), { target: { value: 'high' } })
  fireEvent.click(form.getByRole('button', { name: 'Create action item' }))
  expect(form.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  expect(fetchMock).toHaveBeenCalledWith(paths(), expect.objectContaining({
    method: 'POST', body: JSON.stringify({ title: item.title, description: item.description, priority: 'high' }),
    headers: expect.objectContaining({ Authorization: authHeader }),
  }))
  await act(async () => post.resolve(json({ ...item, priority: 'high' }, 201)))
  expect(await tracker.findByRole('heading', { name: item.title })).toBeInTheDocument()
  expect(tracker.getByText('High priority')).toBeInTheDocument()
  expect(tracker.getByText('Action item created.')).toBeInTheDocument()
  expect(tracker.queryByRole('form')).not.toBeInTheDocument()
})

it('edits task details and transitions through all statuses using the existing PATCH schema', async () => {
  let current = item
  const { fetchMock } = show(async (_url, options) => {
    if (options?.method === 'PATCH') {
      current = { ...current, ...JSON.parse(String(options.body)) }
      return json(current)
    }
    return json([current])
  })
  const tracker = await openTracker()
  let title = item.title
  fireEvent.click(await tracker.findByRole('button', { name: `Edit ${title}` }))
  fireEvent.click(tracker.getByRole('button', { name: 'Save changes' }))
  expect(tracker.queryByRole('form')).not.toBeInTheDocument()
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(false)

  for (const [status, label] of [['in_progress', 'In Progress'], ['done', 'Resolved'], ['open', 'Open']]) {
    fireEvent.click(await tracker.findByRole('button', { name: `Edit ${title}` }))
    const form = within(tracker.getByRole('form', { name: `Edit ${title}` }))
    const titleField = form.getByRole('textbox', { name: 'Title' })
    expect(titleField).toHaveValue(title)
    title = 'Update pickup instructions'
    fireEvent.change(titleField, { target: { value: title } })
    fireEvent.change(form.getByLabelText('Description (optional)'), { target: { value: '' } })
    fireEvent.change(form.getByLabelText('Priority'), { target: { value: 'low' } })
    fireEvent.change(form.getByLabelText('Status'), { target: { value: status } })
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }))
    await tracker.findByText('Action item updated.')
    const list = within(await tracker.findByRole('list', { name: 'Action items' }))
    expect(await list.findByRole('heading', { name: title })).toBeInTheDocument()
    expect(list.getByText(label)).toBeInTheDocument()
    expect(list.getByText('Low priority')).toBeInTheDocument()
    expect(list.queryByText(item.description!)).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(`${paths()}/${item.id}`, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify(status === 'in_progress' ? { title, description: null, priority: 'low', status } : { status }),
    }))
  }
})

it('refreshes the list when an item was removed elsewhere during editing', async () => {
  let removed = false
  show(async (_url, options) => {
    if (options?.method === 'PATCH') {
      removed = true
      return json({}, 404)
    }
    return json(removed ? [resolved] : [item, resolved])
  })
  const tracker = await openTracker()
  fireEvent.click(await tracker.findByRole('button', { name: `Edit ${item.title}` }))
  fireEvent.change(tracker.getByLabelText('Status'), { target: { value: 'done' } })
  fireEvent.click(tracker.getByRole('button', { name: 'Save changes' }))
  expect(await tracker.findByText(MESSAGES.actionItemUnavailable)).toBeInTheDocument()
  expect(await tracker.findByRole('heading', { name: resolved.title })).toBeInTheDocument()
  expect(tracker.queryByRole('heading', { name: item.title })).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument()
})

it('requires confirmation, keeps the item after a failed delete, and removes it on retry', async () => {
  const pending = deferred()
  let deleted = false
  let attempts = 0
  const { fetchMock } = show(async (_url, options) => {
    if (options?.method !== 'DELETE') return json(deleted ? [] : [item])
    attempts += 1
    if (attempts === 1) return json({ detail: 'internal error' }, 503)
    const response = await pending.promise
    deleted = response.ok
    return response
  })
  const tracker = await openTracker()
  const remove = await tracker.findByRole('button', { name: `Delete ${item.title}` })
  fireEvent.click(remove)
  let dialog = within(tracker.getByRole('dialog', { name: `Delete “${item.title}”?` }))
  expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(tracker.queryByRole('dialog')).not.toBeInTheDocument()
  await waitFor(() => expect(remove).toHaveFocus())
  expect(attempts).toBe(0)
  fireEvent.click(remove)
  dialog = within(tracker.getByRole('dialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Delete action item' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent(MESSAGES.actionItemDeleteFailed)
  expect(tracker.getByRole('heading', { name: item.title })).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Delete action item' }))
  expect(dialog.getByRole('button', { name: 'Deleting...' })).toBeDisabled()
  expect(fetchMock).toHaveBeenCalledWith(`${paths()}/${item.id}`, expect.objectContaining({ method: 'DELETE' }))
  await act(async () => pending.resolve(new Response(null, { status: 204 })))
  expect(await tracker.findByText('No action items yet.')).toBeInTheDocument()
  expect(tracker.queryByRole('dialog')).not.toBeInTheDocument()
})

it.each(['http', 'offline', 'wrong analysis', 'bad response'])(
  'shows scoped list errors and supports retry (%s)', async (kind) => {
    const actions = vi.fn<Fetcher>().mockImplementationOnce(async () => {
      if (kind === 'offline') throw new Error('private network error')
      if (kind === 'wrong analysis') return json([otherItem])
      if (kind === 'bad response') return json({ action: item })
      return json({ detail: 'private database error' }, 503)
    }).mockImplementation(async () => json([item]))
    show(actions)
    const tracker = await openTracker()
    expect(await tracker.findByRole('alert')).toHaveTextContent(kind === 'offline' ? MESSAGES.offline : MESSAGES.actionItemsLoadFailed)
    expect(tracker.queryByText(otherItem.title)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument()
    fireEvent.click(tracker.getByRole('button', { name: 'Retry action items' }))
    expect(await tracker.findByRole('heading', { name: item.title })).toBeInTheDocument()
  },
)

it('maps backend validation to fields and preserves the draft during an unsuccessful save', async () => {
  let attempt = 0
  show(async (_url, options) => {
    if (options?.method !== 'POST') return json([])
    attempt += 1
    if (attempt === 1) return json({ detail: [{ loc: ['body', 'description'], msg: 'raw backend validation' }, null] }, 422)
    return json({ detail: 'private server error' }, 503)
  })
  const tracker = await openTracker()
  await tracker.findByText('No action items yet.')
  fireEvent.click(tracker.getByRole('button', { name: 'Add action item' }))
  const form = within(tracker.getByRole('form'))
  const title = form.getByLabelText(/Title/)
  const description = form.getByLabelText('Description (optional)')
  fireEvent.change(title, { target: { value: 'Keep the draft' } })
  fireEvent.change(description, { target: { value: 'Check signage' } })
  fireEvent.click(form.getByRole('button', { name: 'Create action item' }))
  expect(await form.findByRole('alert')).toHaveTextContent(MESSAGES.formSummary)
  expect(description).toHaveAttribute('aria-invalid', 'true')
  expect(description).toHaveFocus()
  expect(form.queryByText('raw backend validation')).not.toBeInTheDocument()
  fireEvent.change(description, { target: { value: 'Check both signs' } })
  fireEvent.click(form.getByRole('button', { name: 'Create action item' }))
  expect(await form.findByRole('alert')).toHaveTextContent(MESSAGES.actionItemCreateFailed)
  expect(title).toHaveValue('Keep the draft')
  expect(description).toHaveValue('Check both signs')
})

it('ignores an out-of-order response when the status filter changes', async () => {
  const old = deferred()
  const { fetchMock } = show(async (url) => {
    if (url.endsWith('?status=done')) return old.promise
    const matching = url.endsWith('?status=in_progress') ? { ...item, status: 'in_progress' } : item
    return json([matching])
  })
  const tracker = await openTracker()
  await tracker.findByRole('heading', { name: item.title })
  const filter = tracker.getByLabelText('Filter by status')
  fireEvent.change(filter, { target: { value: 'done' } })
  fireEvent.change(filter, { target: { value: 'in_progress' } })
  expect(await tracker.findByText('In Progress', { selector: 'span' })).toBeInTheDocument()
  const request = fetchMock.mock.calls.find(([url]) => url.endsWith('?status=done'))
  expect(request?.[1]?.signal?.aborted).toBe(true)
  await act(async () => old.resolve(json([resolved])))
  expect(tracker.queryByRole('heading', { name: resolved.title })).not.toBeInTheDocument()
})

it('keeps the tracker open across analyses and cancels the old analysis request', async () => {
  const old = deferred()
  const { fetchMock, fake } = show(async (url) => {
    if (url.endsWith('?status=done')) return old.promise
    return json(url === paths(otherTarget.id) ? [otherItem] : [item])
  })
  const first = await openTracker()
  await first.findByRole('heading', { name: item.title })
  fireEvent.change(first.getByLabelText('Filter by status'), { target: { value: 'done' } })
  fireEvent.click(screen.getByRole('link', { name: 'Open bakery analysis' }))
  expect(screen.queryByRole('heading', { name: item.title })).not.toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: otherItem.title })).toBeInTheDocument()
  expect(screen.getByLabelText('Filter by status')).toHaveValue('')
  const previous = fetchMock.mock.calls.find(([url]) => url === `${paths()}?status=done`)
  expect(previous?.[1]?.signal?.aborted).toBe(true)
  await act(async () => old.resolve(json({ detail: 'expired' }, 401)))
  expect(fake.auth.signOut).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { name: otherItem.title })).toBeInTheDocument()
})

it.each(['token refresh', 'account switch'])('clears tracker data and ignores an old write after %s', async (change) => {
  const oldWrite = deferred()
  const newItem = { ...item, id: 'task-new-session', title: 'Current session task' }
  const nextSession = { ...fakeSession(), access_token: 'new-test-token' }
  if (change === 'account switch') nextSession.user = { ...nextSession.user, id: 'user-b-id' }
  const { fetchMock, fake } = show(async (_url, options) => {
    if (options?.method === 'PATCH') return oldWrite.promise
    const token = new Headers(options?.headers).get('Authorization')
    return json(token === authHeader ? [item] : [newItem])
  })
  const tracker = await openTracker()
  fireEvent.click(await tracker.findByRole('button', { name: `Edit ${item.title}` }))
  fireEvent.change(tracker.getByLabelText('Status'), { target: { value: 'done' } })
  fireEvent.click(tracker.getByRole('button', { name: 'Save changes' }))
  act(() => fake.emit(change === 'token refresh' ? 'TOKEN_REFRESHED' : 'SIGNED_IN', nextSession))
  expect(screen.queryByRole('heading', { name: item.title })).not.toBeInTheDocument()
  expect(screen.queryByRole('form', { name: `Edit ${item.title}` })).not.toBeInTheDocument()
  const next = await openTracker()
  expect(await next.findByRole('heading', { name: newItem.title })).toBeInTheDocument()
  const write = fetchMock.mock.calls.find(([, options]) => options?.method === 'PATCH')
  expect(write?.[1]?.signal?.aborted).toBe(true)
  await act(async () => oldWrite.resolve(json({}, 401)))
  expect(fake.auth.signOut).not.toHaveBeenCalled()
  expect(next.getByRole('heading', { name: newItem.title })).toBeInTheDocument()
})

it('cancels a pending list when the tracker is hidden and reloads on reopening', async () => {
  const old = deferred()
  const actions = vi.fn<Fetcher>().mockReturnValueOnce(old.promise).mockResolvedValueOnce(json([resolved]))
  const { fetchMock } = show(actions)
  const tracker = await openTracker()
  const close = tracker.getByRole('button', { name: 'Hide Action Tracker' })
  expect(close).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(close)
  expect(tracker.getByRole('button', { name: 'Open Action Tracker' })).toHaveAttribute('aria-expanded', 'false')
  expect(fetchMock.mock.calls.find(([url]) => url === paths())?.[1]?.signal?.aborted).toBe(true)
  await openTracker()
  expect(await tracker.findByRole('heading', { name: resolved.title })).toBeInTheDocument()
  await act(async () => old.resolve(json([item])))
  expect(tracker.queryByRole('heading', { name: item.title })).not.toBeInTheDocument()
})

it.each([[401, 'Log in'], [403, 'Analysis target not found'], [404, 'Analysis target not found']])(
  'handles a denied action list (%s)', async (status, heading) => {
    show(async () => json({ detail: 'private details' }, status))
    await openTracker()
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
    expect(screen.queryByText('private details')).not.toBeInTheDocument()
  },
)

it('passes the active target and each persisted action ID to the supporting review slot', async () => {
  const fake = createFakeAuth(fakeSession())
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json([item, resolved])))
  const renderSupportingReviews = vi.fn(({ actionId }: { targetId: string; actionId: string }) => <span>Evidence slot for {actionId}</span>)
  render(<AuthProvider client={fake.client}>
    <ActionTracker apiBaseUrl={config.apiBaseUrl} targetId={target.id} token={fakeSession().access_token}
      onAccessDenied={vi.fn()} renderSupportingReviews={renderSupportingReviews} />
  </AuthProvider>)
  expect(await screen.findByText(`Evidence slot for ${resolved.id}`)).toBeInTheDocument()
  expect(renderSupportingReviews).toHaveBeenCalledWith({ targetId: target.id, actionId: item.id })
  expect(renderSupportingReviews).toHaveBeenCalledWith({ targetId: target.id, actionId: resolved.id })
})
