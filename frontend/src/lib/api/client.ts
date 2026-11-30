export interface HealthResponse {
  status: string
}

export interface CurrentUserResponse {
  id: string
  email: string | null
}

export interface WorkspaceTargetResponse {
  id: string
  name: string
  platform: 'google_maps'
  source_url: string
}

export interface AnalysisTargetResponse extends WorkspaceTargetResponse {
  created_at: string
}

export interface IngestionResultResponse {
  run_id: string
  target_id: string
  state: 'processing' | 'succeeded' | 'partial' | 'failed'
  persisted_count: number
  rejected_count: number
  message: string
}

export interface ReviewSummaryResponse {
  target_id: string
  review_count: number
  average_rating: number | null
}

export interface ReviewContent {
  review_text: string
  rating: number
  review_date?: string | null
}

export interface PersistedReviewResponse extends ReviewContent {
  id: string
  target_id: string
  run_id: string
}

export interface ReviewEvidenceResponse extends ReviewContent {
  review_id: string
}

export function getSavedReviews(base: string, targetId: string, token: string, offset: number, signal: AbortSignal, filterQuery = '', limit = 20) {
  const query = `limit=${limit}&offset=${offset}${filterQuery ? `&${filterQuery}` : ''}`
  return targetRequest<PersistedReviewResponse[]>(
    base, `/${encodeURIComponent(targetId)}/reviews?${query}`, token, undefined, signal,
  )
}

export type ExportFormat = 'csv' | 'markdown'

function exportFilename(header: string, format: ExportFormat, targetId: string) {
  const fallback = format === 'csv' ? `reviews-${targetId}.csv` : `analysis-${targetId}.md`
  const extension = format === 'csv' ? '.csv' : '.md'
  const encoded = /;\s*filename\*=UTF-8''([^;]+)/i.exec(header)?.[1]
  const plain = /;\s*filename="([^"]+)"/i.exec(header)?.[1]
  try {
    const filename = encoded ? decodeURIComponent(encoded) : plain
    if (filename?.endsWith(extension) && /^[\p{L}\p{M}\p{N}-]+\.(csv|md)$/u.test(filename)) return filename
  } catch {
    // Older or malformed responses still get a usable, target-specific name.
  }
  return fallback
}

export async function downloadTargetExport(base: string, targetId: string, token: string, format: ExportFormat, signal: AbortSignal) {
  const path = format === 'csv' ? 'reviews/export.csv' : 'export.md'
  const response = await fetch(`${base}/api/targets/${encodeURIComponent(targetId)}/${path}`, {
    headers: { Authorization: `Bearer ${token}` }, signal,
  })
  if (!response.ok) throw new ApiError(response.status)
  return {
    blob: await response.blob(),
    filename: exportFilename(response.headers.get('Content-Disposition') ?? '', format, targetId),
  }
}

export interface ReviewAnswerResponse {
  id?: string
  target_id: string
  status: 'answered' | 'insufficient_evidence' | 'out_of_scope' | 'no_reviews'
  answer: string | null
  review_count: number
  evidence?: ReviewEvidenceResponse[]
  has_matching_reviews?: boolean
}

export const MATCHING_REVIEW_PAGE_SIZE = 20

export interface MatchingReviewPage {
  reviews: ReviewEvidenceResponse[]
  total: number
}

export function getMatchingReviews(base: string, targetId: string, questionId: string, token: string, offset: number, signal: AbortSignal, filterQuery = '') {
  const path = `/${encodeURIComponent(targetId)}/questions/${encodeURIComponent(questionId)}/matching-reviews`
  const query = `limit=${MATCHING_REVIEW_PAGE_SIZE}&offset=${offset}${filterQuery ? `&${filterQuery}` : ''}`
  return targetRequest<MatchingReviewPage>(
    base, `${path}?${query}`, token, undefined, signal,
  )
}

export interface QuestionExchangeResponse extends ReviewAnswerResponse {
  id: string
  question: string
  created_at: string
}

export function getQuestionHistory(base: string, targetId: string, token: string, offset: number, signal: AbortSignal) {
  return targetRequest<QuestionExchangeResponse[]>(
    base, `/${encodeURIComponent(targetId)}/questions?limit=50&offset=${offset}`, token, undefined, signal,
  )
}

