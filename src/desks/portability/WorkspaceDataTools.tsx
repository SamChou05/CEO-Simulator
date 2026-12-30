import { useEffect, useId, useRef, useState } from 'react'
import { deskRequest } from '../data'
import { deskNames, localDate, stageNames, type DeskItem, type Space } from '../types'
import { dryRun, importCopy, makeBackup, readBackup, type CopyPlan } from './backup'
import './portability.css'

type Phase = 'download' | 'read' | 'check' | 'import'

const pageSize = 20
const statusLabels = { new: 'New copy', copied: 'Already copied', conflict: 'Copy conflict' }

function RecordReview({
  record,
  space,
  status,
}: {
  record: DeskItem
  space: Space
  status?: CopyPlan['status']
}) {
  return (
    <details>
      <summary>
        <bdi>{record.title}</bdi>
        <span className="desk-quiet">
          {record.archived ? 'Archived · ' : ''}
          {stageNames[space][record.stage]}
          {status && ` · ${statusLabels[status]}`}
        </span>
      </summary>
      <dl>
        <dt>{space === 'content' ? 'Channel' : 'Owner'}</dt>
        <dd>
          <bdi>{record.label || 'None'}</bdi>
        </dd>
        <dt>{space === 'content' ? 'Date' : 'Due date'}</dt>
        <dd>{record.date || 'None'}</dd>
      </dl>
      <pre>{record.body || (space === 'content' ? 'No body' : 'No notes')}</pre>
    </details>
  )
}

export default function WorkspaceDataTools({ space }: { space: Space }) {
  return <DataTools key={space} space={space} />
}

function DataTools({ space }: { space: Space }) {
  const name = deskNames[space]
  const fileInput = useId()
  const hint = useId()
  const [phase, setPhase] = useState<Phase>()
  const [records, setRecords] = useState<DeskItem[]>()
  const [plan, setPlan] = useState<CopyPlan[]>()
  const [page, setPage] = useState(0)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)

  useEffect(() => () => operation.current?.abort(), [])

  async function run(next: Phase, work: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPhase(next)
    setError('')
    setStatus('')
    try {
      await work(controller.signal)
    } catch (failure) {
      if (!controller.signal.aborted) {
        setStatus('')
        setError(
          failure instanceof Error ? failure.message : 'Could not complete the workspace data operation.',
        )
      }
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setPhase(undefined)
    }
  }

  function download() {
    void run('download', async (signal) => {
      const snapshot = await deskRequest('', undefined, signal)
      const backup = makeBackup(space, snapshot?.[space])
      signal.throwIfAborted()
      const url = URL.createObjectURL(backup)
      const link = document.createElement('a')
      link.href = url
      link.download = `relay-${space}-${localDate()}.json`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setStatus(`${name} backup prepared for download.`)
    })
  }

  function select(file: File) {
    void run('read', async (signal) => {
      setRecords(undefined)
      setPlan(undefined)
      setPage(0)
      const selected = await readBackup(file, space)
      signal.throwIfAborted()
      setRecords(selected)
    })
  }

  function check(selected: DeskItem[]) {
    void run('check', async (signal) => {
      setPlan(undefined)
      const inspected = await dryRun(space, selected, signal)
      signal.throwIfAborted()
      setPlan(inspected)
      setStatus('Dry run finished. No records were written.')
    })
  }

  function restore(approved: CopyPlan[]) {
    void run('import', async (signal) => {
      setPlan(undefined)
      const pending = approved
        .map(({ action, status }, index) => ({ action, status, index }))
        .filter(({ status }) => status === 'new')
        .reverse()
      let confirmed = 0
      setStatus(`Importing ${pending.length} ${pending.length === 1 ? 'copy' : 'copies'}…`)
      for (const { action, index } of pending) {
        signal.throwIfAborted()
        try {
          await importCopy(action, signal)
        } catch {
          throw new Error(
            `Import stopped at record ${index + 1} after confirming ${confirmed} of ${pending.length} copies. Run the dry run again to check what was saved and resume.`,
          )
        }
        signal.throwIfAborted()
        confirmed++
        setStatus(`Confirmed ${confirmed} of ${pending.length} copies…`)
      }
      setPlan(approved.map((copy) => ({ ...copy, status: 'copied' })))
      setStatus(`Import complete. Confirmed ${confirmed} ${confirmed === 1 ? 'copy' : 'copies'}.`)
    })
  }

  const count = records?.length ?? 0
  const archived = records?.filter((record) => record.archived).length ?? 0
  const start = page * pageSize
  const end = Math.min(start + pageSize, count)
  const pending = plan?.filter((entry) => entry.status === 'new').length ?? 0
  const copied = plan?.filter((entry) => entry.status === 'copied').length ?? 0
  const conflicts = (plan?.length ?? 0) - pending - copied

  return (
    <section className="workspace-data-tools" aria-label={`${name} data`}>
      <div>
        <h3>Export backup</h3>
        <p className="desk-quiet">
          Download all saved {name} records, including archived records. The file contains their full text.
          Keep it private.
        </p>
        <button className="btn" type="button" disabled={!!phase} onClick={download}>
          {phase === 'download' ? 'Preparing backup…' : 'Download JSON backup'}
        </button>
      </div>
      <div>
        <h3>Import backup</h3>
        <p id={hint} className="desk-quiet">
          Choose a {name} backup and review the records you have permission to copy. Import creates copies
          with new IDs. To resume after closing, select the same file and run the dry run again.
        </p>
        <label htmlFor={fileInput}>Backup file</label>
        <input
          id={fileInput}
          type="file"
          accept=".json,application/json"
          aria-describedby={hint}
          disabled={!!phase}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) select(file)
          }}
        />
        {phase === 'read' && <p className="desk-quiet">Checking backup…</p>}
        {records && (
          <div className="workspace-data-review">
            <p>
              {count} {count === 1 ? 'record' : 'records'} · {archived} archived
            </p>
            {count > 0 && (
              <>
                {count > pageSize && (
                  <div className="workspace-data-actions">
                    <button
                      className="btn"
                      type="button"
                      disabled={page === 0}
                      onClick={() => setPage(page - 1)}
                    >
                      Previous
                    </button>
                    <span className="desk-quiet" aria-live="polite">
                      Records {start + 1}–{end} of {count}
                    </span>
                    <button
                      className="btn"
                      type="button"
                      disabled={end === count}
                      onClick={() => setPage(page + 1)}
                    >
                      Next
                    </button>
                  </div>
                )}
                <ol start={start + 1}>
                  {records.slice(start, end).map((record, index) => (
                    <li key={record.id}>
                      <RecordReview record={record} space={space} status={plan?.[start + index].status} />
                    </li>
                  ))}
                </ol>
                {plan && (
                  <p aria-live="polite">
                    {pending} new · {copied} already copied · {conflicts} conflicts
                  </p>
                )}
                {conflicts > 0 && (
                  <p className="desk-quiet">
                    Import is blocked because a planned copy ID or request ID is already in use.
                  </p>
                )}
                <div className="workspace-data-actions">
                  <button type="button" className="btn" disabled={!!phase} onClick={() => check(records)}>
                    {phase === 'check' ? 'Running dry run…' : 'Run dry run'}
                  </button>
                  {plan && pending > 0 && conflicts === 0 && (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!!phase}
                      onClick={() => restore(plan)}
                    >
                      Import {pending} {pending === 1 ? 'copy' : 'copies'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        <div className="desk-quiet" role="status">
          {status}
        </div>
        {error && (
          <div className="workspace-data-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  )
}
