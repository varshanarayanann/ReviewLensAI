import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ActionItemValidationError, ApiError, createActionItem, deleteActionItem, getActionItems, updateActionItem,
  type ActionItemDetails, type ActionItemFieldErrors, type ActionItemPriority, type ActionItemResponse, type ActionItemStatus, type ActionItemUpdate,
} from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { MESSAGES } from '../../lib/messages'
import { Alert } from '../ui/Alert'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { TextField } from '../ui/TextField'

const statusLabels: Record<ActionItemStatus, string> = { open: 'Open', in_progress: 'In Progress', done: 'Resolved' }
const statusStyles: Record<ActionItemStatus, string> = { open: 'not-ingested', in_progress: 'processing', done: 'succeeded' }
const priorityLabels: Record<ActionItemPriority, string> = { low: 'Low', medium: 'Medium', high: 'High' }
const statusOptions = Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)

type ActionList = { kind: 'loading' } | { kind: 'ready'; items: ActionItemResponse[] } | { kind: 'error'; message: string }
type Operation = { kind: 'create' } | { kind: 'edit' | 'delete'; item: ActionItemResponse }
type SaveError = { message: string; fields?: ActionItemFieldErrors }

interface ActionTrackerProps {
  apiBaseUrl: string
  targetId: string
  token: string
  onAccessDenied: () => void
  renderSupportingReviews?: (scope: { targetId: string; actionId: string }) => ReactNode
}

interface ActionFormProps {
  item?: ActionItemResponse
  pending: boolean
  problem: SaveError | null
  onClearProblem: () => void
  onSave: (details: ActionItemDetails, status: ActionItemStatus) => void
  onCancel: () => void
}

function titleError(value: string) {
  const size = [...value.trim()].length
  return size < 1 || size > 200 ? MESSAGES.actionTitleInvalid : undefined
}

function descriptionError(value: string) {
  return [...value.trim()].length > 10_000 ? MESSAGES.actionDescriptionInvalid : undefined
}

function ActionForm({ item, pending, problem, onClearProblem, onSave, onCancel }: ActionFormProps) {
  const [title, setTitle] = useState(item?.title ?? '')
  const [description, setDescription] = useState(item?.description ?? '')
  const [priority, setPriority] = useState(item?.priority ?? 'medium')
  const [status, setStatus] = useState(item?.status ?? 'open')
  const [localErrors, setLocalErrors] = useState<ActionItemFieldErrors>({})
  const [invalidSubmit, setInvalidSubmit] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const id = useId()
  const errors = { ...localErrors, ...problem?.fields }

  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus()
  }, [])

  useEffect(() => {
    const first = Object.keys(problem?.fields ?? {})[0]
    if (first) (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus()
  }, [problem])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = { title: titleError(title), description: descriptionError(description) }
    setLocalErrors(fields)
    if (fields.title || fields.description) {
      onClearProblem()
      setInvalidSubmit(true)
      const name = fields.title ? 'title' : 'description'
      const input = event.currentTarget.elements.namedItem(name) as HTMLElement | null
      input?.focus()
      return
    }
    setInvalidSubmit(false)
    onSave({ title: title.trim(), description: description.trim() || null, priority }, status)
  }

  function changeField() {
    if (problem) onClearProblem()
  }

  return <form ref={form} className="form action-tracker-form" onSubmit={submit} noValidate aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>{item ? `Edit ${item.title}` : 'New action item'}</h3>
    {problem ? <Alert variant="danger">{problem.message}</Alert>
      : invalidSubmit && (errors.title || errors.description) && <Alert variant="danger">{MESSAGES.formSummary}</Alert>}
    <fieldset className="form action-tracker-fields" disabled={pending} aria-busy={pending}>
      <p className="muted">* Required</p>
      <div onBlur={() => setLocalErrors((current) => ({ ...current, title: titleError(title) }))}>
        <TextField name="title" label="Title" required value={title} error={errors.title} onChange={(value) => {
          setTitle(value)
          if (errors.title) setLocalErrors((current) => ({ ...current, title: titleError(value) }))
          changeField()
        }} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-description`}>Description (optional)</label>
        <textarea className="field__input" id={`${id}-description`} name="description" value={description} rows={3}
          aria-invalid={errors.description ? true : undefined} aria-describedby={errors.description ? `${id}-description-error` : undefined}
          onBlur={() => setLocalErrors((current) => ({ ...current, description: descriptionError(description) }))}
          onChange={(event) => {
            const value = event.target.value
            setDescription(value)
            if (errors.description) setLocalErrors((current) => ({ ...current, description: descriptionError(value) }))
            changeField()
          }} />
        {errors.description && <p className="field__error" id={`${id}-description-error`}>{errors.description}</p>}
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-priority`}>Priority</label>
        <select className="field__input" id={`${id}-priority`} name="priority" value={priority}
          aria-invalid={errors.priority ? true : undefined} aria-describedby={errors.priority ? `${id}-priority-error` : undefined}
          onChange={(event) => { setPriority(event.target.value as ActionItemPriority); changeField() }}>
          {Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {errors.priority && <p className="field__error" id={`${id}-priority-error`}>{errors.priority}</p>}
      </div>
      {item && <div className="field">
        <label className="field__label" htmlFor={`${id}-status`}>Status</label>
        <select className="field__input" id={`${id}-status`} name="status" value={status}
          aria-invalid={errors.status ? true : undefined} aria-describedby={errors.status ? `${id}-status-error` : undefined}
          onChange={(event) => { setStatus(event.target.value as ActionItemStatus); changeField() }}>
          {statusOptions}
        </select>
        {errors.status && <p className="field__error" id={`${id}-status-error`}>{errors.status}</p>}
      </div>}
      <div className="action-tracker-buttons action-tracker-form-actions">
        <button type="button" className="button button--secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" className="button button--primary">
          {pending ? 'Saving…' : item ? 'Save changes' : 'Create action item'}
        </button>
      </div>
    </fieldset>
  </form>
}

