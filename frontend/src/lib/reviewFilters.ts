export interface ReviewFilterDraft {
  min_rating: string
  max_rating: string
  start_date: string
  end_date: string
}

export const emptyReviewFilters: ReviewFilterDraft = {
  min_rating: '', max_rating: '', start_date: '', end_date: '',
}

export function reviewFilterQuery(filters: ReviewFilterDraft) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '')).toString()
}

function isPublicationDate(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function validateReviewFilterDraft({ min_rating, max_rating, start_date, end_date }: ReviewFilterDraft) {
  if ([min_rating, max_rating].some((value) => value !== '' && !/^[1-5]$/.test(value))) {
    return 'Enter whole-star ratings from 1 to 5.'
  }
  if (min_rating && max_rating && Number(min_rating) > Number(max_rating)) {
    return 'Minimum rating must be at most the maximum rating.'
  }
  if ([start_date, end_date].some((value) => value !== '' && !isPublicationDate(value))) {
    return 'Enter valid publication dates.'
  }
  if (start_date && end_date && start_date > end_date) {
    return 'Start date must be on or before the end date.'
  }
  return ''
}
