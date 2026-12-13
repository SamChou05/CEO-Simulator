import { deliveryReport } from '../../server/group-report.mjs'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Action } from '../types'
import { answerScope, groupAnswer, type DecisionGroup } from './decisions.mjs'

export type ActFor = (project: string) => Action
type Payload = NonNullable<ReturnType<typeof groupAnswer>>
export type Result = {
  resolved?: string[]
  remaining: string[]
  error?: string
  receipt?: Payload & { receiptKey: string }
}
type Draft = { answer: string; ids: string[] }
type Saved = { scope: string; draft: Draft; expires: number; timer: number }
type Flight = { scope: string; draft: Draft; report: Promise<Result> }

// Tab memory only. A group title is a lookup key, never proof that the
// original recipients, assignments or live requests are still the same.
const saved = new Map<string, Saved>()
const pending = new Map<string, Flight>()
const lifetime = 30 * 60 * 1000

function forget(key: string) {
  const entry = saved.get(key)
  if (entry) clearTimeout(entry.timer)
  saved.delete(key)
}

function scopeOf(group: DecisionGroup) {
  const review = answerScope(group)
  if (!review) return ''
  const workers = new Map(group.project.workers.map((w) => [w.id, w]))
  const tasks = new Map(group.tasks.map((t) => [t.id, t]))
  if (group.issues.some((i) => workers.get(i.worker)?.run?.finishing)) return ''
  const versions = group.issues.map((issue) => {
    const task = issue.task ? tasks.get(issue.task) : undefined
    return [
      issue.id,
      issue.at,
      workers.get(issue.worker)?.run?.key,
      task?.assignmentVersion,
      task?.attempts?.at(-1)?.id,
    ]
  })
  return review + JSON.stringify(versions)
}

const invalidReport = 'Relay did not return a valid delivery report.'

async function deliver(actFor: ActFor, project: string, payload: Payload): Promise<Result> {
  const { ids, expectedAnswerVersions } = payload
  try {
    const value = await actFor(project)('resolveGroup', payload)
    return deliveryReport(value, ids) ?? { remaining: ids, error: invalidReport }
  } catch (error) {
    const key = error instanceof Error && 'receiptKey' in error && error.receiptKey
    if (typeof key === 'string' && key.trim() && expectedAnswerVersions?.every((v) => v.trim()))
      return { remaining: ids, receipt: { ...payload, receiptKey: key } }
    return { remaining: ids, error: error instanceof Error ? error.message : String(error) }
  }
}

export function useGroupAnswer(original: DecisionGroup, current?: DecisionGroup, actFor?: ActFor) {
  const { project, issues } = original
  const key = JSON.stringify([!!project.demo, original.key])
  const [scope] = useState(() => scopeOf(original))
  const currentScope = useMemo(() => current && scopeOf(current), [current])
  const stale = !actFor || !scope || scope !== currentScope
  const [flight, setFlight] = useState(() => pending.get(key))
  const [result, setResult] = useState<Result>()
  const [checking, setChecking] = useState(false)
  const reading = useRef(false)
  const [initial] = useState(() => {
    const cached = saved.get(key)
    return cached?.scope === scope && cached.expires > Date.now() ? cached.draft : undefined
  })
  const [draft, setDraft] = useState<Draft>(() =>
    flight?.scope === scope
      ? flight.draft
      : (initial ?? {
          ids: issues.length <= 25 ? issues.map((i) => i.id) : [],
          answer: '',
        }),
  )
  const [confirm, setConfirm] = useState(flight?.scope === scope)
  const [remembered, setRemembered] = useState(!!initial)
  const [temporary, setTemporary] = useState(false)
  const selected = useMemo(() => issues.filter((i) => draft.ids.includes(i.id)), [issues, draft.ids])
  const valid = !stale && !flight && selected.length >= 2 && selected.length <= 25 && !!draft.answer.trim()

  useEffect(() => {
    const entry = saved.get(key)
    if (entry && (entry.scope !== currentScope || entry.expires <= Date.now())) forget(key)
  }, [key, currentScope])

  // Closing the panel cannot cancel a dispatch. A return to this exact
  // review while it is pending observes the same receipt, never a retry.
  useEffect(() => {
    if (!flight) return
    let active = true
    void flight.report.then((report) => {
      if (!active) return
      if (flight.scope === scope) setResult(report)
      setFlight(undefined)
    })
    return () => {
      active = false
    }
  }, [flight, scope])

  function edit(next: Draft) {
    if (stale || flight || confirm) return
    setDraft(next)
    forget(key)
    const oversized = next.answer.length > 16_384 || scope.length > 512_000
    setTemporary(oversized)
    setRemembered(!oversized)
    if (oversized) return
    if (saved.size >= 20) forget(saved.keys().next().value!)
    saved.set(key, {
      scope,
      draft: next,
      expires: Date.now() + lifetime,
      timer: window.setTimeout(() => forget(key), lifetime),
    })
  }

  function discard() {
    if (saved.get(key)?.scope === scope) forget(key)
  }

  function send() {
    if (!valid || !confirm || !actFor || result || pending.has(key)) return
    // Dispatch in the order displayed, including after deselect/reselect.
    if (!current || scopeOf(current) !== scope) return
    const ids = selected.map((i) => i.id)
    const payload = groupAnswer(current, answerScope(original), ids, draft.answer)
    if (!payload) return
    discard()
    const report = deliver(actFor, project.id, payload)
    const request = { scope, draft, report }
    pending.set(key, request)
    setFlight(request)
    void report.then(() => pending.delete(key))
  }

  // Read the exact submitted request even if SSE has closed, reordered or
  // replaced the questions. Unknown delivery never authorizes a retry.
  async function checkSaved() {
    if (!actFor || !result?.receipt || reading.current) return
    reading.current = true
    setChecking(true)
    try {
      const value = await actFor(project.id)('readGroupAnswer', result.receipt)
      const error =
        value === null ? 'No saved report found. Some answers may have reached agents.' : invalidReport
      setResult(deliveryReport(value, result.receipt.ids) ?? { ...result, error })
    } catch {
      setResult({ ...result, error: 'Couldn’t check saved answers. Try checking again.' })
    } finally {
      reading.current = false
      setChecking(false)
    }
  }

  return {
    ...draft,
    checking,
    checkSaved: actFor && result?.receipt ? checkSaved : undefined,
    selected,
    stale,
    valid,
    confirm,
    setConfirm,
    sending: !!flight,
    result,
    send,
    discard,
    remembered,
    temporary,
    setAnswer: (answer: string) => edit({ ...draft, answer }),
    setIds: (ids: string[]) => edit({ ...draft, ids }),
  }
}
