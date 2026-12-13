import { useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clock3,
  GitPullRequest,
  ListChecks,
  MessagesSquare,
  ShieldQuestion,
  TriangleAlert,
  Waypoints,
} from 'lucide-react'
import { maxGuidanceGroup } from '../../server/guidance-group.mjs'
import { Avatar } from '../Avatar'
import { peerQuestion } from '../work/peerQuestion'
import { by, elapsed, statuses } from '../model'
import type { Issue, Panel, Project, Task } from '../types'
import { answerScope, impactedTasks, nextDecision, type DecisionGroup } from './decisions.mjs'
import { recipientName } from './GroupRecipients'
import { isMoveBrief } from './workGate.mjs'
import { deadline, isPermission, type Urgent } from './signals.mjs'

export type Jump = (project: Project, panel?: Panel) => void
type Item = DecisionGroup | Urgent

export function projectLabel(project: Project, tag?: string) {
  const qualifier = project.demo ? 'Demo' : tag
  return project.name + (qualifier ? ' · ' + qualifier : '')
}

export function stamp(at: number) {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function Age({ at }: { at: number }) {
  return <time title={stamp(at)}>{elapsed(at)}</time>
}

function name(project: Project, id: string) {
  return by(project, id)?.name || 'Unknown agent'
}

const kinds: Record<string, string> = {
  permission: 'Permission',
  approval: 'Permission',
  review: 'Review',
  input: 'Input',
  question: 'Question',
  failed: 'Failure',
  interrupted: 'Interrupted',
  overlap: 'File conflict',
  dependency: 'Prerequisite',
  'decision change': 'Decision changed',
  exchange: 'Exchange paused',
  effort: 'Reasoning hold',
  check: 'Check required',
  delivery: 'Delivery',
}

export function permission(item: Item) {
  return 'issues' in item && isPermission(item.issues[0])
}

function describe(item: Item) {
  if (!('issues' in item))
    return { Icon: item.due ? Clock3 : TriangleAlert, label: item.label, title: item.title }
  const first = item.issues[0]
  if (item.issues.length > 1 && isMoveBrief(first))
    return {
      Icon: TriangleAlert,
      label: 'Shared guidance',
      title: 'Shared guidance changed for ' + item.issues.length + ' tasks',
    }
  const label = isMoveBrief(first) ? 'Shared guidance changed' : kinds[first.kind] || 'Decision'
  const Icon = permission(item)
    ? ShieldQuestion
    : first.kind === 'review'
      ? GitPullRequest
      : ['question', 'input'].includes(first.kind)
        ? CircleHelp
        : TriangleAlert
  return { Icon, label, title: first.title }
}

function PeerLabels({
  peer,
  project,
  jump,
}: {
  peer: NonNullable<ReturnType<typeof peerQuestion>>
  project: Project
  jump?: Jump
}) {
  return (
    <span className="ac-grow">
      {(project.activityStale || project.storageHold) && 'Last reported · '}
      {jump ? (
        <button className="ac-person" onClick={() => jump(project, { kind: 'thread', id: peer.asker.id })}>
          <strong>
            <bdi>{peer.author}</bdi>
          </strong>
        </button>
      ) : (
        <bdi>{peer.author}</bdi>
      )}{' '}
      asked <bdi>{peer.to}</bdi>
    </span>
  )
}

function Preview({ item, tag }: { item: Item; tag?: string }) {
  const { Icon, title, label } = describe(item)
  const decision = 'issues' in item
  const worker = decision ? item.issues[0].worker : item.worker
  const count = decision ? item.issues.length : 1
  const impacted = decision ? item.blocked.length : 0
  const peer = decision && count === 1 ? peerQuestion(item.project, item.issues[0]) : undefined
  return (
    <>
      <span className="ac-line ac-meta">
        <span className="ac-kind" data-alert={permission(item) || !decision}>
          <Icon size={14} />
          {label}
        </span>
        <span className={tag ? undefined : 'ac-clip'}>{projectLabel(item.project, tag)}</span>
        <Age at={item.at} />
      </span>
      <strong className="ac-clamp">{title}</strong>
      {decision && permission(item) && item.issues[0].reason && (
        <code className="ac-scope ac-clamp">{item.issues[0].reason}</code>
      )}
      <span className="ac-line ac-meta">
        {peer === null ? (
          <span>Question details unavailable</span>
        ) : peer ? (
          <PeerLabels peer={peer} project={item.project} />
        ) : (
          <span className="ac-clip">{count > 1 ? count + ' requests' : name(item.project, worker)}</span>
        )}
        {!!impacted && (
          <span className="ac-impact">
            <Waypoints size={13} />
            {impacted} downstream
          </span>
        )}
      </span>
    </>
  )
}

function Assignments({
  project,
  tasks,
  title,
  jump,
}: {
  project: Project
  tasks: Task[]
  title: string
  jump: Jump
}) {
  if (!tasks.length) return null
  return (
    <section className="ac-assignments">
      <h3 className="ac-line">
        <ListChecks size={16} />
        {title}
        <span>{tasks.length}</span>
      </h3>
      {tasks.map((task) => (
        <button
          key={task.id}
          className="ac-line"
          onClick={() => jump(project, { kind: 'task', id: task.id })}
        >
          <Avatar skin={by(project, task.worker)?.skin} size={24} />
          <span className="ac-grow">
            <strong className="ac-clamp">{task.title}</strong>
            <small>
              {name(project, task.worker)} · {statuses[task.status]}
              {deadline(task) && ' · Due ' + stamp(deadline(task)!)}
            </small>
          </span>
          <ChevronRight size={15} />
        </button>
      ))}
    </section>
  )
}

function Request({
  project,
  issue,
  jump,
  guidanceTask,
}: {
  project: Project
  issue: Issue
  jump: Jump
  guidanceTask?: Task
}) {
  const peer = peerQuestion(project, issue)
  if (peer === null) return <section className="ac-request ac-muted">Question details unavailable</section>
  const pair = peer && peer.author + ' asked ' + peer.to
  const owner = guidanceTask ? recipientName(project, issue) : name(project, issue.worker)
  const worker = by(project, issue.worker)
  const review = isPermission(issue)
  const action = review
    ? 'Review request'
    : issue.kind === 'question'
      ? 'Answer question'
      : issue.kind === 'effort'
        ? 'Review settings'
        : isMoveBrief(issue)
          ? 'Review shared guidance'
          : 'Open decision'
  return (
    <section
      className="ac-request"
      key={
        peer
          ? JSON.stringify([
              peer.asker.id,
              peer.specialist.id,
              peer.message.id,
              issue.answerVersion,
              pair,
              project.activityStale,
              project.storageHold?.id,
            ])
          : guidanceTask &&
            JSON.stringify([issue.worker, worker?.missionVersion, guidanceTask.assignmentVersion])
      }
    >
      <div className="ac-line">
        {peer ? (
          <>
            <Avatar skin={peer.asker.skin} size={25} />
            <PeerLabels peer={peer} project={project} jump={jump} />
          </>
        ) : (
          <button
            className="ac-line ac-person"
            disabled={!worker}
            onClick={() => jump(project, { kind: 'thread', id: issue.worker })}
          >
            {worker && <Avatar skin={worker.skin} size={25} />}
            <strong>{owner}</strong>
          </button>
        )}
        <Age at={issue.at} />
      </div>
      {peer ? (
        <>
          {peer.message.text !== issue.title && (
            <details>
              <summary className="ac-text">Read full question</summary>
              <p className="ac-copy" dir="auto">
                {peer.message.text}
              </p>
            </details>
          )}
          <p className="ac-copy">No linked answer was recorded. Review the exchange before replying.</p>
        </>
      ) : guidanceTask ? (
        <div>
          <strong dir="auto">{guidanceTask.title}</strong>
          <br />
          <small>
            {guidanceTask.id} · {statuses[guidanceTask.status]}
            {deadline(guidanceTask) && ' · Due ' + stamp(deadline(guidanceTask)!)}
          </small>
        </div>
      ) : (
        issue.reason &&
        (review ? (
          <code className="ac-command">{issue.reason}</code>
        ) : (
          <p className="ac-copy">{issue.reason}</p>
        ))
      )}
      {!peer && issue.recommendation && (
        <div className="ac-advice">
          <strong>Recommendation</strong>
          <p className="ac-copy">{issue.recommendation}</p>
        </div>
      )}
      <div className="ac-line ac-actions">
        <button
          className="btn primary"
          aria-label={
            guidanceTask
              ? [action, owner, guidanceTask.title, guidanceTask.id].join(' · ')
              : action + ' · ' + (pair ?? owner)
          }
          onClick={() => jump(project, { kind: 'issue', id: issue.id })}
        >
          {action}
          <ArrowRight size={14} />
        </button>
        {issue.message && (
          <button
            className="ac-text"
            aria-label={pair && 'View message · ' + pair}
            onClick={() => jump(project, { kind: 'message', id: issue.message })}
          >
            View message
          </button>
        )}
      </div>
    </section>
  )
}

type StartReview = (group: DecisionGroup) => void
function Detail({
  item,
  tag,
  jump,
  back,
  start,
}: {
  item: Item
  tag?: string
  jump: Jump
  back: () => void
  start?: StartReview
}) {
  const impact = useRef<HTMLDivElement>(null)
  const { project } = item
  const { Icon, label, title } = describe(item)
  const decision = 'issues' in item
  const guidance =
    decision && item.issues.length > 1 && isMoveBrief(item.issues[0])
      ? new Map(item.tasks.map((task) => [task.id, task]))
      : undefined
  const requests =
    decision &&
    item.issues.map((issue) => (
      <Request
        key={issue.id}
        project={project}
        issue={issue}
        jump={jump}
        guidanceTask={issue.task ? guidance?.get(issue.task) : undefined}
      />
    ))
  const blocked = decision
    ? item.blocked
    : item.panel.kind === 'task' && item.panel.id
      ? impactedTasks(project, [item.panel.id])
      : []
  const count = (decision ? item.tasks.length : 0) + blocked.length
  return (
    <div className="ac-detail">
      <button className="ac-line ac-mobile-back ac-text" onClick={back}>
        <ArrowLeft size={14} />
        All requests
      </button>
      <div className="ac-line ac-meta">
        <span className="ac-kind" data-alert={permission(item) || !decision}>
          <Icon size={15} />
          {label}
        </span>
        <button className="ac-project" onClick={() => jump(project)}>
          {projectLabel(project, tag)}
        </button>
      </div>
      <h2>{title}</h2>
      {count > 0 && (
        <button
          className="ac-text ac-line"
          onClick={() => {
            const target = guidance ? '.ac-actions button' : 'button'
            impact.current?.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true })
            impact.current?.scrollIntoView({ block: 'nearest' })
          }}
        >
          <Waypoints size={14} />
          {count} affected {count === 1 ? 'task' : 'tasks'}
          {blocked.length > 0 && ' · ' + blocked.length + ' downstream'}
        </button>
      )}
      {decision ? (
        <>
          {item.issues.length > 1 &&
            (guidance ? (
              <p className="ac-muted">
                Open one request below. In Review shared guidance, use Review together to select additional
                tasks.
                {item.issues.length > maxGuidanceGroup &&
                  ' Review up to ' + maxGuidanceGroup + ' tasks at a time.'}
              </p>
            ) : start && answerScope(item) ? (
              <div className="ac-line ac-together">
                <button className="btn primary" onClick={() => start(item)}>
                  <MessagesSquare size={15} />
                  Answer together
                </button>
                <small>Choose which of the {item.issues.length} questions get the same answer.</small>
              </div>
            ) : (
              <p className="ac-muted">Review each of the {item.issues.length} requests separately.</p>
            ))}
          {!guidance && requests}
        </>
      ) : (
        <section className="ac-request">
          <div className="ac-line">
            <Avatar skin={by(project, item.worker)?.skin} size={25} />
            <strong>{name(project, item.worker)}</strong>
            {item.due && <small>Due {stamp(item.due)}</small>}
          </div>
          {item.detail && <p className="ac-copy">{item.detail}</p>}
          <button className="btn primary" onClick={() => jump(project, item.panel)}>
            {item.panel.kind === 'task' ? 'Open task' : 'Open message'}
            <ArrowRight size={14} />
          </button>
        </section>
      )}
      <div ref={impact}>
        {decision &&
          (guidance ? (
            requests
          ) : (
            <Assignments title="Directly affected" project={project} tasks={item.tasks} jump={jump} />
          ))}
        <Assignments title="Downstream work" project={project} tasks={blocked} jump={jump} />
      </div>
    </div>
  )
}

