import { useState, type FormEvent } from 'react'
import { emptyReviewFilters, reviewFilterQuery, validateReviewFilterDraft, type ReviewFilterDraft } from '../../lib/reviewFilters'
import { Alert } from '../ui/Alert'

const fields = [
  { name: 'min_rating', label: 'Minimum rating', type: 'number' },
  { name: 'max_rating', label: 'Maximum rating', type: 'number' },
  { name: 'start_date', label: 'Start publication date', type: 'date' },
  { name: 'end_date', label: 'End publication date', type: 'date' },
] as const

export function ReviewFiltersForm({ applied, onApply }: {
  applied: ReviewFilterDraft
  onApply: (filters: ReviewFilterDraft) => void
}) {
  const [draft, setDraft] = useState(applied)
  const [error, setError] = useState('')
  const active = fields.filter(({ name }) => applied[name] !== '')
  const pending = reviewFilterQuery(draft) !== reviewFilterQuery(applied)

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const incomplete = Array.from(event.currentTarget.elements).some(
      (input) => input instanceof HTMLInputElement && input.validity.badInput,
    )
    const problem = incomplete ? 'Enter valid ratings and publication dates.' : validateReviewFilterDraft(draft)
    setError(problem)
    if (!problem) onApply(draft)
  }

  function reset(filters: ReviewFilterDraft) {
    setDraft(filters)
    setError('')
  }

  return <section className="workspace-review-filters" aria-labelledby="review-filters-title">
    <h2 id="review-filters-title">Filter reviews</h2>
    <div aria-live="polite">
      {active.length > 0 ? <>
        <p>Applied review filters</p>
        <ul aria-label="Applied review filters">
          {active.map(({ name, label }) => <li key={name}>{label} {applied[name]}</li>)}
        </ul>
        <p className="muted">Q&A uses the full dataset. Supporting reviews stay with their answer.</p>
      </> : <p className="muted">No review filters applied.</p>}
    </div>
    <form className="form" aria-labelledby="review-filters-title" noValidate onSubmit={apply}>
      <div className="review-filter-fields">
        {fields.map(({ name, label, type }) => <label className="field" key={name}>
          <span className="field__label">{label}</span>
          <input className="field__control" name={name} type={type} value={draft[name]}
            {...(type === 'number' ? { min: 1, max: 5, step: 1 } : {})}
            onChange={(event) => {
              setDraft({ ...draft, [name]: event.target.value })
              setError('')
            }} />
        </label>)}
      </div>
      {pending && <p className="muted">Pending changes</p>}
      {error && <Alert variant="danger">{error}</Alert>}
      <div className="saved-review-pagination">
        <button type="submit" className="button button--primary">Apply filters</button>
        <button type="button" className="button button--secondary" disabled={!pending && !error}
          onClick={() => reset(applied)}>Cancel</button>
        <button type="button" className="button button--secondary" disabled={active.length === 0}
          onClick={() => { reset(emptyReviewFilters); onApply(emptyReviewFilters) }}>Clear filters</button>
      </div>
    </form>
  </section>
}
