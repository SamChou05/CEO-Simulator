import { reviewTrace, tracePaneUndo } from '../memory/reviewTrace'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { completed } from '../memory/completed'
import { RotateCcw } from 'lucide-react'
import SpaceMenu from './SpaceMenu'
import type { CustomSpace, Destination } from '../desks/types'
import type { Account, Snapshot } from '../types'
import { applyReview, loadReviewSources, undoDetails, undoReview } from './contents'
import { applyCommand, loadLayout, panes, saveLayout } from './layout'
import type { Command, Content, Edit, Layout, Project, Tab } from './model'
import PaneFrame from './PaneFrame'
import Arrangements from './Arrangements'
import { protectWork } from '../protectWork'
import PaneReview from './PaneReview'
import { revealTool } from './toolSources'
import type { Passage } from './CitationLinks'
import { revealDocument } from './revealDocument'
import Tool from './Tool'
import { cancelParkedChats } from './chatJobs'
import { usePaneContents } from './usePaneContents'
import './shell.css'

type Props = {
  space: Destination
  accounts?: Account[]
  exit: () => void
  navigate: (space: Destination) => void
  detached?: string
  refreshSnapshot?: () => Promise<boolean>
  customSpaces?: CustomSpace[]
  switchSpace?: (space: Destination) => void
}

function windowHandler(action: 'openPane' | 'closePane') {
  return (
    window as Window & {
      webkit?: {
        messageHandlers?: Partial<
          Record<'openPane' | 'closePane', { postMessage: (request: { space: string; tab: string }) => void }>
        >
      }
    }
  ).webkit?.messageHandlers?.[action]
}
function openWindow(space: string, tab: Tab) {
  const bridge = windowHandler('openPane')
  if (bridge) bridge.postMessage({ space, tab: tab.id })
  else window.open('#pane/' + space + '/' + tab.id, '_blank', 'noopener')
}

function showQuote(tab: string, { text, start, end, message, snapshot }: Passage) {
  if (snapshot) return revealTool(tab, snapshot, start, end)
  const host = document.querySelector('[data-tool-slot="' + tab + '"]')
  if (message === undefined) {
    const editor = host?.querySelector('textarea[aria-label="Document text"]')
    // Textareas normalize CRLF to LF when assigning a saved document.
    const normalized = (value: string) => value.replace(/\r\n?/g, '\n')
    if (!(editor instanceof HTMLTextAreaElement) || editor.value !== normalized(text)) return false
    revealDocument(editor, normalized(text.slice(0, start)).length, normalized(text.slice(0, end)).length)
    return true
  }
  const paragraph = host?.querySelectorAll('.pane-tool-transcript li p')[message]
  const node = paragraph?.firstChild
  if (!paragraph || !node || node.nodeType !== Node.TEXT_NODE || node.textContent !== text) return false
  const range = new Range()
  range.setStart(node, start)
  range.setEnd(node, end)
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(range)
  const transcript = paragraph.closest('.pane-tool-transcript')
  paragraph.scrollIntoView({ block: 'nearest' })
  if (transcript)
    transcript.scrollTop +=
      range.getBoundingClientRect().top - transcript.getBoundingClientRect().top - transcript.clientHeight / 2
  return true
}

