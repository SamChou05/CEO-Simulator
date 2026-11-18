import { useState } from 'react'
import { GitPullRequest } from 'lucide-react'
import { usePanel } from '../details/context'
import type { Issue } from '../types'
import './pull-delivery.css'

type Preview = {
  repo: string
  account: string
  operation: 'publish' | 'merge' | 'wait'
  approval?: string
  head: string
  base: string
  revision: string
  baseOid: string
  patch: string
  title: string
  body?: string
  number?: number
  checks?: string
  review?: string
  mergeState?: string
  draft?: boolean
  repair?: {
    approval: string
    owner: string
    account: string
    launch: string
    steps: { name: string; command: string }[]
    failed: boolean
  }
}

export function PullDelivery({ issue }: { issue: Issue }) {
  const { p, act, open, busy } = usePanel()
  const [preview, setPreview] = useState<Preview>()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [recorded, setRecorded] = useState<Issue['delivery']>()
  const saved = issue.delivery?.state === 'merged' ? issue.delivery : (recorded ?? issue.delivery)
  const pr = preview?.number ? preview : saved
  const locked = busy || sending || !!p.storageHold || !!p.activityStale
  const publish = preview?.operation === 'publish'
  const ci = issue.ci
  const watching = ci?.state === 'watching' || ci?.state === 'repairing'
  const repair = preview?.repair
  async function automate(approval?: string) {
    if (locked) return
    setSending(true)
    setError('')
    try {
      if (approval) await act('armCIRepair', { issue: issue.id, approval })
      else await act('stopCIRepair', { issue: issue.id, watch: ci?.id })
      setPreview(undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Refresh delivery before trying again.')
    } finally {
      setSending(false)
    }
  }
  async function request(approved?: Preview) {
    if (locked) return
    setSending(true)
    setError('')
    setPreview(undefined)
    try {
      if (approved) {
        const result = await act('confirmPullDelivery', {
          issue: issue.id,
          operation: approved.operation,
          approval: approved.approval,
        })
        if (!result?.state) throw new Error('Check the pull request on GitHub before trying again.')
        setRecorded(result)
      } else setPreview(await act('previewPullDelivery', { issue: issue.id }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not confirm delivery. Check GitHub before retrying.')
    } finally {
      setSending(false)
    }
  }
  return (
    <section className="rd-box rd-stack pr-delivery" aria-label="Pull request delivery">
      <strong className="rd-inline">
        <GitPullRequest size={15} />{' '}
        {saved?.state === 'merged' ? 'Merged on GitHub' : saved ? 'Published on GitHub' : 'Pull request'}
      </strong>
      {saved?.mergeCommit && <code>{saved.mergeCommit}</code>}
      {pr?.number && (
        <button
          type="button"
          className="rd-link"
          onClick={() =>
            open({
              kind: 'github',
              worker: issue.worker,
              github: { repo: pr.repo, kind: 'pr', number: pr.number! },
            })
          }
        >
          Inspect checks and reviews · {pr.repo} #{pr.number}
        </button>
      )}
      {saved?.state !== 'merged' && (
        <>
          {!saved && !preview && (
            <p className="rd-muted">
              Use a feature branch already pushed to GitHub. Preview reads the remote and compares this commit
              with the default branch.
            </p>
          )}
          {preview && (
            <div className="rd-stack">
              <div>
                {preview.repo} · signed in as {preview.account}
              </div>
              <div>
                {preview.head} <code>{preview.revision.slice(0, 10)}</code> → {preview.base}{' '}
                <code>{preview.baseOid.slice(0, 10)}</code>
              </div>
              <strong>{preview.title}</strong>
              {publish ? (
                <>
                  <p className="rd-copy">{preview.body}</p>
                  <p className="rd-muted">
                    Publishing sends this title and description to GitHub and can trigger CI.
                  </p>
                </>
              ) : (
                <>
                  <div>
                    CI · {preview.checks ?? 'Unknown'}
                    <br />
                    Review · {preview.review ?? 'Unknown'}
                    <br />
                    Merge · {preview.draft ? 'Draft' : (preview.mergeState ?? 'Unknown')}
                  </div>
                  <p className="rd-muted">
                    {preview.operation === 'wait'
                      ? 'Merge requires a non-draft PR, successful checks, approval and a clean merge status. Refresh to check again.'
                      : 'Merge into the default branch. GitHub pins the head only. A simultaneous base change can affect the merge. Relay checks both parents afterward.'}
                  </p>
                </>
              )}
              <details className="rd-output">
                <summary>Review diff</summary>
                <pre>{preview.patch}</pre>
              </details>
              {preview.approval && preview.operation !== 'wait' && (
                <button
                  type="button"
                  className="primary"
                  disabled={locked}
                  onClick={() => void request(preview)}
                >
                  {publish ? 'Publish pull request' : 'Merge pull request #' + preview.number}
                </button>
              )}
            </div>
          )}
          {ci && (
            <div className="rd-stack" aria-label="CI repair status">
              <strong>
                PR #{ci.number} ·{' '}
                {
                  {
                    watching: 'Watching CI',
                    repairing: 'Repair assigned',
                    review: 'Repair ready for review',
                    held: 'Automation stopped · inspect changes',
                    stopped: 'Automation stopped',
                    expired: 'Approval expired',
                    passed: 'CI passed without repair',
                  }[ci.state]
                }
              </strong>
              {ci.state === 'held' && (
                <p className="rd-warn">
                  {ci.task
                    ? 'Review the repair and its checkout. A retest needs the original command and a new clean commit with changed files on this branch.'
                    : 'Refresh delivery and check the signed-in account, agent, branch and current GitHub status before approving again.'}
                </p>
              )}
              {ci.task && (
                <button
                  type="button"
                  className="rd-link"
                  onClick={() => open({ kind: 'task', id: ci.task! })}
                >
                  Open repair task
                </button>
              )}
              {watching && (
                <>
                  <p className="rd-muted">
                    Expires {new Date(ci.expires).toLocaleString()}. Stopping automation leaves any active
                    turn or check running. Stop those in the task.
                  </p>
                  <button type="button" disabled={locked} onClick={() => void automate()}>
                    Stop CI automation
                  </button>
                </>
              )}
            </div>
          )}
          {repair && !watching && !ci?.task && (
            <details className="rd-output">
              <summary>Authorize one CI repair</summary>
              <p>
                Watch this commit for 24 hours while Relay runs. On failure, allow {repair.owner} (
                {repair.account}) one Codex turn and rerun this local check once on the new commit.
              </p>
              <pre>
                {repair.launch}
                {'\n'}
                {repair.steps.map((step) => step.name + ' · ' + step.command).join('\n')}
              </pre>
              <p className="rd-warn">
                Only approve a trusted checkout. The check can run code changed by the agent with local
                access. Review the result before pushing.
              </p>
              <button type="button" disabled={locked} onClick={() => void automate(repair.approval)}>
                {repair.failed ? 'Repair once and retest' : 'Watch CI and repair once'}
              </button>
            </details>
          )}
          {error && (
            <p className="rd-warn" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="rd-link" disabled={locked} onClick={() => void request()}>
            {sending ? 'Contacting GitHub…' : preview || saved ? 'Refresh delivery' : 'Preview pull request'}
          </button>
        </>
      )}
    </section>
  )
}
