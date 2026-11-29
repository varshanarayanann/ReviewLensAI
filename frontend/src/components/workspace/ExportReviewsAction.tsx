import { useEffect, useRef, useState } from 'react'
import { ApiError, exportReviewsCsv } from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { MESSAGES } from '../../lib/messages'
import { Alert } from '../ui/Alert'

interface ExportProps {
  apiBaseUrl: string
  targetId: string
  token: string
  onAccessDenied: () => void
}

export function ExportReviewsAction({ apiBaseUrl, targetId, token, onAccessDenied }: ExportProps) {
  const { expireSession } = useAuth()
  const request = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => request.current?.abort(), [])

  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError('')
    try {
      const csv = await exportReviewsCsv(apiBaseUrl, targetId, token, controller.signal)
      if (controller.signal.aborted) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(csv)
      link.download = `reviews-${targetId}.csv`
      document.body.append(link)
      try {
        link.click()
      } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure instanceof ApiError && failure.status === 401) void expireSession().catch(() => {})
      else if (failure instanceof ApiError && [403, 404].includes(failure.status)) onAccessDenied()
      else setError(MESSAGES.reviewExportFailed)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return <>
    <button type="button" className="button button--secondary" disabled={pending}
      onClick={() => void download()}>{pending ? 'Exporting reviews…' : 'Export reviews as CSV'}</button>
    {error && <Alert variant="danger">{error}</Alert>}
  </>
}
