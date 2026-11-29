import { useEffect, useRef, useState } from 'react'
import { ApiError, downloadTargetExport, type ExportFormat } from '../../lib/api/client'
import { useAuth } from '../../lib/auth/AuthContext'
import { MESSAGES } from '../../lib/messages'
import { Alert } from '../ui/Alert'

const formats = {
  csv: { label: 'Export reviews as CSV', pending: 'Exporting reviews…', error: MESSAGES.reviewExportFailed },
  markdown: { label: 'Export analysis as Markdown', pending: 'Exporting analysis…', error: MESSAGES.analysisExportFailed },
}

interface ExportProps {
  format: ExportFormat
  apiBaseUrl: string
  targetId: string
  token: string
  onAccessDenied: () => void
}

export function ExportAction({ format, apiBaseUrl, targetId, token, onAccessDenied }: ExportProps) {
  const copy = formats[format]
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
      const file = await downloadTargetExport(apiBaseUrl, targetId, token, format, controller.signal)
      if (controller.signal.aborted) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = format === 'csv' ? `reviews-${targetId}.csv` : `analysis-${targetId}.md`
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
      else setError(copy.error)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return <>
    <button type="button" className="button button--secondary" disabled={pending}
      onClick={() => void download()}>{pending ? copy.pending : copy.label}</button>
    {error && <Alert variant="danger">{error}</Alert>}
  </>
}
