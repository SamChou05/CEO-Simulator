import { useLayoutEffect, useReducer, useRef } from 'react'
import { matchesDefaults } from '../server/project-defaults.mjs'
import { newIntentKey } from './useIntentKey'
import type { Action, FirstLaunch, Panel, Project } from './types'
import type { MissionProject } from './missions/plan'
import { FirstCopies, uncertain, type Draft } from './firstAssignmentRecovery'
import { protectWork } from './protectWork'
export type { FirstMode } from './firstAssignmentRecovery'

type Handoff = { attempts: Map<string, string>; plans: Map<string, string>; pending?: FirstLaunch }

const slot = (p: Project) => 'relay:first-task:' + JSON.stringify([p.id, p.cwd])
export function useFirstAssignment(p: Project | undefined, foreground: boolean, open: (id: string) => void) {
  const cache = useRef(new Map<string, Draft | undefined>()).current
  const sessions = useRef(new WeakMap<Draft, Handoff>()).current
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  const input = useRef<HTMLTextAreaElement>(null)
  const focusProject = useRef<string>(undefined)
  const follow = useRef<string>(undefined)
  const id = p && !p.demo && p.cwd ? slot(p) : ''
  const stores = useRef(new Map<string, FirstCopies>()).current
  if (id && !cache.has(id)) {
    const store = new FirstCopies(id, refresh)
    stores.set(id, store)
    cache.set(id, store.recover())
  }
  const copies = stores.get(id)
  useLayoutEffect(
    () =>
      copies?.watch((saved) => {
        cache.set(id, copies.select(saved))
      }),
    [copies],
  )
  const unsaved = Array.from(stores.values()).some(
    (store) => store.saving || (store.failed && !!cache.get(store.slot)),
  )
  useLayoutEffect(() => {
    const guard = protectWork()
    guard(unsaved)
    return () => guard(false)
  }, [unsaved])
  const draft = cache.get(id)
  const session = draft && sessions.get(draft)
  const pending = session?.pending
  const eligible = !!id && !!p && !pending && !p.isolated && !p.workers.length && !p.tasks.length

  // Focus the first prompt only after the user explicitly opens a repository
  // with a keyboard or mouse. Preserve focus during project and view changes.
  useLayoutEffect(() => {
    if (focusProject.current && foreground && eligible && p?.id === focusProject.current)
      input.current?.focus()
    focusProject.current = undefined
  })

  function update(next?: Draft) {
    if (next?.status !== 'saved' && !(next?.key && cache.get(id)?.key === next.key)) copies?.save(next)
    cache.set(id, next)
    refresh()
  }

  // Closing the editor doesn't cancel a launch. The next server snapshot
  // can confirm its exact run even if the original response was lost.
  useLayoutEffect(() => {
    if (!pending || !p || p.activityStale || cache.get(id) !== draft) return
    if ((p as MissionProject).missions?.filter((m) => m.id === pending.id).length === 1) update()
  }, [pending, id, draft, p])

  // The server's assignment ID is the request key. Either the event stream
  // or the read following POST can confirm delivery first. Only navigate
  // while still looking at the same project, with no other panel open.
  useLayoutEffect(() => {
    if (!foreground || !id || follow.current !== draft?.key) follow.current = undefined
    if (!p || !draft?.key || p.activityStale) return
    const tasks = p.tasks.filter((t) => t.id === draft.key)
    if (tasks.length !== 1 || (draft.worker && tasks[0].worker !== draft.worker)) return
    const owners = p.workers.filter((w) => w.id === tasks[0].worker)
    if (owners.length !== 1) return
    const shouldOpen = follow.current === draft.key && !owners[0].archived
    follow.current = undefined
    update()
    if (shouldOpen) open(owners[0].id)
  }, [id, draft, foreground, p])

  function choose(copyId: string) {
    if (!copies || pending || draft?.key || cache.get(id) !== draft) return
    const selected = copies.select(copyId)
    if (selected) cache.set(id, selected)
    refresh()
  }

  function retrySave() {
    if (cache.get(id) !== draft) return
    copies?.save(draft)
    refresh()
  }

  async function submit(act: Action, target: Draft['target'], stillValid: () => boolean) {
    if (
      !p ||
      !draft?.text.trim() ||
      cache.get(id) !== draft ||
      !eligible ||
      p.activityStale ||
      p.storageHold ||
      !matchesDefaults(p, draft.expectedDefaults) ||
      draft.status === 'sending' ||
      draft.status === 'saved' ||
      !copies ||
      copies.failed ||
      copies.stale
    )
      return
    const request = {
      key: draft.key || newIntentKey(),
      text: draft.text,
      expectedDefaults: draft.expectedDefaults,
      ...(draft.mode ? { mode: draft.mode } : draft.review !== undefined && { review: draft.review }),
      ...(draft.expected?.trim() && { expected: draft.expected.trim() }),
    }
    const pending: Draft = { ...request, status: 'sending', target }
    cache.set(id, pending)
    const claim = copies.save(pending, draft)
    refresh()
    await claim
    if (cache.get(id) !== pending) return
    if (copies.failed || copies.stale) {
      cache.set(id, draft)
      refresh()
      return
    }
    if (!stillValid()) {
      update(draft)
      return
    }
    follow.current = request.key
    try {
      const result = await act('startFirstTask', request)
      if (cache.get(id) !== pending) return
      if (result?.task !== request.key || !result.worker) throw new Error(uncertain)
      update({ ...pending, status: 'saved', worker: result.worker })
    } catch (error) {
      if (cache.get(id) !== pending) return
      if ((error as { rejected?: boolean }).rejected) {
        update({
          text: request.text,
          expectedDefaults: request.expectedDefaults,
          target: draft.target,
          mode: draft.mode,
          review: draft.review,
          expected: request.expected,
          error: (error as Error).message,
        })
      } else update({ ...pending, status: 'retry', error: uncertain })
    }
  }

  // Only unsubmitted text can become an ordinary task. Keep request identities
  // across closing and reopening the same prompt during a slow response.
  function taskDraft(): Panel['firstDraft'] {
    if (!p?.cwd || !draft || draft.key || cache.get(id) !== draft || copies?.stale || copies?.failed) return
    const state: Handoff = session ?? sessions.get(draft) ?? { attempts: new Map(), plans: new Map() }
    if (state.pending?.status === 'sending') return
    sessions.set(draft, state)
    return {
      cwd: p.cwd,
      title: draft.text,
      expected: draft.expected ?? '',
      review: draft.review ?? draft.expectedDefaults.defaultReview,
      attempts: state.attempts,
      plans: state.plans,
      retry: state.pending?.request,
      current: () => cache.get(id) === draft && !copies?.stale && state.pending?.status !== 'sending',
      markLaunch(next) {
        state.pending = next
        if (cache.get(id) === draft) refresh()
      },
      created() {
        if (cache.get(id) === draft) update()
      },
    }
  }

  return {
    draft,
    eligible,
    copies,
    choose,
    retrySave,
    update,
    submit,
    input,
    focusProject,
    taskDraft,
    launching: pending?.status === 'sending',
    pending,
    attempted: !!session?.attempts.size,
  }
}
