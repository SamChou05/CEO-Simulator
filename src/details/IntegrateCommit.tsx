import { useState } from 'react'
import { GitMerge } from 'lucide-react'
import { usePanel } from './context'

type Request = {
  task: string
  producer: string
  attempt: string
  sourceRevision: string
  branch: string
  revision: string
}
type Resolution = { path: string; text: string }
const markers = /^[ \t]*(?:<{7}|={7}|>{7}|\|{7})/m
type Preview = {
  source: { branch: string; revision: string }
  target: { branch: string; revision: string }
  base: string
  files: string[]
  overlaps?: string[]
  diff: string
  reason?: string
  review?: string
  conflicts?: Resolution[]
  conflictReview?: string
  tree?: string
  combinedDiff?: string
  overlapDiff?: string
  resolved?: string[]
}

export function IntegrateCommit({ request, base }: { request: Request; base: string }) {
  const { act, busy, run, open } = usePanel()
  const [preview, setPreview] = useState<Preview>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  const [editor, setEditor] = useState<Preview>()
  const [draft, setDraft] = useState<Resolution[]>([])
  function cancel() {
    setError('')
    setEditor(undefined)
    setDraft([])
    setPreview(undefined)
  }

  async function inspect(resolve = false) {
    setPending(true)
    setError('')
    try {
      const data: Preview = await act(
        'previewIntegration',
        resolve ? { ...request, conflictReview: editor?.conflictReview, resolutions: draft } : request,
      )
      const merge = base !== request.revision
      if (
        data?.source?.revision !== request.sourceRevision ||
        data.target?.branch !== request.branch ||
        data.target.revision !== request.revision ||
        data.base !== base ||
        !data.source.branch ||
        !data.diff ||
        !data.files?.length ||
        (data.conflicts &&
          (!merge ||
            !data.reason ||
            !data.conflictReview ||
            !!data.review ||
            !data.conflicts.length ||
            data.conflicts.some((f) => !data.files.includes(f.path) || !f.text))) ||
        (!data.reason &&
          (!data.review ||
            (merge
              ? !data.tree || !data.combinedDiff || (data.overlaps?.length && !data.overlapDiff)
              : !!data.overlaps?.length))) ||
        (resolve &&
          (data.reason ||
            !data.resolved ||
            data.resolved.length !== draft.length ||
            draft.some((f, i) => data.resolved?.[i] !== f.path)))
      )
        throw new Error('The preview does not match this inspection. Refresh and try again.')
      if (data.conflicts) {
        setDraft(data.conflicts)
        setEditor(data)
      }
      setPreview(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not preview this integration.')
    } finally {
      setPending(false)
    }
  }

  if (!preview)
    return (
      <>
        {error && (
          <p className="rd-callout" role="alert">
            {error}
          </p>
        )}
        <div className="rd-inline">
          <button type="button" className="rd-link" disabled={pending || busy} onClick={() => inspect()}>
            <GitMerge size={14} />
            {pending ? 'Inspecting branches…' : 'Preview integration'}
          </button>
        </div>
      </>
    )

  const { source, target, files, diff, reason, overlaps, review, conflicts, combinedDiff } = preview
  const merge = base !== target.revision
  const unresolved = draft.some(({ text }) => !text.trim() || markers.test(text))
  return (
    <section className="rd-box rd-stack rd-tight cr-integration" aria-label="Integration preview">
      <strong>{merge ? 'Local three-way merge' : 'Local fast-forward'}</strong>
      <p>
        From <bdi>{source.branch}</bdi> at <code>{source.revision}</code>
      </p>
      <p>
        Into <bdi>{target.branch}</bdi> at <code>{target.revision}</code>
      </p>
      {reason && (
        <p role="status" className="rd-callout">
          {reason}
        </p>
      )}
      {!!overlaps?.length && <p>Changed on both branches · {overlaps.join(', ')}</p>}
      <p className="rd-muted">
        Recorded changes from <code>{base.slice(0, 12)}</code> · {files.length}{' '}
        {files.length === 1 ? 'file' : 'files'}
      </p>
      <div>
        {files.map((path) => (
          <div key={path}>
            <code>{path}</code>
          </div>
        ))}
      </div>
      <pre dir="ltr" tabIndex={0} aria-label="Recorded changes">
        {diff}
      </pre>
      {conflicts && (
        <>
          <p>
            Keep the changes you need from both sides. Remove all conflict markers before previewing. Nothing
            has been written.
          </p>
          {draft.map(({ path, text }, index) => (
            <label key={path} className="rd-field">
              Resolve <bdi>{path}</bdi>
              <textarea
                dir="ltr"
                rows={10}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                disabled={pending || busy}
                value={text}
                onChange={(event) => {
                  const value = event.target.value
                  setDraft(draft.map((file, i) => (i === index ? { path, text: value } : file)))
                }}
              />
            </label>
          ))}
        </>
      )}
      {preview.overlapDiff && (
        <>
          <strong>Both branches’ changes in overlapping files since {base.slice(0, 12)}</strong>
          <pre dir="ltr" tabIndex={0} aria-label="Merged files compared with base">
            {preview.overlapDiff}
          </pre>
        </>
      )}
      {combinedDiff && (
        <>
          <strong>
            Combined changes to <bdi>{target.branch}</bdi>
          </strong>
          <pre dir="ltr" tabIndex={0} aria-label="Combined changes">
            {combinedDiff}
          </pre>
          <p>
            Approval creates a local merge commit with the destination and incoming commits as its parents.
          </p>
        </>
      )}
      {error && (
        <p className="rd-callout" role="alert">
          {error}
        </p>
      )}
      {!reason && (
        <p>
          This updates the local destination branch and its files. Nothing is pushed. Review and run a fresh
          project check before the task can start.
        </p>
      )}
      <div className="rd-inline rd-wrap">
        <button type="button" className="rd-secondary" disabled={busy || pending} onClick={cancel}>
          Cancel
        </button>
        {conflicts && (
          <button
            type="button"
            className="rd-primary"
            disabled={pending || busy || unresolved}
            onClick={() => inspect(true)}
          >
            {pending ? 'Previewing…' : 'Preview resolution'}
          </button>
        )}
        {editor && !conflicts && (
          <button
            type="button"
            className="rd-secondary"
            disabled={pending || busy}
            onClick={() => setPreview(editor)}
          >
            Edit resolution
          </button>
        )}
        {!reason && review && (
          <button
            type="button"
            className="rd-primary"
            disabled={busy}
            onClick={async () => {
              const ok = await run('integrateCommit', { task: request.task, review }, () =>
                open({ kind: 'task', id: request.task, tab: 'checks' }),
              )
              if (!ok) cancel()
            }}
          >
            {merge ? 'Approve merge' : 'Approve fast-forward'}
          </button>
        )}
      </div>
    </section>
  )
}
