import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { AppShell } from '../components/layout/AppShell'
import { Alert } from '../components/ui/Alert'
import { ActionSupportingReviews } from '../components/workspace/ActionSupportingReviews'
import { ActionTracker } from '../components/workspace/ActionTracker'
import { ReviewQuestionPanel } from '../components/workspace/ReviewQuestionPanel'
import { AnalysisTargetWorkspaceView, type AnalysisTargetWorkspaceState, type ReviewSummaryState } from '../components/workspace/AnalysisTargetWorkspaceView'
import { WorkspaceTargetSwitcher } from '../components/workspace/WorkspaceTargetSwitcher'
import { ExportAction } from '../components/workspace/ExportAction'
import { DeleteTargetAction } from '../components/workspace/DeleteTargetAction'
import { SavedReviewDataset } from '../components/workspace/SavedReviewDataset'
import { ReviewFiltersForm } from '../components/workspace/ReviewFiltersForm'
import { QuestionHistory } from '../components/workspace/QuestionHistory'
import { ClearQuestionHistoryAction } from '../components/workspace/ClearQuestionHistoryAction'
import { RenameAnalysisAction } from '../components/workspace/RenameAnalysisAction'
import { SaveAsAnalysisAction } from '../components/workspace/SaveAsAnalysisAction'
import { ApiError, collectGoogleMapsReviews, getReviewSummary, getWorkspace, type IngestionResultResponse } from '../lib/api/client'
import { useAuth } from '../lib/auth/AuthContext'
import { MESSAGES } from '../lib/messages'
import { emptyReviewFilters, reviewFilterQuery } from '../lib/reviewFilters'

interface WorkspaceProps {
  apiBaseUrl: string
  targetId: string
  token: string
}

