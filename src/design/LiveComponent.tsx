import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ComponentView, type ViewNode } from './ComponentView'
import { PermissionDialog, type PermissionReview } from './PermissionDialog'
import {
  changesRosterOrQueue,
  denied,
  operationLabels,
  perform,
  reviewOrigin,
  reviewTarget,
} from './componentActions'
import type { Operation } from '../../server/component-contract.mjs'
import { componentHost, stateKey, type ComponentSource, type ComponentEvent } from './componentData'
import { evaluate } from './evaluate'
import { createComponentRuntime } from './runtime'
import type { useDesign } from './WorkspaceDesign'
import type { Project } from '../types'

type Props = {
  component: ComponentSource
  project?: Project
  context: NonNullable<ReturnType<typeof useDesign>>
}

export default function LiveComponent({ component, project, context }: Props) {
  const space = context.space
  const host = useMemo(() => componentHost(project, space), [project, space])
  const key = stateKey(host.key, component.id)
  // API arguments can be assembled from earlier form inputs. Keep the
  // entire guest session in memory, including edits before the first call.
  const hasApis = !!component.apis?.length
  const saved = hasApis ? '{}' : (context.data[key] ?? '{}')
  const { source, name } = component
  const [view, show] = useState<ViewNode>()
  const [error, fail] = useState('')
  const [pending, setPending] = useState(false)
  const [attempt, retry] = useState(0)
  const [review, reviewing] = useState<PermissionReview>()
  const [receipt, record] = useState('')
  const [privateSession, setPrivateSession] = useState(false)
  const permissions = JSON.stringify([component.permissions, component.apis])
  const active = useRef<
    | {
        update: (input: string, state: string) => void
        event: (event: ComponentEvent, trigger?: HTMLButtonElement) => void
      }
    | undefined
  >(undefined)
  const latest = useRef({ project, context })
  const input = useMemo(() => JSON.stringify(host.data), [host.data])
  useLayoutEffect(() => {
    latest.current = { project, context }
  })
  useLayoutEffect(() => {
    const instance = Symbol()
    const runtime = createComponentRuntime()
    let snapshot = input
    let data = JSON.parse(input)
    let state = saved,
      stored = saved
    let busy = false,
      refresh = true,
      closed = false
    const events: { event: ComponentEvent; trigger?: HTMLButtonElement }[] = []
    const session = new AbortController()
    let deciding = false
    let privateData = hasApis
    const report = context.report
    let timer: ReturnType<typeof setInterval> | undefined

    function stop() {
      closed = true
      session.abort()
      runtime.dispose()
      events.length = 0
      clearInterval(timer)
    }
    function fault(error: unknown) {
      stop()
      report(instance, 'error')
      reviewing(undefined)
      fail(error instanceof Error ? error.message : 'Component failed.')
      setPending(false)
    }
    async function authorize(operation: Operation, trigger: HTMLButtonElement | undefined, expected: string) {
      if (latest.current.context.preview) return denied('Keep this design to request access.')
      const visible = () =>
        trigger?.isConnected &&
        trigger.getClientRects().length &&
        !trigger.closest('[inert]') &&
        !document.hidden
      if (!visible() || document.querySelector('dialog[open]'))
        return denied('Click the component button again to request access.')
      const { signal } = session
      const leave = denied('The reviewed target changed. Request access again.')
      let repo: string | undefined
      if (operation.kind === 'githubIssues') {
        const p = latest.current.project
        if (!p || p.demo || p.activityStale || p.storageHold)
          return denied('GitHub is unavailable in this project.')
        record('Checking GitHub origin…')
        repo = await reviewOrigin(p.id, signal)
        if (signal.aborted || !visible() || document.querySelector('dialog[open]') || stored !== expected)
          return leave
        if (!repo) return denied('Could not verify this checkout’s GitHub origin.')
      }
      const resolveTarget = () =>
        reviewTarget(
          operation,
          latest.current.project,
          component,
          latest.current.context.accounts,
          repo,
          latest.current.context.space,
          latest.current.context.spaceName,
        )
      const target = resolveTarget()
      if (!target)
        return denied(
          operation.kind === 'api'
            ? 'This API is unavailable for the current workspace or input.'
            : 'The project or agent is unavailable. Refresh the workspace and try again.',
        )
      const allowed = await new Promise<boolean>((resolve) => {
        const cancel = () => resolve(false)
        signal.addEventListener('abort', cancel, { once: true })
        let decided = false
        reviewing({
          target,
          name,
          decide: (allow) => {
            if (decided || signal.aborted) return
            decided = true
            signal.removeEventListener('abort', cancel)
            reviewing(undefined)
            resolve(allow)
          },
        })
      })
      if (!allowed || signal.aborted) return denied('Permission denied.')
      if (!visible() || stored !== expected || JSON.stringify(resolveTarget()) !== JSON.stringify(target))
        return leave
      record('Waiting for Relay…')
      const result = await perform(target, signal)
      // A write can finish before the event stream delivers the new owner.
      // Refresh before a result handler can enable a dependent action. A
      // failed refresh never replays or changes an acknowledged write.
      if (!signal.aborted && changesRosterOrQueue(operation)) {
        await latest.current.context.refreshSnapshot()
      }
      return result
    }
    // A single ordered queue per mounted component. Refreshes can collapse
    // into one, but never drop or reorder user input or button presses.
    async function drain() {
      if (closed || busy) return
      busy = true
      try {
        while (!closed && (events.length || refresh)) {
          const queued = events.shift()
          const event = queued?.event ?? null
          refresh = false
          const previous = stored
          let result = await evaluate(runtime, source, data, state, event, {
            button: !!queued?.trigger,
            permissions: component.permissions,
            apis: component.apis,
          })
          if (closed) return
          if (event && result.request) {
            // A one-shot, host-owned permission. Drop any click burst that
            // preceded opening it and never feed a second request back out.
            deciding = true
            events.length = 0
            const operation = result.request
            const response = await authorize(operation, queued?.trigger, previous)
            if (closed) return
            const label = operation.kind === 'api' ? 'API ' + operation.id : operationLabels[operation.kind]
            record(response.ok ? label + ' · Done' : response.error)
            if (response.ok && !changesRosterOrQueue(operation)) {
              // The VM can derive any of its later state from this read.
              // Keep the rest of this instance in memory, including edits.
              privateData = true
              setPrivateSession(true)
            }
            result = await evaluate(runtime, source, data, result.state, { ...event, result: response })
            deciding = false
          }
          if (closed) return
          if (stored !== previous) {
            if (event) throw new Error('This component changed while editing. Retry with the latest state.')
            continue
          }
          state = result.state
          // Persist user actions only. Time and data refreshes can derive a
          // new view without writing on every tick or waking other tabs.
          if (event && !privateData) {
            latest.current.context.commit(key, previous, state)
            stored = state
          }
          if (runtime.timed && timer === undefined) {
            timer = setInterval(() => {
              if (document.hidden) return
              refresh = true
              void drain()
            }, 1000)
          } else if (!runtime.timed && timer !== undefined) {
            clearInterval(timer)
            timer = undefined
          }
          show(result.view)
        }
        if (!closed) {
          setPending(false)
          report(instance)
        }
      } catch (error) {
        if (!closed) fault(error)
      } finally {
        busy = false
      }
    }
    active.current = {
      update(input, saved) {
        if (closed || (snapshot === input && stored === saved)) return
        snapshot = input
        data = JSON.parse(input)
        if (stored !== saved) state = stored = saved
        refresh = true
        void drain()
      },
      event(event, trigger) {
        if (closed || deciding) return
        if (events.length >= 128) return fault(new Error('Too many pending changes. Retry to resume.'))
        report(instance, 'pending')
        setPending(true)
        events.push({ event, trigger })
        void drain()
      },
    }
    fail('')
    reviewing(undefined)
    record('')
    setPrivateSession(false)
    show(undefined)
    report(instance, 'pending')
    void drain()
    return () => {
      stop()
      active.current = undefined
      report(instance)
    }
  }, [
    key,
    source,
    name,
    permissions,
    project?.cwd,
    project?.branch,
    attempt,
    context.report,
    !!context.preview,
  ])
  useLayoutEffect(() => active.current?.update(input, saved), [input, saved])
  return (
    <section className="live-component" aria-label={name}>
      {error ? (
        <div className="extension-error" role="alert">
          <strong>{name}</strong>
          <span>{error}</span>
          <button type="button" className="btn" onClick={() => retry((n) => n + 1)}>
            Retry
          </button>
          {context.run && (
            <button type="button" className="link" onClick={() => context.run?.('workspace')}>
              Workspace settings
            </button>
          )}
        </div>
      ) : view ? (
        <ComponentView
          view={view}
          pending={pending}
          onEvent={(event, trigger) => active.current?.event(event, trigger)}
          onNavigate={context.run}
        />
      ) : (
        <span role="status">Loading {name}…</span>
      )}
      {review && <PermissionDialog review={review} />}
      {receipt && (
        <div className="component-receipt" role="status">
          <strong>Relay</strong>
          {receipt}
        </div>
      )}
      {hasApis ? (
        <small>
          Form data stays in this view. Only approved API calls can save {space ? 'workspace' : 'project'}{' '}
          data.
        </small>
      ) : privateSession ? (
        <small>Private read. Data and edits stay in this view until it closes.</small>
      ) : (
        context.temporary && <small>Saved for this session only.</small>
      )}
    </section>
  )
}
