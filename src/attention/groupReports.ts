import { useEffect, useState, useSyncExternalStore } from 'react'
import { deliveryReport } from '../../server/group-report.mjs'
import type { Issue, Project } from '../types'
import { recipientName } from './GroupRecipients'
import type { ActFor, Result } from './useGroupAnswer'

type Receipt = NonNullable<Result['receipt']>
export type GroupReport = {
  id: number
  project: string
  cwd: Project['cwd']
  payload: Pick<Receipt, 'answer' | 'ids' | 'title'>
  result: Result
  names: string[]
}

// Tab memory only. Keep the exact read request and original labels, never a
// whole project or a link to a question that may have since been replaced.
let serial = 0
let reports: GroupReport[] = []
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(next: GroupReport[]) {
  reports = next
  for (const listener of listeners) listener()
}

export function keepReport(
  project: Project,
  issues: Issue[],
  payload: GroupReport['payload'],
  result: Result,
) {
  if (project.demo || (!result.receipt && !result.resolved) || !result.remaining.length) return
  const report = {
    id: ++serial,
    project: project.id,
    cwd: project.cwd,
    payload,
    result,
    names: issues.map((issue) => recipientName(project, issue)),
  }
  if (JSON.stringify(report).length <= 512_000) publish([report, ...reports.slice(0, 19)])
}

export function dismissReport(result: Result) {
  const next = reports.filter((entry) =>
    result.receipt ? entry.result.receipt !== result.receipt : entry.result !== result,
  )
  if (next.length !== reports.length) publish(next)
}

export function useGroupReports(project?: Project) {
  const all = useSyncExternalStore(subscribe, () => reports)
  return project && !project.demo
    ? all.filter((entry) => entry.project === project.id && entry.cwd === project.cwd)
    : []
}

// Closing the panel during a read should neither cancel it nor start a new one.
const reads = new WeakMap<Receipt, Promise<Result>>()
export const invalidReport = 'Relay did not return a valid delivery report.'

async function readReport(actFor: ActFor, project: string, receipt: Receipt): Promise<Result> {
  const unknown = { remaining: receipt.ids, receipt }
  try {
    const value = await actFor(project)('readGroupAnswer', receipt)
    const error =
      value === null ? 'No saved report found. Some answers may have reached agents.' : invalidReport
    return deliveryReport(value, receipt.ids) ?? { ...unknown, error }
  } catch {
    return { ...unknown, error: 'Couldn’t check saved answers. Try checking again.' }
  }
}

export function useDelivery(initial: Result, project: string, actFor?: ActFor) {
  const [result, setResult] = useState(initial)
  const { receipt } = result
  const [read, setRead] = useState(() => receipt && reads.get(receipt))

  useEffect(() => {
    if (!read) return
    let active = true
    void read.then((next) => {
      if (!active) return
      setResult(next)
      setRead(undefined)
    })
    return () => {
      active = false
    }
  }, [read])

  function check() {
    if (!actFor || !receipt || read || reads.has(receipt)) return
    const job = readReport(actFor, project, receipt)
    reads.set(receipt, job)
    setRead(job)
    void job.then((next) => {
      reads.delete(receipt)
      // A partial report may arrive while its panel is closed. Preserve
      // the original labels and the exact subset until the operator is done.
      if (!next.receipt)
        publish(
          reports.flatMap((entry) => {
            if (entry.result.receipt !== receipt) return [entry]
            return next.remaining.length ? [{ ...entry, result: next }] : []
          }),
        )
    })
  }
  return { result, checking: !!read, checkSaved: receipt && actFor ? check : undefined }
}