function Recovery({
  copies,
  discard,
  keep,
  close,
}: {
  copies: (ReturnType<typeof usePaneContents>['copies'][number] & { title: string; canKeep: boolean })[]
  discard: ReturnType<typeof usePaneContents>['discard']
  keep: (key: string) => Promise<void>
  close: () => void
}) {
  const box = useRef<HTMLDialogElement>(null)
  const [problem, report] = useState('')
  const [busy, saving] = useState(false)
  const done = useRef<HTMLButtonElement>(null)
  // A peer can replace the whole list by switching projects, or remove
  // one row under the pointer. Never put a different action in its place.
  const [keys] = useState(() => copies.map((copy) => copy.key))
  const changed = keys.some((key) => !copies.some((copy) => copy.key === key))
  const feedback = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (problem) feedback.current?.focus()
  }, [problem, busy])
  async function act(key: string, restore: boolean) {
    if (busy || changed) return
    saving(true)
    report('')
    try {
      if (restore) await keep(key)
      else {
        const message = await discard(key)
        if (message) report(message)
        else done.current?.focus()
      }
    } catch (error) {
      report(reason(error))
    } finally {
      saving(false)
    }
  }
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      className="pane-recovery"
      aria-label="Pane recovery"
      ref={box}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <h2>Pane recovery</h2>
      <p>
        {copies.some((copy) => copy.canKeep)
          ? 'Keep a separate tab in the project to continue editing. The original tab stays unchanged.'
          : 'Copy any text you need before discarding a draft. Open Recovery in the main project window to keep a separate tab.'}
      </p>
      {keys.map((key) => {
        const copy = copies.find((item) => item.key === key)
        if (!copy)
          return (
            <section key={key}>
              <p role="status">This copy is no longer in this list.</p>
            </section>
          )
        const { content, title, canKeep } = copy
        return (
          <section key={key}>
            <h3>{title}</h3>
            <textarea
              aria-label="Local copy"
              readOnly
              rows={7}
              value={[...content.messages.map((m) => m.text), content.url, content.text]
                .filter(Boolean)
                .join('\n\n')}
            />
            {!changed && (
              <div>
                {canKeep && (
                  <button className="btn primary" disabled={busy} onClick={() => void act(key, true)}>
                    Keep as new tab
                  </button>
                )}
                <button className="btn" disabled={busy} onClick={() => void act(key, false)}>
                  Discard local copy
                </button>
              </div>
            )}
          </section>
        )
      })}
      {changed && copies.length > 0 && (
        <p role="status">The list changed. Reopen Recovery to review the remaining copies.</p>
      )}
      {problem && (
        <p role="alert" ref={feedback} tabIndex={-1}>
          {problem}
        </p>
      )}
      <button
        className="btn"
        ref={done}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) close()
        }}
      >
        Done
      </button>
    </dialog>
  )
}

