import { useLayoutEffect, useRef, useState } from 'react'
import { unique } from '../records'
import type { DetailProps } from '../types'
import type { Plan, Step } from './plan'
import type { Reviewed } from './proposal'
import { specialistStage } from './specialistStage'

type Props = Pick<DetailProps, 'p' | 'act'> & {
  proposal?: Reviewed
  plan: Plan
  current: () => boolean
  disabled: boolean
  assign: (stage: Step, worker: string) => void
  error: (message: string) => void
}

export function useSpecialistSelection({ p, act, proposal, plan, current, disabled, assign, error }: Props) {
  const offer = proposal && specialistStage(proposal.original)
  const stage = unique(plan.steps, offer?.stage.id)
  const key =
    proposal &&
    offer &&
    JSON.stringify([proposal.task.id, proposal.original.id, proposal.original.attempt, offer.suggestion])
  const [creating, setCreating] = useState(false)
  const created = useRef<string | undefined>(undefined)
  const [choice, setChoice] = useState<{ worker: string; key: string; current: () => boolean }>()
  const blocked = disabled || !!p.activityStale || !!p.storageHold || !stage

  // The action response and updated project can arrive in either order. Only
  // apply an explicit choice to the exact draft the reviewer was looking at.
  useLayoutEffect(() => {
    if (!choice) return
    function reject(message: string) {
      setChoice(undefined)
      error(message)
    }
    if (blocked || !stage || choice.key !== key || !choice.current())
      return reject('The plan changed. Review the suggested stage and choose its owner again.')
    const worker = unique(p.workers, choice.worker)
    if (created.current === choice.worker) {
      if (!p.workers.some((w) => w.id === choice.worker)) return
      const link = worker?.specialistFor
      if (
        !link ||
        link.task !== proposal?.task.id ||
        link.proposal !== proposal.original.id ||
        link.stage !== stage.id
      )
        return reject('The new agent could not be matched to this proposal. Check the stage owner.')
    }
    if (!worker || worker.archived) return reject('This agent is unavailable. Choose another stage owner.')
    setChoice(undefined)
    assign(stage, worker.id)
  })

  const create: DetailProps['act'] = async (type, data) => {
    if (blocked || creating || choice || !current())
      throw Error('Review the updated draft before adding an agent.')
    setCreating(true)
    try {
      const id = await act(type, data)
      created.current = id
      return id
    } finally {
      setCreating(false)
    }
  }
  return {
    offer,
    stage,
    key,
    pending: creating || !!choice,
    waiting: !!choice,
    cancel: () => setChoice(undefined),
    props: {
      act: create,
      disabled: blocked || creating || !!choice,
      onSelect: (worker: string) => {
        if (key && !blocked && worker) setChoice({ worker, key, current })
      },
    },
  }
}
