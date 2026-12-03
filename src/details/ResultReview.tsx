import { ArrowUpRight } from 'lucide-react'
import { LinkedChecks } from '../preview/LinkedChecks'
import { unique } from '../records'
import type { Issue } from '../types'
import { usePanel } from './context'
import { reviewReason } from './format'
import { Block, Rich } from './Panel'
import { ResultEvidence } from './ResultEvidence'
import { ClaudePatch } from './ClaudeCode'
import './ResultEvidence.css'

export function ResultReview({ issue }: { issue: Issue }) {
  const { p, open, foreground } = usePanel()
  const task = unique(p.tasks, issue.task)
  const warning = reviewReason(issue.reason, task?.expected)
  return (
    <>
      {warning && <p className="rd-copy">{warning}</p>}
      <section className="rd-box rd-outline rd-result-evidence" aria-label="Result comparison">
        <div className="rd-inline rd-space rd-wrap">
          <strong>Result evidence</strong>
          {task && task.worker === issue.worker && (
            <button type="button" className="rd-link" onClick={() => open({ kind: 'task', id: task.id })}>
              Open task <ArrowUpRight size={14} aria-hidden />
            </button>
          )}
        </div>
        <Block
          label="Expected outcome"
          text={task?.expected?.trim() || (task ? 'No expected outcome specified.' : 'Task unavailable.')}
        />
        <div className="rd-stack rd-tight">
          <span className="rd-name">Worker report</span>
          {issue.result && task?.claudePatch ? (
            <details className="rd-code-proposal">
              <summary>Raw proposal</summary>
              <pre>{issue.result}</pre>
            </details>
          ) : issue.result ? (
            <Rich text={issue.result} />
          ) : (
            <span className="rd-muted">No result reported.</span>
          )}
        </div>
        <section className="rd-stack rd-tight rd-result-verification" aria-label="Verification">
          <strong className="rd-name">Verification</strong>
          {p.demo ? (
            <p className="rd-muted">Demo only. No real checkout was checked.</p>
          ) : task?.claudePatch ? (
            <ClaudePatch key={issue.id} task={task} issue={issue} />
          ) : task ? (
            <ResultEvidence task={task} issue={issue} />
          ) : (
            <p className="rd-muted" role="status">
              Check evidence unavailable.{' '}
              {p.tasks.some((t) => t.id === issue.task)
                ? 'The task link is ambiguous.'
                : 'The task is missing.'}
            </p>
          )}
          {task && !p.demo && (
            <div className="rd-result-preview">
              <LinkedChecks p={p} task={task} open={open} review={issue} foreground={foreground} />
              <p className="rd-muted">No linked Preview checks available in this browser.</p>
            </div>
          )}
        </section>
      </section>
    </>
  )
}