export function ActionTracker({ apiBaseUrl, targetId, token, onAccessDenied, renderSupportingReviews }: ActionTrackerProps) {
  const { expireSession } = useAuth()
  const [list, setList] = useState<ActionList>({ kind: 'loading' })
  const [filter, setFilter] = useState<ActionItemStatus | ''>('')
  const [attempt, setAttempt] = useState(0)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<SaveError | null>(null)
  const [notice, setNotice] = useState<{ message: string; variant: 'success' | 'warning' } | null>(null)
  const readRequest = useRef<AbortController | null>(null)
  const writeRequest = useRef<AbortController | null>(null)
  const operationTrigger = useRef<HTMLButtonElement | null>(null)
  const filterId = useId()

  const handleAccess = useCallback((failure: unknown) => {
    if (!(failure instanceof ApiError)) return false
    if (failure.status === 401) void expireSession().catch(() => {})
    else if (failure.status === 403 || failure.status === 404) onAccessDenied()
    else return false
    return true
  }, [expireSession, onAccessDenied])

  useEffect(() => {
    const controller = new AbortController()
    readRequest.current = controller
    getActionItems(apiBaseUrl, targetId, token, filter, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return
        if (!Array.isArray(items) || items.some((item) => item?.target_id !== targetId)) throw new ApiError(503)
        setList({ kind: 'ready', items })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted || handleAccess(failure)) return
        setList({ kind: 'error', message: failure instanceof ApiError ? MESSAGES.actionItemsLoadFailed : MESSAGES.offline })
      })
    return () => controller.abort()
  }, [apiBaseUrl, targetId, token, filter, attempt, handleAccess])

  useEffect(() => () => writeRequest.current?.abort(), [])

  function prepareRead() {
    readRequest.current?.abort()
    setList({ kind: 'loading' })
  }

  function reload() {
    prepareRead()
    setAttempt((value) => value + 1)
  }

  function beginOperation(next: Operation, trigger: HTMLButtonElement) {
    operationTrigger.current = trigger
    setProblem(null)
    setNotice(null)
    setOperation(next)
  }

  function cancelOperation() {
    setOperation(null)
    const trigger = operationTrigger.current
    requestAnimationFrame(() => trigger?.focus())
  }

  async function mutate(write: (signal: AbortSignal) => Promise<unknown>, success: string, failureMessage: string) {
    if (writeRequest.current) return
    const controller = new AbortController()
    writeRequest.current = controller
    setPending(true)
    setProblem(null)
    try {
      await write(controller.signal)
      if (controller.signal.aborted) return
      setOperation(null)
      setNotice({ message: success, variant: 'success' })
      reload()
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure instanceof ApiError && failure.status === 404 && operation?.kind !== 'create') {
        // The item may have been deleted elsewhere. Let the list recheck the target.
        setOperation(null)
        setNotice({ message: MESSAGES.actionItemUnavailable, variant: 'warning' })
        reload()
        return
      }
      if (handleAccess(failure)) return
      if (failure instanceof ActionItemValidationError && Object.keys(failure.fields).length) {
        setProblem({ message: MESSAGES.formSummary, fields: failure.fields })
      } else setProblem({ message: failure instanceof ApiError ? failureMessage : MESSAGES.offline })
    } finally {
      writeRequest.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function save(details: ActionItemDetails, status: ActionItemStatus) {
    if (operation?.kind === 'create') {
      void mutate((signal) => createActionItem(apiBaseUrl, targetId, token, details, signal),
        'Action item created.', MESSAGES.actionItemCreateFailed)
    } else if (operation?.kind === 'edit') {
      const { item } = operation
      const patch: ActionItemUpdate = {}
      if (details.title !== item.title) patch.title = details.title
      if (details.description !== item.description) patch.description = details.description
      if (details.priority !== item.priority) patch.priority = details.priority
      if (status !== item.status) patch.status = status
      if (Object.keys(patch).length === 0) {
        cancelOperation()
        return
      }
      void mutate((signal) => updateActionItem(apiBaseUrl, targetId, token, item.id, patch, signal),
        'Action item updated.', MESSAGES.actionItemUpdateFailed)
    }
  }

  const deleting = operation?.kind === 'delete' ? operation.item : null
  const editing = operation?.kind === 'create' || operation?.kind === 'edit'
  return <div className="action-tracker-content">
    <div className="action-tracker-toolbar">
      <div className="field">
        <label className="field__label" htmlFor={filterId}>Filter by status</label>
        <select id={filterId} className="field__input" value={filter} disabled={operation !== null}
          onChange={(event) => {
            prepareRead()
            setNotice(null)
            setFilter(event.target.value as ActionItemStatus | '')
          }}>
          <option value="">All statuses</option>
          {statusOptions}
        </select>
      </div>
      <button type="button" className="button button--secondary" disabled={operation !== null || list.kind !== 'ready'}
        onClick={(event) => beginOperation({ kind: 'create' }, event.currentTarget)}>Add action item</button>
    </div>
    {notice && <Alert variant={notice.variant}>{notice.message}</Alert>}
    {editing && <ActionForm item={operation.kind === 'edit' ? operation.item : undefined} pending={pending} problem={problem}
      onClearProblem={() => setProblem(null)} onSave={save} onCancel={cancelOperation} />}
    <div aria-busy={list.kind === 'loading'}>
      {list.kind === 'loading' && <p role="status">Loading action items…</p>}
      {list.kind === 'error' && <>
        <Alert variant="danger">{list.message}</Alert>
        <button type="button" className="button button--secondary" onClick={reload}>Retry action items</button>
      </>}
      {list.kind === 'ready' && (list.items.length === 0
        ? <p role="status" className="muted">{filter ? 'No action items match this status.' : 'No action items yet.'}</p>
        : <ul className="action-tracker-list" aria-label="Action items">
          {list.items.map((item) => <li key={item.id} className="action-tracker-item" aria-labelledby={`action-item-${item.id}`}>
            <h3 id={`action-item-${item.id}`}>{item.title}</h3>
            <div className="action-tracker-buttons">
              <span className={`workspace-status workspace-status--${statusStyles[item.status]}`}>{statusLabels[item.status]}</span>
              <span>{priorityLabels[item.priority]} priority</span>
            </div>
            {item.description && <p className="action-tracker-description">{item.description}</p>}
            <div className="action-tracker-buttons">
              <button type="button" className="button button--secondary" disabled={editing || pending}
                aria-label={`Edit ${item.title}`} onClick={(event) => beginOperation({ kind: 'edit', item }, event.currentTarget)}>Edit</button>
              <button type="button" className="button button--secondary" disabled={editing || pending}
                aria-label={`Delete ${item.title}`} onClick={(event) => beginOperation({ kind: 'delete', item }, event.currentTarget)}>Delete</button>
            </div>
            {renderSupportingReviews?.({ targetId, actionId: item.id })}
          </li>)}
        </ul>)}
    </div>
    <ConfirmDialog open={deleting !== null} title={`Delete “${deleting?.title ?? ''}”?`}
      description="This permanently removes the action item and its supporting review links. The reviews will remain in the analysis."
      confirmLabel="Delete action item" pending={pending} onCancel={cancelOperation} onConfirm={() => {
        if (deleting) void mutate((signal) => deleteActionItem(apiBaseUrl, targetId, token, deleting.id, signal),
          'Action item deleted.', MESSAGES.actionItemDeleteFailed)
      }}>
      {deleting && problem && <Alert variant="danger">{problem.message}</Alert>}
    </ConfirmDialog>
  </div>
}