export async function clearQuestionHistory(base: string, targetId: string, token: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${base}/api/targets/${encodeURIComponent(targetId)}/questions`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal,
  })
  if (!response.ok) throw new ApiError(response.status)
}

export function askReviewQuestion(base: string, targetId: string, token: string, question: string, signal: AbortSignal) {
  return targetRequest<ReviewAnswerResponse>(
    base, `/${encodeURIComponent(targetId)}/questions`, token, { question }, signal,
  )
}

export async function getWorkspace(base: string, targetId: string, token: string) {
  const path = `/${encodeURIComponent(targetId)}`
  const target = await targetRequest<WorkspaceTargetResponse>(base, path, token)
  const result = await targetRequest<IngestionResultResponse | null>(base, `${path}/ingestions/latest`, token)
  return { target, result }
}

export function getReviewSummary(base: string, targetId: string, token: string, filterQuery = '', signal?: AbortSignal) {
  const path = `/${encodeURIComponent(targetId)}/reviews/summary`
  return targetRequest<ReviewSummaryResponse>(
    base, filterQuery ? `${path}?${filterQuery}` : path, token, undefined, signal,
  )
}

export function collectGoogleMapsReviews(base: string, targetId: string, token: string) {
  return targetRequest<IngestionResultResponse>(
    base, `/${encodeURIComponent(targetId)}/ingestions/google-maps`, token, {},
  )
}

export async function getTargets(
  apiBaseUrl: string,
  accessToken: string,
): Promise<AnalysisTargetResponse[]> {
  const response = await fetch(`${apiBaseUrl}/api/targets`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) throw new ApiError(response.status)
  return (await response.json()) as AnalysisTargetResponse[]
}

export async function deleteTarget(base: string, targetId: string, token: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${base}/api/targets/${encodeURIComponent(targetId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  if (!response.ok) throw new ApiError(response.status)
}

export async function renameTarget(
  base: string,
  targetId: string,
  token: string,
  name: string,
  signal?: AbortSignal,
): Promise<WorkspaceTargetResponse> {
  const response = await fetch(`${base}/api/targets/${encodeURIComponent(targetId)}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({ name }),
  })
  if (!response.ok) throw new ApiError(response.status)
  return (await response.json()) as WorkspaceTargetResponse
}

export async function copyTarget(
  base: string,
  targetId: string,
  token: string,
  name: string,
  signal?: AbortSignal,
): Promise<WorkspaceTargetResponse> {
  const response = await fetch(
    `${base}/api/targets/${encodeURIComponent(targetId)}/copies`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(signal ? { signal } : {}),
      body: JSON.stringify({ name }),
    },
  )
  if (!response.ok) throw new ApiError(response.status)
  return (await response.json()) as WorkspaceTargetResponse
}

/** Default Save As name: "{name} copy", truncated to 120 characters. */
export function suggestCopyAnalysisName(name: string): string {
  const trimmed = name.trim()
  const suffix = ' copy'
  if (trimmed.length + suffix.length <= 120) return `${trimmed}${suffix}`
  return `${trimmed.slice(0, 120 - suffix.length)}${suffix}`
}

/** Notify the analysis sidebar that the saved-target list may have changed. */
export function notifyTargetsChanged() {
  window.dispatchEvent(new Event('reviewlens:targets-changed'))
}

/** Suggest a short analysis name from a Google Maps place URL path segment. */
export function suggestAnalysisName(sourceUrl: string): string {
  try {
    const path = new URL(sourceUrl).pathname
    const match = path.match(/\/place\/([^/]+)/)
    if (!match) return ''
    return decodeURIComponent(match[1].replace(/\+/g, ' ')).slice(0, 120)
  } catch {
    return ''
  }
}

export class ApiError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`API request failed with status ${status}`)
    this.status = status
  }
}

export async function getHealth(apiBaseUrl: string): Promise<HealthResponse> {
  const response = await fetch(`${apiBaseUrl}/api/health`)
  if (!response.ok) {
    throw new ApiError(response.status)
  }
  return (await response.json()) as HealthResponse
}

export async function getCurrentUser(
  apiBaseUrl: string,
  accessToken: string,
): Promise<CurrentUserResponse> {
  const response = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    throw new ApiError(response.status)
  }
  return (await response.json()) as CurrentUserResponse
}

export async function targetRequest<T>(base: string, path: string, token: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${base}/api/targets${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(signal ? { signal } : {}),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new ApiError(response.status)
  return response.json() as Promise<T>
}
