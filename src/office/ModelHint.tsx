import { confirmedNext, turnSettings, speedLabel } from '../TurnSettings'
import type { Account, Project, Worker } from '../types'
import './model-hint.css'

export function modelHint(p: Project, worker: Worker, accounts?: Account[]) {
  if (p.demo || p.activityStale) return
  const { active, current, next } = turnSettings(worker, confirmedNext(p, worker, accounts))
  const settings = active ? current : next
  const model = settings?.model?.trim()
  const effort = settings?.effort?.trim()
  const speed = active ? settings?.speed : undefined
  if (!model && !effort && !speed) return
  const label = [
    active ? 'Current turn' : 'Next turn',
    model,
    effort && effort + ' reasoning',
    speed && speedLabel(speed),
  ]
    .filter(Boolean)
    .join(' · ')
  return { active, model, effort, speed, label }
}

type Hint = NonNullable<ReturnType<typeof modelHint>>

export function ModelHint({ hint }: { hint: Hint }) {
  const { active, model, effort, speed, label } = hint
  return (
    <span className="model-hint" title={label} aria-hidden>
      {!active && <span>Next</span>}
      {model && <bdi>{model}</bdi>}
      {effort && <b>{effort}</b>}
      {speed && <b>{speedLabel(speed)}</b>}
    </span>
  )
}