const reason = (error: unknown) => (error instanceof Error ? error.message : 'Could not save this change.')
export default function Shell({
  space,
  accounts,
  exit,
  navigate,
  detached,
  customSpaces,
  refreshSnapshot,
  switchSpace,
}: Props) {
  const session = usePaneContents(space)
  const [layout, display] = useState<Layout>()
  const current = useRef<Layout | undefined>(undefined)
  const [undo, setUndo] = useState<Awaited<ReturnType<typeof undoDetails>>>()
  // A second window can switch the workspace's active project. Keep an open
  // request attached to its original project until the author closes it.
  const [review, setReview] = useState<{ project: string; suspended: boolean; initialPrompt?: string }>()
  // Select the passage after the modal closes but before the user can
  // edit it. A later animation frame could steal focus or reopen a review.
  const citation = useRef<{ tab: string; passage: Passage }>(undefined)
  useLayoutEffect(() => {
    const source = citation.current
    citation.current = undefined
    if (review?.suspended && source && !showQuote(source.tab, source.passage)) {
      setReview({ ...review, suspended: false })
      void session.refresh()
    }
  }, [review, session.refresh])
  const [recovery, showRecovery] = useState(false)
  const [error, fail] = useState('')
  const [waitingForSave, waitForSave] = useState(false)
  const [working, work] = useState(false)
  const channel = useRef<BroadcastChannel | undefined>(undefined)
  const [pending, setPending] = useState(0)
  const chain = useRef(Promise.resolve())
  const applying = useRef(false)
  const expected = useRef<Content[]>([])

  const accept = useCallback((next: Layout) => {
    if (current.current && current.current.revision >= next.revision) return
    setReview((open) =>
      open?.suspended && open.project !== next.current ? { ...open, suspended: false } : open,
    )
    current.current = next
    cancelParkedChats(next)
    display(next)
  }, [])
  const refresh = useCallback(async () => {
    try {
      accept(await loadLayout(space))
    } catch (error) {
      fail(reason(error))
    }
  }, [space, accept])
  useEffect(() => {
    function changed() {
      void refresh()
      void session.refresh()
    }
    try {
      channel.current = new BroadcastChannel('relay:pane-layout:' + space)
      channel.current.onmessage = changed
    } catch {}
    window.addEventListener('focus', changed)
    void refresh()
    return () => {
      channel.current?.close()
      channel.current = undefined
      window.removeEventListener('focus', changed)
    }
  }, [space, refresh, session.refresh])
  useEffect(() => {
    if (!layout || detached || session.dirty) return
    let active = true
    void undoDetails(space)
      .then((value) => {
        if (active) setUndo(value)
      })
      .catch(() => {
        if (active) setUndo(undefined)
      })
    return () => {
      active = false
    }
  }, [space, layout, session.contents, session.dirty, detached])

  function saved(next: Layout) {
    accept(next)
    channel.current?.postMessage(next.revision)
  }
  const dispatch = useCallback(
    (command: Command, onSaved?: (result: Layout) => void) => {
      if (applying.current || detached) return
      const owner = current.current?.current
      const protect = protectWork()
      protect(true)
      setPending((count) => count + 1)
      chain.current = chain.current
        .then(async () => {
          const base = current.current
          if (!base || base.current !== owner) return
          const next = applyCommand(base, command)
          if (next === base) {
            if (['project', 'rename', 'split', 'add'].includes(command.type))
              fail('This change could not be saved. Check the name or number of panes and tabs.')
            return
          }
          const result = await saveLayout(base, next)
          onSaved?.(result)
          accept(result)
          channel.current?.postMessage(result.revision)
        })
        .catch(async (cause) => {
          fail(reason(cause))
          await refresh()
        })
        .finally(() => {
          protect(false)
          setPending((count) => count - 1)
        })
    },
    [accept, refresh, detached],
  )
  useEffect(() => {
    if (detached) return
    const host = document.querySelector('[data-workspace-host]')
    function focusWorkspace() {
      const base = current.current
      const owner = base?.projects.find((p) => p.id === base.current)
      if (!owner) return
      const pane = panes(owner.root).find((p) =>
        p.tabs.some((t) => t.kind === 'workspace' && t.id === p.active),
      )
      if (pane && owner.focus !== pane.id) dispatch({ type: 'focus', pane: pane.id })
    }
    host?.addEventListener('pointerdown', focusWorkspace, true)
    host?.addEventListener('focusin', focusWorkspace)
    return () => {
      host?.removeEventListener('pointerdown', focusWorkspace, true)
      host?.removeEventListener('focusin', focusWorkspace)
    }
  }, [dispatch, detached])

  async function checkSources(
    ids: string[],
    matches: (project: Project, rows: Record<string, Content>) => boolean,
    signal: AbortSignal,
  ) {
    await chain.current
    if (signal.aborted) return false
    const { layout: fresh, rows } = await loadReviewSources(space, ids)
    if (signal.aborted) return false
    const active = fresh.projects.find((p) => p.id === fresh.current)!
    accept(fresh)
    if (!session.settled() || !matches(active, rows)) {
      await session.refresh()
      return false
    }
    // Revision zero means the selected tab had never been saved. Its first
    // save must also invalidate this review if we miss the notification.
    expected.current = Object.values(rows)
    return true
  }
  // PaneReview closes its own successful approval. Undo and layout restore
  // can run while a different review is paused on a citation.
  async function commit(
    changes?: { commands: Command[]; edits: Edit[]; traceId?: string } | { restore: Layout },
  ) {
    if (applying.current || !layout) throw Error('A change is in progress.')
    const protect = protectWork()
    protect(true)
    applying.current = true
    work(true)
    try {
      await chain.current
      if (!session.settled() || current.current !== layout)
        throw Error('Wait for pane changes to save and review again.')
      const next = changes
        ? 'restore' in changes
          ? await saveLayout(layout, changes.restore)
          : await applyReview(layout, changes.commands, changes.edits, expected.current)
        : await undoReview(layout)
      saved(next)
      if (changes && 'edits' in changes && changes.traceId && next.revision !== layout.revision) {
        reviewTrace(
          space,
          changes.traceId,
          'applied',
          changes.edits.length + changes.commands.length,
          next.revision,
          layout.current,
        )
      } else if (!changes && undo && undo.revision === layout.revision) {
        tracePaneUndo(space, layout.current, undo.appliedRevision, !!undo.partial)
      }
      if (changes && 'edits' in changes && next.revision !== layout.revision)
        void completed(
          space,
          'pane',
          next.revision,
          changes.edits.length ? ['compare', 'review', 'revise', 'save'] : ['review', 'group', 'save'],
        )
      await session.refresh()
      fail('')
    } catch (cause) {
      await Promise.all([refresh(), session.refresh()])
      throw cause
    } finally {
      protect(false)
      applying.current = false
      work(false)
    }
  }
  const settled = session.settled()
  useEffect(() => {
    if (settled) waitForSave(false)
  }, [settled])
  const status =
    session.failure ||
    error ||
    (waitingForSave && !settled ? 'Save or recover your edits before sharing panes.' : '')
  const recovered = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (recovery || !recovered.current) return
    const id = recovered.current
    recovered.current = undefined
    // Tool portals mount on their second layout pass. Focus before the
    // next keystroke, and only if this tab is still visible.
    queueMicrotask(() => {
      const slot = document.querySelector('[data-tool-slot="' + id + '"]')
      const editor = slot?.querySelector('textarea')
      if (editor) {
        editor.setSelectionRange(editor.value.length, editor.value.length)
        editor.focus()
      } else if (slot) document.getElementById('pane-tab-' + id)?.focus()
    })
  }, [recovery])
  async function keepCopy(key: string) {
    if (applying.current || !layout)
      throw Error('Open this project in the main window to keep a separate tab.')
    const protect = protectWork()
    protect(true)
    applying.current = true
    work(true)
    try {
      await chain.current
      if (current.current !== layout) throw Error('The layout changed. Check Recovery again.')
      const next = await session.recover(key, layout)
      saved(next)
      const owner = next.projects.find((p) => p.id === next.current)!
      if (!detached) recovered.current = panes(owner.root).find((p) => p.id === owner.focus)?.active
      showRecovery(false)
      fail('')
    } catch (error) {
      await refresh()
      throw error
    } finally {
      protect(false)
      applying.current = false
      work(false)
    }
  }
  const copies = session.copies.flatMap((copy) => {
    if (!layout || (detached && copy.content.tab !== detached)) return []
    for (const p of layout.projects) {
      const tab = [...panes(p.root).flatMap((pane) => pane.tabs), ...p.parked].find(
        (t) => t.id === copy.content.tab,
      )
      if (tab)
        return detached || layout.current === p.id
          ? [{ ...copy, title: p.name + ' · ' + tab.title, canKeep: layout.current === p.id }]
          : []
    }
    return detached ? [] : [{ ...copy, title: 'Unassigned local draft', canKeep: false }]
  })
  const utilities = (
    <>
      {(session.dirty || pending > 0 || working) && !status && (
        <span className="pane-saving" role="status">
          Saving…
        </span>
      )}
      {layout && !detached && <Arrangements layout={layout} restore={(restore) => commit({ restore })} />}
      {copies.length > 0 && (
        <button className="btn" onClick={() => showRecovery(true)}>
          Recovery ({copies.length})
        </button>
      )}
      {undo && undo.revision === layout?.revision && (
        <button
          className="btn"
          title={undo.label}
          aria-description={undo.label}
          disabled={working || session.dirty}
          onClick={() => void commit().catch((e) => fail(reason(e)))}
        >
          <RotateCcw size={14} />
          {undo.partial ? 'Undo text only' : 'Undo changes'}
        </button>
      )}
      {review?.suspended && (
        <button className="btn primary" onClick={() => setReview({ ...review, suspended: false })}>
          Resume review
        </button>
      )}
    </>
  )
  function render(tab: Tab) {
    if (tab.kind === 'workspace') return <div data-workspace-slot="" />
    return (
      <Tool
        project={
          layout?.projects.find((p) => panes(p.root).some((pane) => pane.tabs.some((t) => t.id === tab.id)))
            ?.id
        }
        space={space}
        tab={tab}
        accounts={accounts}
        navigate={navigate}
        chatStore={session.chatStore}
        usePanes={
          detached || review
            ? undefined
            : (initialPrompt) => {
                if (project && current.current?.current === project.id)
                  setReview({ project: project.id, suspended: false, initialPrompt })
              }
        }
        content={session.contents[tab.id] ?? { tab: tab.id, revision: 0, text: '', url: '', messages: [] }}
        change={(patch, expected) => session.change(tab.id, patch, expected)}
      />
    )
  }
  const project = layout?.projects.find((p) => p.id === layout.current)
  const reviewed = layout?.projects.find((p) => p.id === review?.project)
  const target =
    detached &&
    layout?.projects
      .flatMap((p) => panes(p.root).flatMap((pane) => pane.tabs))
      .find((t) => t.id === detached && t.kind !== 'workspace')
  return (
    <div className="pane-shell" onKeyDown={(event) => event.stopPropagation()}>
      {status && (
        <div className="pane-alert" role="alert">
          {status}
          <button
            className="btn"
            onClick={() => {
              fail('')
              void refresh()
              session.retry()
            }}
          >
            Retry
          </button>
        </div>
      )}
      {recovery && (
        <Recovery
          keep={keepCopy}
          discard={session.discard}
          copies={copies}
          close={() => showRecovery(false)}
        />
      )}
      {!layout || !project || !session.ready ? (
        <div className="pane-opening">
          <p>{!status && 'Opening panes…'}</p>
          <button className="btn" onClick={exit}>
            Return to workspace
          </button>
        </div>
      ) : detached ? (
        <div className="pane-detached">
          <header>
            <strong>{target ? target.title : 'Tab closed'}</strong>
            {utilities}
            <button className="btn" onClick={exit}>
              Close window
            </button>
          </header>
          {target ? render(target) : <p>Restore this tab in the workspace to keep editing.</p>}
        </div>
      ) : (
        <>
          <PaneFrame
            spaceMenu={
              switchSpace &&
              refreshSnapshot && (
                <SpaceMenu
                  active={space}
                  select={switchSpace}
                  customSpaces={customSpaces}
                  refreshSnapshot={refreshSnapshot}
                />
              )
            }
            layout={layout}
            dispatch={dispatch}
            render={render}
            exit={exit}
            popout={(tab) => openWindow(space, tab)}
            utilities={utilities}
            review={() => {
              if (!session.settled()) waitForSave(true)
              else setReview({ project: project.id, suspended: false })
            }}
          />
          {review && reviewed && (
            <PaneReview
              space={space}
              project={reviewed}
              initialPrompt={review.initialPrompt}
              projectChanged={reviewed.id !== project.id}
              returnToProject={() => dispatch({ type: 'switch', project: reviewed.id })}
              accounts={accounts}
              contents={settled ? session.contents : undefined}
              suspended={review.suspended}
              close={() => setReview(undefined)}
              checkSources={checkSources}
              reveal={(tab, passage) => {
                citation.current = { tab, passage }
                setReview({ ...review, suspended: true })
              }}
              approve={(commands, edits, traceId) => commit({ commands, edits, traceId })}
            />
          )}
        </>
      )}
    </div>
  )
}

