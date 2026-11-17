import { matchesCompletionTitle } from '../../server/completion-text.mjs'
import { useMemo, useState } from 'react'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import type { MissionProject } from '../missions/plan'
import { unique } from '../records'
import { address, updateRecipients } from '../ruleParticipants'
import type { CompletionRule, Project, Snapshot, Task, Worker } from '../types'

export type Once = {
  mode: 'once'
  from: string
  to: string
  endpoints: string[][]
  note: string
  includeResult: boolean
  defer: boolean
}
export type UpdateChoice = Once | { mode: 'off' }

// Copying a task or saving a template must not copy a private address. Only
// the assignment being edited can supply a previously reviewed selection.
export function initialChoice(p: Project, t?: Task): UpdateChoice | undefined {
  const choice = t?.completionUpdate
  if (!choice) return
  if (choice.mode !== 'once') return { mode: 'off' }
  const from = unique(p.workers, choice.from)
  const to = unique(p.workers, choice.to)
  const { note, includeResult, defer } = choice
  if (from && to && ruleAccountsMatch(choice, from, to))
    return { mode: 'once', ...address(from, to), note, includeResult, defer }
  return { mode: 'once', from: choice.from, to: choice.to, endpoints: [], note, includeResult, defer }
}

export function ruleRows(
  rules: CompletionRule[],
  people: Map<string, Worker>,
  sender: Worker,
  title: string,
) {
  const goal = title.trim()
  return rules.map((rule) => {
    const recipient = people.get(rule.to)
    const reason = !recipient
      ? 'Recipient unavailable'
      : !ruleAccountsMatch(rule, sender, recipient)
        ? 'Review accounts'
        : rule.paused
          ? 'Paused'
          : !matchesCompletionTitle(goal, rule.titleContains)
            ? goal
              ? 'Title does not match'
              : 'Waiting for a title'
            : ''
    return { rule, recipient, reason }
  })
}

export function useTaskUpdateChoice(
  p: MissionProject,
  snapshot: Snapshot | undefined,
  sender: Worker | undefined,
  task: Task | undefined,
  direct: boolean,
  choice: UpdateChoice | undefined,
) {
  const people = useMemo(() => updateRecipients(p, snapshot), [p.workers, snapshot])
  const stale = !!p.activityStale || !!p.storageHold || (!!snapshot && unique(snapshot.projects, p.id) !== p)
  const eligible = !!sender && people.get(sender.id) === sender
  const editable =
    direct &&
    eligible &&
    (!task ||
      (!!task.assignmentVersion &&
        !task.mission &&
        !task.handoff &&
        !task.parent &&
        !task.proposal &&
        !task.planOnly &&
        !p.missions?.some((m) => m.steps?.some((s) => s.task === task.id))))
  const once = choice?.mode === 'once' ? choice : undefined
  const recipient = once && people.get(once.to)
  const [lost, markLost] = useState<Once['endpoints']>()
  const current =
    once &&
    once.endpoints !== lost &&
    eligible &&
    sender &&
    recipient &&
    recipient !== sender &&
    once.from === sender.id &&
    JSON.stringify(address(sender, recipient).endpoints) === JSON.stringify(once.endpoints)
      ? recipient
      : undefined
  // A later refresh or editing just the note cannot authorize a recipient
  // that disappeared. An explicit new selection supplies fresh endpoints.
  if (once && !current && once.endpoints !== lost) markLost(once.endpoints)
  const blocked =
    direct && !!(choice || task?.completionUpdate) && (!editable || stale || (!!once && !current))
  const fields = editable && (choice || task?.completionUpdate) ? { completionUpdate: choice ?? null } : {}
  return { people, stale, eligible, editable, blocked, current, choice, fields }
}
