import { useMemo, useState } from 'react'
import { Activity } from 'lucide-react'
import { DeskActivity } from './DeskActivity'
import { turnActivity } from './TurnActivity'
import type { Worker, Project, Panel } from '../types'

export type ActivityViewer = {
  workers: Worker[]
  inspect: (trigger: HTMLButtonElement, w: Worker) => void
}

export function useMapActivity(
  p: Project,
  workers: Worker[],
  ready: boolean,
  relation: (worker: Worker) => string | undefined,
  open: (panel: Panel) => void,
) {
  const [selected, select] = useState<{ agent: string; trigger: HTMLButtonElement; card: Element | null }>()
  const viewer = useMemo<ActivityViewer | undefined>(() => {
    if (!ready || p.storageHold || p.activityStale) return
    return {
      workers,
      inspect(trigger, w) {
        select({ agent: w.id, trigger, card: trigger.closest('.map-card') })
      },
    }
  }, [ready, p.storageHold, p.activityStale, workers])
  return {
    viewer,
    dialog: selected && (
      <DeskActivity
        project={p}
        workers={ready && !p.storageHold ? workers : []}
        initial={selected.agent}
        relation={relation}
        open={open}
        close={() => {
          select(undefined)
          // Finishing a turn can replace the live button while the dialog
          // is open. Return to the same card if it still belongs to the map.
          if (!selected.trigger.isConnected && selected.card?.isConnected)
            selected.card.querySelector<HTMLButtonElement>('.map-card-focus')?.focus({ preventScroll: true })
        }}
      />
    ),
  }
}

export function MapCardLive({
  p,
  w,
  title,
  viewer,
}: {
  p: Project
  w: Worker
  title: string
  viewer: ActivityViewer
}) {
  // The host reports open operations in recency order. Do not infer
  // activity from a prior command, a request's name or a chat excerpt.
  const { groups, total, phase, summary } = turnActivity(p, w)
  const current = groups[0]
  const rest = current ? total - current.count : 0
  const Icon = current?.Icon ?? Activity
  const description = [phase, summary, title].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      className="map-card-action map-card-live"
      data-operation={current?.kind}
      aria-label={'Activity for ' + w.name}
      aria-description={description}
      title={w.name + ' · ' + description}
      aria-haspopup="dialog"
      onClick={(event) => viewer.inspect(event.currentTarget, w)}
    >
      <span>
        <Icon size={13} aria-hidden />
        <bdi>{current?.label ?? phase}</bdi>
        {rest > 0 && <small>+{rest}</small>}
      </span>
      <bdi dir="auto">{title}</bdi>
    </button>
  )
}
