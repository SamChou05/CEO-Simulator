import { useState } from 'react'
import { ArrowRight, Cable } from 'lucide-react'
import { matchesCompletionTitle } from '../server/completion-text.mjs'
import { ruleAccountsMatch } from '../server/completion-address.mjs'
import { deliveryHolds, deliveryLabel } from './messageDelivery'
import { mapMessage, type MapRequest } from './office/mapMessage'
import { unique } from './records'
import { QuickStart } from './QuickStart'
import type { Panel, Project } from './types'

type Props = {
  p: Project
  available: boolean
  open: (panel: Panel) => void
  trace: (request: MapRequest) => void
  repository: () => void
}

// Anchor the exercise to the original Orbit assignment. A reset replaces
// its ID. Never choose a similarly named real agent, task or old receipt.
function example(p: Project) {
  if (!p.demo || p.id !== 'demo' || p.activityStale || p.storageHold) return
  const from = unique(p.workers, 'Nova')
  const to = unique(p.workers, 'Pip')
  if (!from || !to) return
  for (const agent of [from, to]) {
    if (
      agent.name !== agent.id ||
      agent.archived ||
      agent.provider === 'claude' ||
      p.workers.some((w) => !w.archived && w !== agent && w.name === agent.name)
    )
      return
  }
  const jobs = p.tasks.filter(
    (t) =>
      t.worker === from.id &&
      t.title === 'Build sign-in flow' &&
      unique(p.tasks, t.parent)?.worker === 'Atlas',
  )
  const task = jobs[0]
  if (jobs.length !== 1 || task.completionUpdate || unique(p.tasks, task.id) !== task) return
  const rules = (p.completionRules ?? []).filter((r) => r.from === from.id && r.to === to.id)
  const rule = rules[0]
  if (rules.length > 1 || (rule && !ruleAccountsMatch(rule, from, to))) return
  return { from: from.id, to: to.id, task, rule }
}

export function OrbitGuide({ p, available, open, trace, repository }: Props) {
  const [trial, start] = useState<string>()
  const [traced, select] = useState<string>()
  const scene = available && example(p)
  const guide = scene && (trial === scene.task.id || scene.task.status === 'working') ? scene : undefined
  const current = guide && trial === guide.task.id
  function review() {
    if (!guide) return
    const { from, to, rule, task } = guide
    const assignment = {
      task: task.id,
      taskRule: { title: task.title, cwd: p.cwd, version: rule?.id ?? null },
    }
    start(task.id)
    open(
      rule
        ? { kind: 'message', worker: from, source: to, tab: 'rule', ...assignment }
        : {
            kind: 'templateRule',
            ...assignment,
            worker: from,
            source: to,
            ruleSuggestion: {
              defer: false,
              includeResult: false,
              note: 'Check keyboard navigation on the sign-in screen.',
              titleContains: task.title,
            },
          },
    )
  }
  if (!guide || !current)
    return (
      <div className="demo-note demo-intro">
        <span>Demo agents are simulated.</span>
        <button className="link" onClick={repository}>
          Open a repository
        </button>
        {available && (
          <QuickStart key="guide" demo open={open}>
            {guide && (
              <button
                className="link demo-start"
                onClick={review}
                title="Have Nova update Pip when the sign-in task is complete"
              >
                <Cable size={14} aria-hidden />
                {guide.rule ? 'Review demo connection' : 'Try a connection'}
              </button>
            )}
          </QuickStart>
        )}
      </div>
    )
  const { task, rule, from, to } = guide
  const messages = rule
    ? p.messages.filter(
        (m) =>
          m.completionRule === (rule.origin ?? rule.id) &&
          !m.oneTime &&
          !m.createdByUser &&
          m.from === from &&
          m.to === to &&
          m.fromAccount === rule.fromAccount &&
          m.toAccount === rule.toAccount &&
          m.task === task.id &&
          m.kind === 'message',
      )
    : []
  const message = messages.length === 1 && mapMessage(p, messages[0].id)
  const ready = rule && !rule.paused && matchesCompletionTitle(task.title, rule.titleContains)
  const complete = () => open({ kind: 'task', id: task.id })
  function nextStep() {
    if (message) {
      const viewed = traced === message.id
      return {
        n: 3,
        hint: 'Update · ' + deliveryLabel(message, deliveryHolds(p)(message)),
        action: viewed ? 'View demo receipt' : 'Trace on Map',
        run: () => {
          if (viewed) return open({ kind: 'message', id: message.id })
          select(message.id)
          trace({
            project: p.id,
            demo: true,
            frame: 'demo-' + message.id,
            id: message.id,
            at: message.at,
            from,
            to,
            kind: message.kind,
          })
        },
      }
    }
    if (task.status !== 'working')
      return { n: 3, hint: 'No matching update to trace.', action: 'Inspect task', run: complete }
    if (ready)
      return {
        n: 2,
        hint: 'Rule saved. Choose “Complete demo task”.',
        action: 'Open Nova’s task',
        run: complete,
      }
    return {
      n: 1,
      hint: !rule
        ? 'Save a rule so Nova updates Pip after the task.'
        : rule.paused
          ? 'Resume the rule to continue.'
          : 'The title filter excludes Nova’s task.',
      action: 'Review rule',
      run: review,
    }
  }
  const step = nextStep()
  return (
    <div className="demo-note demo-connection" role="group" aria-label="Demo connection">
      <span>
        <b>Demo · {step.n}/3</b> Nova <ArrowRight size={13} aria-label="to" /> Pip
      </span>
      <span role="status">{step.hint}</span>
      {/* Keep the opener mounted so closing a panel focuses the next step. */}
      <QuickStart key="guide" demo open={open} closeDemo={() => start(undefined)}>
        <button className="link" onClick={step.run}>
          {step.action}
        </button>
      </QuickStart>
    </div>
  )
}