export function Popout() {
  const [snapshot, set] = useState<Snapshot>()
  const [error, fail] = useState(false)
  const route = /^#pane\/(today|operations|content|coding|custom-[a-f0-9-]{36})\/([0-9a-f-]{36})$/.exec(
    location.hash,
  )
  const space = route?.[1] as Destination
  useEffect(() => {
    const es = new EventSource('/api/events')
    es.onmessage = (event) => {
      try {
        const next = JSON.parse(event.data)
        if (!Array.isArray(next.projects)) throw Error()
        set(next)
        fail(false)
      } catch {
        fail(true)
      }
    }
    es.onerror = () => fail(true)
    return () => es.close()
  }, [])
  if (
    !route ||
    (snapshot && space.startsWith('custom-') && !snapshot.customSpaces?.some((w) => w.id === space))
  )
    return <p role="alert">This workspace is unavailable.</p>
  if (!snapshot) return <p role="status">{error ? 'Waiting for Relay to reconnect…' : 'Opening tab…'}</p>
  return (
    <Shell
      space={space}
      accounts={snapshot.accounts}
      detached={route[2]}
      exit={() => {
        const bridge = windowHandler('closePane')
        if (bridge) bridge.postMessage({ space, tab: route[2] })
        else window.close()
      }}
      navigate={(next) => {
        if (!document.querySelector('.pane-alert,.pane-saving')) {
          sessionStorage.setItem('relay:desk', next)
          location.replace(location.pathname)
        }
      }}
    />
  )
}