type Props = {
  groups: DecisionGroup[]
  tags: ReadonlyMap<string, string>
  urgent: Urgent[]
  jump: Jump
  selected: string
  select: (key: string) => void
  start?: StartReview
}

export function Review({ groups, tags, urgent, jump, selected, select, start }: Props) {
  const current = [...groups, ...urgent].find((item) => item.key === selected)
  const item = current || nextDecision(groups) || urgent[0]
  if (!item)
    return (
      <div className="ac-empty">
        <CheckCheck size={24} />
        <h3>No requests or urgent work</h3>
        <p>New decisions and alerts will appear here.</p>
      </div>
    )
  const list = (title: string, items: Item[]) =>
    items.length > 0 && (
      <section>
        <h3>
          {title}
          <span>{items.length}</span>
        </h3>
        {items.map((row) => (
          <button
            key={row.key}
            className="ac-preview"
            aria-pressed={row.key === item.key}
            onClick={() => select(row.key)}
          >
            <Preview item={row} tag={tags.get(row.project.id)} />
          </button>
        ))}
      </section>
    )
  return (
    <div className="ac-review" data-picked={!!current}>
      <div className="ac-list">
        {list('Decision groups', groups)}
        {list('Urgent work', urgent)}
      </div>
      <Detail
        key={item.key}
        item={item}
        tag={tags.get(item.project.id)}
        jump={jump}
        start={start}
        back={() => select('')}
      />
    </div>
  )
}
