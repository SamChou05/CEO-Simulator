import { useLayoutEffect, useRef, useState } from 'react'
import { digest } from './digest'
import { taskEdit, taskHold } from './firstAssignmentTask'
import { turnAccounts } from './TurnSettings'
import type { Scope } from './details/context'
import type { Worker } from './types'
import { type SavedDraft, taskReceipt } from './useTaskDraft'

// A task made from the first prompt can be reopened after a process exit.
// Save the request identity before sending. Never persist a replayable command.
export function useFirstTaskSubmission(
  scope: Scope,
  draft: SavedDraft,
  owner: Worker | undefined,
  otherwiseBlocked: boolean,
) {
  const first = draft.handoff
  const [working, work] = useState(false)
  const [error, fail] = useState('')
  const locked = useRef(false)
  const ready = useRef<SavedDraft>(undefined)
  const mounted = useRef(false)
  const foreground = useRef(false)
  const receipt = first?.edit?.receipt
  const hold = first && taskHold(first, scope.p, owner, turnAccounts(scope.snapshot), scope.snapshot)
  const [referenceReviewed, reviewReference] = useState(false)
  const missingReference = !!first?.source.task?.omittedReference && !referenceReviewed && !draft.evidence
  const blocked = !!hold || missingReference

  useLayoutEffect(() => {
    mounted.current = true
    foreground.current = scope.foreground !== false
    ready.current = blocked || otherwiseBlocked || scope.foreground === false ? undefined : draft
    return () => {
      mounted.current = false
      ready.current = undefined
    }
  })

  async function send(request: Record<string, unknown>, done: () => void) {
    if (!first || locked.current || ready.current !== draft || !first.current()) return
    locked.current = true
    work(true)
    fail('')
    const edit = taskEdit(draft)
    const key = receipt?.key ?? String(request.key)
    try {
      const signature = await digest(JSON.stringify({ ...request, key }))
      if (receipt && receipt.signature !== signature) {
        fail('This task no longer matches the unconfirmed request. Check Tasks before discarding the draft.')
        return
      }
      if (ready.current !== draft || !first.current()) return
      const pending = { ...edit, receipt: { key, signature } }
      if (!(await first.save(pending))) return
      if (ready.current !== draft || !first.current()) {
        if (!receipt && first.current()) await first.save(edit)
        return
      }
      const accepted = taskReceipt(scope.parentPanel, scope.panel)
      let result
      try {
        result = await scope.act('task', { ...request, key })
      } catch (error) {
        if (!receipt && (error as { rejected?: boolean })?.rejected && first.current()) await first.save(edit)
        return
      }
      if (result !== key) return
      accepted?.()
      first.created()
      if (mounted.current) {
        if (foreground.current) done()
        else scope.retire?.()
      }
    } catch {
      fail('Could not verify this task. Check Tasks before trying again.')
    } finally {
      locked.current = false
      work(false)
    }
  }
  return {
    first,
    hold,
    receipt,
    blocked,
    working,
    error,
    send,
    missingReference,
    reviewReference,
    retrySave: () => first?.save(first.edit ?? taskEdit(draft)),
  }
}
