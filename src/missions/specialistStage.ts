import type { MissionProposal } from '../types'
import { unique } from '../records'

// A missing or malformed suggestion never blocks the proposed workflow.
export function specialistStage(original: MissionProposal) {
  const suggestion = original.specialist
  if (
    !suggestion ||
    ![suggestion.stage, suggestion.name, suggestion.role, suggestion.reason, suggestion.instructions].every(
      (value) => typeof value === 'string',
    )
  )
    return
  const stage = unique(original.steps, suggestion.stage)
  if (stage) return { suggestion, stage }
}