function Workspace({ apiBaseUrl, targetId, token, trackerOpen, toggleTracker }: WorkspaceProps & {
  trackerOpen: boolean
  toggleTracker: () => void
}) {
  const { expireSession } = useAuth()
  const [state, setState] = useState<AnalysisTargetWorkspaceState>({ kind: 'loading' })
  const [summary, setSummary] = useState<ReviewSummaryState>({ kind: 'loading' })
  const [appliedFilters, setAppliedFilters] = useState(emptyReviewFilters)
  const filterQuery = reviewFilterQuery(appliedFilters)
  const [result, setResult] = useState<IngestionResultResponse | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [collecting, setCollecting] = useState(false)
  const [collectionError, setCollectionError] = useState('')
  const mounted = useRef(false)
  const ingesting = useRef(false)
  const summaryRequestId = useRef(0)
  const handleAccessDenied = useCallback(() => setState({ kind: 'missing' }), [])
  const [historyVersion, setHistoryVersion] = useState(0)
  const refreshHistory = useCallback(() => setHistoryVersion((value) => value + 1), [])
  const [questionVersion, setQuestionVersion] = useState(0)
  const [questionBusy, setQuestionBusy] = useState(false)
  const [clearingHistory, setClearingHistory] = useState(false)
  const [supportingActionId, setSupportingActionId] = useState<string | null>(null)
  const historyCleared = useCallback(() => {
    setQuestionVersion((value) => value + 1)
    refreshHistory()
  }, [refreshHistory])

  const refreshSummary = useCallback(async () => {
    const requestId = ++summaryRequestId.current
    setSummary({ kind: 'loading' })
    try {
      const next = await getReviewSummary(apiBaseUrl, targetId, token)
      if (!mounted.current || requestId !== summaryRequestId.current) return
      setSummary({ kind: 'ready', summary: next })
    } catch (failure) {
      if (!mounted.current || requestId !== summaryRequestId.current) return
      if (failure instanceof ApiError && failure.status === 401) {
        void expireSession().catch(() => {})
      } else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
        setState({ kind: 'missing' })
      } else {
        setSummary({
          kind: 'error',
          message: failure instanceof ApiError ? MESSAGES.unexpected : MESSAGES.offline,
        })
      }
    }
  }, [apiBaseUrl, targetId, token, expireSession])

  useEffect(() => {
    let active = true
    mounted.current = true
    getWorkspace(apiBaseUrl, targetId, token)
      .then(({ target, result: latest }) => {
        if (!active) return
        setResult(latest)
        setState({ kind: 'ready', target: {
          name: target.name, platform: target.platform === 'google_maps' ? 'Google Maps' : target.platform,
          sourceReference: target.source_url, latestIngestionState: latest?.state,
        } })
        void refreshSummary()
      })
      .catch((failure: unknown) => {
        if (!active) return
        if (failure instanceof ApiError && failure.status === 401) {
          void expireSession().catch(() => {})
        } else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
          setState({ kind: 'missing' })
        } else {
          setState({ kind: 'error', message: failure instanceof ApiError ? MESSAGES.unexpected : MESSAGES.offline })
        }
      })
    return () => {
      active = false
      mounted.current = false
      summaryRequestId.current += 1
    }
  }, [apiBaseUrl, targetId, token, expireSession, attempt, refreshSummary])

  async function collect() {
    if (ingesting.current || state.kind !== 'ready' || result?.state === 'processing') return
    ingesting.current = true
    setCollecting(true)
    setCollectionError('')
    try {
      const next = await collectGoogleMapsReviews(apiBaseUrl, targetId, token)
      if (!mounted.current) return
      setResult(next)
      setState({ kind: 'ready', target: { ...state.target, latestIngestionState: next.state } })
      if (next.state === 'succeeded' || next.state === 'partial') void refreshSummary()
    } catch (failure) {
      if (!mounted.current) return
      if (failure instanceof ApiError && failure.status === 401) {
        // AuthProvider clears local state even if remote sign-out fails.
        void expireSession().catch(() => {})
      } else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
        setState({ kind: 'missing' })
      } else {
        setCollectionError(failure instanceof ApiError ? MESSAGES.mapsCollectionFailed : MESSAGES.offline)
      }
    } finally {
      ingesting.current = false
      if (mounted.current) setCollecting(false)
    }
  }

  function refresh() {
    setState({ kind: 'loading' })
    setResult(null)
    setCollectionError('')
    setSupportingActionId(null)
    setAttempt((value) => value + 1)
  }

  return <>
    {state.kind === 'ready' && <WorkspaceTargetSwitcher apiBaseUrl={apiBaseUrl} targetId={targetId} token={token} />}
    <AnalysisTargetWorkspaceView state={state} summary={summary} onRetrySummary={() => void refreshSummary()}>
      {state.kind === 'ready' && <ReviewFiltersForm applied={appliedFilters} onApply={setAppliedFilters} />}
      {state.kind === 'ready' && <section className="workspace-questions" aria-labelledby="review-questions-title">
        <h2 id="review-questions-title">Ask about reviews</h2>
        {summary.kind === 'ready' && summary.summary.review_count > 0
          ? <ReviewQuestionPanel key={questionVersion} apiBaseUrl={apiBaseUrl} targetId={targetId}
            disabled={clearingHistory} onBusyChange={setQuestionBusy}
            targetName={state.target.name} token={token} filterQuery={filterQuery}
            onAccessDenied={handleAccessDenied} onAnswerSaved={refreshHistory} />
          : <p aria-live="polite" className="muted">{
            summary.kind === 'ready' ? MESSAGES.questionNoReviews
              : summary.kind === 'loading' ? MESSAGES.questionCheckingReviews
                : MESSAGES.questionReviewCheckFailed
          }</p>}
      </section>}
      {state.kind === 'ready' && <QuestionHistory key={`${attempt}:${historyVersion}`}
        apiBaseUrl={apiBaseUrl} targetId={targetId} targetName={state.target.name}
        token={token} filterQuery={filterQuery} onAccessDenied={handleAccessDenied} />}
      {state.kind === 'ready' && <ClearQuestionHistoryAction apiBaseUrl={apiBaseUrl}
        targetId={targetId} targetName={state.target.name} token={token} disabled={questionBusy}
        onAccessDenied={handleAccessDenied} onCleared={historyCleared} onPendingChange={setClearingHistory} />}
      <section className="workspace-ingestion" aria-live="polite">
        <h2>Ingest reviews</h2>
        <p className="muted">{MESSAGES.ingestionSource}</p>
        <button type="button" className="button button--primary" disabled={collecting || result?.state === 'processing'}
          onClick={() => void collect()}>{collecting ? 'Ingesting...' : 'Ingest reviews'}</button>
        {collecting && <p className="muted">{MESSAGES.mapsCollectionBusy}</p>}
        {result?.state === 'processing' && <p>{MESSAGES.ingestionBusy}</p>}
        {collectionError && <Alert variant="danger">{collectionError}</Alert>}
        {result && <Alert variant={
          result.state === 'failed' ? 'danger'
            : result.state === 'partial' ? 'warning'
              : result.state === 'processing' ? 'info' : 'success'
        }>{result.message}</Alert>}
      </section>
      {state.kind === 'ready' && summary.kind === 'ready' && <SavedReviewDataset
        key={`${attempt}:${result?.run_id ?? 'none'}:${summary.summary.review_count}`}
        apiBaseUrl={apiBaseUrl} targetId={targetId} token={token}
        total={summary.summary.review_count} filterQuery={filterQuery} onAccessDenied={handleAccessDenied} />}
      {state.kind === 'ready' && <section className="workspace-action-tracker" aria-labelledby="action-tracker-title">
        <h2 id="action-tracker-title">Action Tracker</h2>
        <button type="button" className="button button--secondary" onClick={() => {
          setSupportingActionId(null)
          toggleTracker()
        }}
          aria-expanded={trackerOpen} aria-controls="action-tracker-panel">
          {trackerOpen ? 'Hide Action Tracker' : 'Open Action Tracker'}
        </button>
        <div id="action-tracker-panel" hidden={!trackerOpen}>
          {trackerOpen && <ActionTracker apiBaseUrl={apiBaseUrl} targetId={targetId} token={token}
            onAccessDenied={handleAccessDenied} renderSupportingReviews={({ targetId, actionId }) =>
              <ActionSupportingReviews apiBaseUrl={apiBaseUrl} targetId={targetId} actionId={actionId} token={token}
                onAccessDenied={handleAccessDenied} open={supportingActionId === actionId}
                onToggle={() => setSupportingActionId((current) => current === actionId ? null : actionId)} />
            } />}
        </div>
      </section>}
      {state.kind === 'ready' && <div className="workspace-analysis-actions">
        <ExportAction format="markdown" apiBaseUrl={apiBaseUrl} targetId={targetId}
          token={token} onAccessDenied={handleAccessDenied} />
        <RenameAnalysisAction apiBaseUrl={apiBaseUrl} targetId={targetId}
          targetName={state.target.name} token={token} disabled={collecting || clearingHistory}
          onRenamed={(name) => setState({ kind: 'ready', target: { ...state.target, name } })}
          onAccessDenied={handleAccessDenied} />
        <SaveAsAnalysisAction apiBaseUrl={apiBaseUrl} targetId={targetId}
          targetName={state.target.name} token={token} disabled={collecting || clearingHistory}
          onAccessDenied={handleAccessDenied} />
        <DeleteTargetAction apiBaseUrl={apiBaseUrl} targetId={targetId}
          targetName={state.target.name} token={token} disabled={collecting || clearingHistory}
          onAccessDenied={handleAccessDenied} />
      </div>}
    </AnalysisTargetWorkspaceView>
    {state.kind !== 'loading' && state.kind !== 'missing' && state.kind !== 'forbidden' && <button
      className="button button--secondary workspace-refresh" disabled={collecting || clearingHistory} onClick={refresh}>Refresh workspace</button>}
  </>
}

function SessionWorkspace({ apiBaseUrl, targetId, token }: WorkspaceProps) {
  const [trackerOpen, setTrackerOpen] = useState(false)
  return <Workspace key={targetId} apiBaseUrl={apiBaseUrl} targetId={targetId} token={token}
    trackerOpen={trackerOpen} toggleTracker={() => setTrackerOpen((open) => !open)} />
}

export default function AnalysisTargetWorkspacePage({ apiBaseUrl }: { apiBaseUrl: string }) {
  const { targetId = '' } = useParams()
  const { session } = useAuth()
  return <AppShell apiBaseUrl={apiBaseUrl}>{session && <SessionWorkspace
    key={`${apiBaseUrl}:${session.user.id}:${session.access_token}`}
    apiBaseUrl={apiBaseUrl} targetId={targetId} token={session.access_token} />}</AppShell>
}
