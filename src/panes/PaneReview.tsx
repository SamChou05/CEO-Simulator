import { reviewTrace } from '../memory/reviewTrace'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PanelsTopLeft, SendHorizontal, X } from 'lucide-react'
import { blockedPaneText as blocked, keepsPaneTargets } from '../../server/pane-sharing.mjs'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { deskRequest } from '../desks/data'
import Recall, { currentMemories } from '../memory/Recall'
import type { Item as MemoryItem } from '../memory/model'
import TextComparison from '../TextComparison'
import type { Account } from '../types'
import type { Command, Content, Edit, Kind, Message, Node, Project } from './model'
import {
  documentSelections,
  documentEdit,
  originalPassage,
  selectedText,
  type Selection,
} from './documentScope'
import { captureTool, currentTools, toolLabel, type Snapshot } from './toolSources'
import { useRequestDraft } from './requestDraft'
import { CitationLinks, sharedMessages, type Passage } from './CitationLinks'
import './review.css'

type Props = {
  space: string
  initialPrompt?: string
  project: Project
  // Undefined while saves are pending. Never preview or send unsaved content.
  contents: Record<string, Content> | undefined
  accounts?: Account[]
  close: () => void
  reveal: (tab: string, passage: Passage) => void
  suspended?: boolean
  projectChanged?: boolean
  returnToProject: () => void
  checkSources: (
    tabs: string[],
    matches: (project: Project, rows: Record<string, Content>) => boolean,
    signal: AbortSignal,
  ) => Promise<boolean>
  approve: (commands: Command[], edits: Edit[], traceId?: string) => Promise<void>
}

type Source = {
  pane: string
  position: number
  tab?: string
  kind?: Kind
  title?: string
  revision?: number
  text?: string
  messages?: Message[]
  selection?: true
}
type Divider = { split: string; axis: 'row' | 'column'; ratio: number; first: number[]; second: number[] }
type Scope = { panes: Source[]; splits: Divider[] }
type Proposal = {
  answer: string
  citations: { tab: string; revision: number; quote: string }[]
  edits: Edit[]
  commands: Command[]
}
type Request = {
  traceId?: string
  scope: Scope
  maximized?: string
  proposal?: Proposal
  outdated?: boolean
  memory?: string[]
}

const label = (s: Source) =>
  'Pane ' + s.position + ' · ' + (s.title || (s.kind ? s.kind[0].toUpperCase() + s.kind.slice(1) : 'Empty'))

function visibleSources(
  project: Project,
  contents: Record<string, Content>,
  excerpts: Map<string, Selection>,
) {
  const panes: Source[] = []
  const splits: Divider[] = []
  const notices = new Map<string, string>()
  let position = 0
  function visit(node: Node): number[] {
    if (node.type === 'split') {
      const first = visit(node.first)
      const second = visit(node.second)
      splits.push({ split: node.id, axis: node.axis, ratio: node.ratio, first, second })
      return [...first, ...second]
    }
    position++
    if (project.maximized && project.maximized !== node.id) return [position]
    const active = node.tabs.find((tab) => tab.id === node.active)
    const source: Source = { pane: node.id, position }
    panes.push(source)
    if (!active) return [position]
    const { id, kind, title } = active
    source.tab = id
    source.kind = kind
    if (kind !== 'document' && kind !== 'chat') return [position]
    const saved = contents[id]
    const unavailable = (reason: string) => {
      notices.set(node.id, reason)
      return [position]
    }
    if (!saved || saved.tab !== id || saved.revision < 1) return unavailable('No saved version')
    const sensitive = 'Possible credential, URL or unsafe text'
    if (blocked(title)) return unavailable(sensitive)
    if (kind === 'document') {
      const excerpt = excerpts.get(id)
      if (excerpt && (excerpt.revision !== saved.revision || excerpt.text !== saved.text))
        return unavailable('Selection changed. Select the passage and reopen this request.')
      const text = excerpt ? selectedText(excerpt) : saved.text
      if (blocked(text)) return unavailable(sensitive)
      if (text.length > 47000) return unavailable('Document exceeds the sharing limit')
      if (excerpt) source.selection = true
      source.text = text
    } else {
      // Only complete user/assistant exchanges. Do not copy a chat draft,
      // references, attachments or any other properties on a saved message.
      const recent = sharedMessages(saved.messages).map(({ role, text }) => ({ role, text }))
      if (!recent.length) return unavailable('No completed exchanges')
      if (recent.some(({ text }) => blocked(text))) return unavailable(sensitive)
      if (JSON.stringify(recent).length > 47000) return unavailable('Messages exceed the sharing limit')
      source.messages = recent
    }
    source.title = title
    source.revision = saved.revision
    return [position]
  }
  visit(project.root)
  return { panes, splits, notices }
}

// A new saved version must be selected again, including when a layout-only
// target becomes readable while the dialog is open.
const sourceKey = (s: Source) => JSON.stringify([s.pane, s.position, s.tab, s.revision, s.title])

function selectedScope(
  visible: Scope,
  checked: Set<string>,
  layoutOnly: boolean,
  snapshots: Map<string, Snapshot>,
): Scope {
  const selected = visible.panes.filter((s) => checked.has(sourceKey(s)))
  const panes = layoutOnly
    ? selected.map(({ pane, position, kind, tab }) => ({ pane, position, kind, tab }))
    : selected.map((source) => {
        const snapshot = source.tab && snapshots.get(source.tab)
        if (!snapshot || snapshot.kind !== source.kind) return source
        const { title, text, revision } = snapshot
        return { ...source, title, text, revision }
      })
  const positions = new Set(panes.map((s) => s.position))
  const splits = visible.splits.filter(({ first, second }) =>
    [...first, ...second].every((position) => positions.has(position)),
  )
  return { panes, splits }
}

function toggle(ids: Set<string>, id: string) {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

function describe(command: Command, { scope, maximized }: Request) {
  const exact = (...keys: string[]) =>
    Object.keys(command).length === keys.length + 1 && keys.every((key) => Object.hasOwn(command, key))
  if (command?.type === 'resize') {
    const split = scope.splits.find((s) => s.split === command.split)
    if (
      !split ||
      !exact('split', 'ratio') ||
      !Number.isFinite(command.ratio) ||
      command.ratio < 0.15 ||
      command.ratio > 0.85 ||
      command.ratio === split.ratio
    )
      return
    const groups = split.first.join(', ') + ' / ' + split.second.join(', ')
    return (
      'Resize panes ' +
      groups +
      ' · ' +
      (split.axis === 'row' ? 'left' : 'top') +
      ' group from ' +
      (split.ratio * 100).toFixed(1) +
      '% to ' +
      (command.ratio * 100).toFixed(1) +
      '%'
    )
  }
  if (!command || typeof command !== 'object' || !('pane' in command)) return
  const target = scope.panes.find((s) => s.pane === command.pane)
  if (!target) return
  const name = label(target)
  if (command.type === 'focus' && exact('pane')) return 'Focus ' + name
  if (command.type === 'maximize' && exact('pane'))
    return maximized ? 'Restore all panes' : 'Maximize ' + name
  if (command.type === 'move' && exact('pane', 'tab')) {
    const from = scope.panes.find((s) => s.tab && s.tab === command.tab)
    if (from && from !== target && from.kind !== 'workspace')
      return (
        'Move the tab from ' +
        label(from) +
        ' to ' +
        name +
        '. This can reveal another tab in Pane ' +
        from.position +
        '.'
      )
  }
  if (
    (command.type === 'add' || command.type === 'split') &&
    ['chat', 'document', 'browser', 'dashboard', 'app', 'coding', 'connected'].includes(command.kind)
  ) {
    if (command.type === 'add' && exact('pane', 'kind'))
      return 'Open a new ' + command.kind + ' tab in ' + name
    if (command.type === 'split' && exact('pane', 'axis', 'kind') && ['row', 'column'].includes(command.axis))
      return 'Open a new ' + command.kind + (command.axis === 'row' ? ' to the right of ' : ' below ') + name
  }
}

// Bind every action and citation back to the snapshot in the preview before
// allowing an approval. No arbitrary Command objects cross this boundary.
function verify(result: Proposal, request: Request) {
  if (
    typeof result?.answer !== 'string' ||
    !result.answer.trim() ||
    result.answer.length > 8000 ||
    blocked(result.answer) ||
    Object.keys(result).length !== 4 ||
    !Array.isArray(result.commands) ||
    result.commands.length > 8 ||
    !result.commands.every((command) => describe(command, request)) ||
    !keepsPaneTargets(result.commands, request.scope.panes) ||
    !Array.isArray(result.citations) ||
    result.citations.length > 100 ||
    !Array.isArray(result.edits) ||
    result.edits.length > request.scope.panes.length
  )
    return false
  const sources = request.scope.panes
  const cited = new Set<string>()
  for (const citation of result.citations) {
    const source = sources.find((s) => s.tab && s.tab === citation?.tab)
    if (
      !source?.revision ||
      source.revision !== citation.revision ||
      Object.keys(citation).length !== 3 ||
      typeof citation.quote !== 'string' ||
      citation.quote.length > 240 ||
      !citation.quote.trim() ||
      !(
        source.text?.includes(citation.quote) || source.messages?.some((m) => m.text.includes(citation.quote))
      )
    )
      return false
    cited.add(citation.tab)
  }
  const edited = new Set<string>()
  for (const edit of result.edits) {
    const source = sources.find((s) => s.tab && s.tab === edit?.tab)
    if (
      !source?.revision ||
      source.kind !== 'document' ||
      source.revision !== edit.revision ||
      source.text !== edit.before ||
      (edit.before.trim() && !cited.has(edit.tab)) ||
      typeof edit.after !== 'string' ||
      edit.after.length > 48000 ||
      !edit.after.trim() ||
      blocked(edit.after) ||
      edit.after === edit.before ||
      edited.has(edit.tab) ||
      Object.keys(edit).length !== 4
    )
      return false
    edited.add(edit.tab)
  }
  return true
}

function Review({
  space,
  initialPrompt,
  project,
  contents,
  accounts,
  close,
  reveal,
  approve,
  suspended,
  projectChanged,
  returnToProject,
  checkSources,
}: Props) {
  const account = useDesignAccount(space, accounts)
  const box = useRef<HTMLDialogElement>(null)
  const question = useRef<HTMLTextAreaElement>(null)
  const reviewBody = useRef<HTMLDivElement>(null)
  const citation = useRef<HTMLButtonElement | null>(null)
  const job = useRef<AbortController | null>(null)
  const committing = useRef(false)
  const { prompt, write, copies, recover, notice, failure, finish } = useRequestDraft(
    space,
    project.id,
    blocked,
  )
  const incoming = useRef(initialPrompt)
  useLayoutEffect(() => {
    if (!incoming.current) return
    write(incoming.current)
    incoming.current = undefined
  }, [write])
  const [confirmDiscard, confirm] = useState(false)
  const [selected, select] = useState(new Set<string>())
  const [memories, setMemories] = useState<MemoryItem[]>([])
  const [needsSelection, remind] = useState(false)
  const [layoutOnly, setLayoutOnly] = useState(false)
  const [request, setRequest] = useState<Request>()
  const [accepted, accept] = useState(new Set<string>())
  const [applying, setApplying] = useState(false)
  const [error, fail] = useState('')
  const [selections] = useState(() => documentSelections(contents ?? {}))
  const [excerpts, setExcerpts] = useState(() => new Map<string, Selection>())
  const visible = useMemo(
    () => visibleSources(project, contents ?? {}, excerpts),
    [project, contents, excerpts],
  )
  const [snapshots, setSnapshots] = useState(new Map<string, Snapshot>())
  const scope = useMemo(
    () => selectedScope(visible, selected, layoutOnly, snapshots),
    [visible, selected, layoutOnly, snapshots],
  )
  const preview = {
    prompt: prompt.trim(),
    ...scope,
    ...(memories.length && { memory: memories.map((item) => item.text) }),
  }
  const proposal = request?.proposal
  const stale =
    request &&
    (request.outdated ||
      projectChanged ||
      request.maximized !== project.maximized ||
      (!!contents && JSON.stringify(request.scope) !== JSON.stringify(scope)))
  const [checking, setChecking] = useState(false)
  const locked = checking || applying || !contents || stale
  const asking = !!request && !proposal
  const problem =
    account.problem ||
    (blocked(prompt)
      ? 'Remove credentials, URLs or unsafe characters. This request stays in memory only.'
      : JSON.stringify(scope).length > 48000
        ? 'Choose fewer panes to stay within 48,000 characters.'
        : '')
  const unsaved = !!prompt && (failure || blocked(prompt))
  async function dismiss() {
    if (committing.current) return
    if (unsaved) return confirm(true)
    if (!request?.proposal || !contents || stale || job.current) {
      job.current?.abort()
      close()
      return
    }
    // A peer may have changed a selected source before its notification
    // arrived. Retire only a confirmed current reply, never an interrupted
    // review. Going back to edit the question cancels this check.
    const controller = new AbortController()
    job.current = controller
    setChecking(true)
    const valid = await current(request, controller.signal).catch(() => false)
    if (controller.signal.aborted) return
    job.current = null
    if (valid) {
      if (request.proposal.commands.length || request.proposal.edits.length)
        reviewTrace(space, request.traceId, 'dismissed')
      finish()
    }
    close()
  }
  // A save in an excluded pane also pauses the snapshot. Only reconfirm
  // the set when a saved source is actually missing or has a new revision.
  const lostSource = !!contents && scope.panes.length !== selected.size
  const interrupted = !!(proposal && stale && !applying)
  const reselect = projectChanged || lostSource || interrupted
  useLayoutEffect(() => {
    setSnapshots((current) => (current.size ? new Map() : current))
    setMemories((current) => (current.length ? [] : current))
  }, [account.account, layoutOnly, reselect])
  useLayoutEffect(() => {
    if (reselect) {
      select(new Set())
      accept(new Set())
      remind(true)
    }
  }, [reselect])
  function choose(next: Set<string>) {
    setSnapshots(
      (current) =>
        new Map(
          [...current].filter(([tab]) => visible.panes.some((s) => s.tab === tab && next.has(sourceKey(s)))),
        ),
    )
    select(next)
    remind(false)
  }
  const canAsk =
    !!contents &&
    !projectChanged &&
    !lostSource &&
    !request &&
    !!prompt.trim() &&
    scope.panes.length > 0 &&
    !problem
  useLayoutEffect(() => {
    const dialog = box.current!
    if (suspended) return
    dialog.showModal()
    return () => {
      dialog.close()
    }
  }, [suspended])
  // Focus the scroll area when entering review, not when the reply arrives.
  // A reader may already have tabbed to Stop or scrolled through the question.
  const reviewing = !!request
  useLayoutEffect(() => {
    if (suspended) return
    const source = citation.current
    citation.current = null
    if (!reviewing) question.current?.focus()
    else if (source?.isConnected && !source.disabled) {
      source.focus({ preventScroll: true })
      source.scrollIntoView({ block: 'nearest' })
    } else reviewBody.current?.focus({ preventScroll: true })
  }, [suspended, reviewing])
  useLayoutEffect(() => () => job.current?.abort(), [])

  function reset() {
    confirm(false)
    if (stale) {
      select(new Set())
      remind(true)
    }
    setChecking(false)
    job.current?.abort()
    job.current = null
    setRequest(undefined)
    accept(new Set())
    fail('')
  }

  // Focus events and broadcasts may arrive late. Compare the original
  // preview with a fresh read, without invalidating edits in excluded panes.
  async function current(snapshot: Request, signal: AbortSignal) {
    const targets = new Set(snapshot.scope.panes.map((s) => s.pane))
    const ids = snapshot.scope.panes.flatMap((s) =>
      !layoutOnly && s.tab && (s.kind === 'document' || s.kind === 'chat') ? [s.tab] : [],
    )
    return checkSources(
      ids,
      (active, rows) => {
        if (active.id !== project.id || active.maximized !== snapshot.maximized) return false
        const latest = visibleSources(active, rows, excerpts)
        const keys = new Set(latest.panes.filter((s) => targets.has(s.pane)).map(sourceKey))
        return (
          currentTools(snapshots) &&
          JSON.stringify(selectedScope(latest, keys, layoutOnly, snapshots)) ===
            JSON.stringify(snapshot.scope)
        )
      },
      signal,
    )
  }

  async function openSource(tab: string, passage: Passage) {
    if (!request || locked || job.current || committing.current) return
    const controller = new AbortController()
    job.current = controller
    setChecking(true)
    fail('')
    try {
      const valid = await current(request, controller.signal)
      if (controller.signal.aborted) return
      if (!valid || !contents) {
        setRequest({ ...request, outdated: true })
        return
      }
      const excerpt = excerpts.get(tab)
      const snapshot = snapshots.get(tab)
      if (snapshot) reveal(tab, { ...passage, snapshot })
      else if (passage.message === undefined)
        reveal(tab, excerpt ? originalPassage(excerpt, passage) : passage)
      else {
        // Map the index in the sent subset back to the same saved transcript.
        const row = sharedMessages(contents[tab].messages)[passage.message]
        if (!row || row.text !== passage.text) throw Error()
        reveal(tab, { ...passage, message: row.index })
      }
    } catch {
      if (!controller.signal.aborted) fail('Could not check the saved panes. Try opening the source again.')
    } finally {
      if (job.current === controller) {
        job.current = null
        setChecking(false)
      }
    }
  }

  async function ask() {
    if (!canAsk || job.current || committing.current) return
    confirm(false)
    const controller = new AbortController()
    job.current = controller
    const snapshot = { scope, maximized: project.maximized, memory: preview.memory }
    setRequest(snapshot)
    // A selection approves one submission only. Stopping, retrying or
    // returning to this prompt always requires an explicit new choice.
    setMemories([])
    fail('')
    try {
      if (memories.length) {
        const valid = await currentMemories(space, prompt, memories, controller.signal).catch(() => false)
        if (controller.signal.aborted) return
        if (!valid) throw Error('Couldn’t verify the selected memories. Review them again before asking.')
      }
      if (!(await current(snapshot, controller.signal))) {
        if (controller.signal.aborted) return
        choose(new Set())
        remind(true)
        throw Error('A pane changed. Check the current sources and try again.')
      }
      if (controller.signal.aborted) return
      // Receipt IDs stay with the local authorization check, outside the model preview.
      const items = scope.panes.flatMap(({ tab, kind, text }) => {
        const receipt = tab && snapshots.get(tab)?.receipt
        return kind === 'connected' && text && receipt ? [{ tab, receipt }] : []
      })
      const { result, traceId } = await deskRequest(
        '/pane-assist',
        {
          account: account.account,
          prompt: prompt.trim(),
          ...scope,
          ...(items.length && { integrations: { space, items } }),
          ...(memories.length && {
            memory: { space, items: memories.map(({ id, revision, text }) => ({ id, revision, text })) },
          }),
        },
        controller.signal,
        space,
        project.id,
      )
      if (controller.signal.aborted) return
      if (!verify(result, snapshot)) throw Error('The proposal did not match the selected panes. Ask again.')
      const valid = await current(snapshot, controller.signal)
      if (controller.signal.aborted) return
      setRequest({ ...snapshot, traceId, proposal: result, outdated: !valid })
    } catch (cause) {
      if (!controller.signal.aborted) {
        setRequest(undefined)
        fail(cause instanceof Error ? cause.message : 'Could not reach Relay.')
      }
    } finally {
      if (job.current === controller) job.current = null
    }
  }

  async function apply() {
    if (!proposal || locked || !accepted.size || committing.current) return
    confirm(false)
    committing.current = true
    setApplying(true)
    fail('')
    try {
      if (request && snapshots.size && !(await current(request, new AbortController().signal))) {
        setRequest({ ...request, outdated: true })
        return
      }
      await approve(
        proposal.commands.filter((_, i) => accepted.has(String(i))),
        proposal.edits
          .filter((edit) => accepted.has(edit.tab))
          .map((edit) => documentEdit(excerpts.get(edit.tab), edit)),
        ...(request?.traceId ? [request.traceId] : []),
      )
      finish()
      close()
    } catch (cause) {
      fail(cause instanceof Error ? cause.message : 'Could not apply the selection.')
    } finally {
      committing.current = false
      setApplying(false)
    }
  }

  const sourceName = (tab: string) => label(request!.scope.panes.find((s) => s.tab === tab)!)
  const all = scope.panes.length === visible.panes.length
  const choice = (id: string, title: string) => (
    <label>
      <input
        type="checkbox"
        disabled={locked}
        checked={accepted.has(id)}
        onChange={() => accept(toggle(accepted, id))}
      />
      {title}
    </label>
  )
  return createPortal(
    <dialog
      ref={box}
      className="pane-review"
      aria-label="Ask across panes"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (confirmDiscard) confirm(false)
        else dismiss()
      }}
    >
      <div className="pr-title">
        <PanelsTopLeft size={19} aria-hidden="true" />
        <h2>Ask across panes</h2>
        <small>{project.name}</small>
        <button type="button" aria-label="Close pane review" disabled={applying} onClick={dismiss}>
          <X size={18} />
        </button>
      </div>
      {projectChanged && (
        <p role="alert">
          The active project changed in another window. Return to the original project to select sources
          again.{' '}
          <button type="button" className="btn" disabled={applying} onClick={returnToProject}>
            Return to {project.name}
          </button>
        </p>
      )}
      {confirmDiscard && unsaved && (
        <div className="pr-discard">
          <strong role="alert">This request hasn’t been saved. Discard it?</strong>
          <button
            className="btn"
            onClick={() => {
              confirm(false)
              question.current?.focus()
            }}
          >
            Keep editing
          </button>
          <button className="btn" onClick={close}>
            Discard and close
          </button>
        </div>
      )}
      {!proposal && !asking && (
        <div className="pr-body">
          {!!copies.length && (
            <details className="pr-requests">
              <summary>Unfinished requests ({copies.length})</summary>
              {!navigator.locks && <p>Other windows can still be editing. Resuming keeps a separate copy.</p>}
              {copies.map((copy) => (
                <div key={copy.key}>
                  <p>{copy.text}</p>
                  <button
                    className="btn"
                    disabled={!!prompt}
                    onClick={() =>
                      void recover(copy, () => {
                        choose(new Set())
                        setMemories([])
                        accept(new Set())
                        fail('')
                        question.current?.focus()
                      })
                    }
                  >
                    Resume request
                  </button>
                  {navigator.locks && (
                    <button className="btn" onClick={() => void recover(copy)}>
                      Discard request
                    </button>
                  )}
                </div>
              ))}
            </details>
          )}
          {notice && <div role="alert">{notice}</div>}
          <textarea
            ref={question}
            aria-label="Ask across panes"
            rows={3}
            maxLength={4000}
            placeholder="Compare the plans, update a document or rearrange these panes…"
            value={prompt}
            onChange={(e) => {
              confirm(false)
              setMemories([])
              write(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void ask()
              }
            }}
          />
          <p>
            Choose active tabs in this project. Codex receives your question, selected layout details and the
            saved text shown below. Hidden tabs, unsent chat drafts and external pages stay private.
          </p>
          <div className="pr-options">
            <label>
              <input type="checkbox" checked={layoutOnly} onChange={(e) => setLayoutOnly(e.target.checked)} />
              Share layout only
            </label>
            <Recall
              space={space}
              query={prompt}
              selected={memories}
              onChange={setMemories}
              disabled={layoutOnly || projectChanged}
            />
          </div>
          <section aria-label="Panes to share" className="pr-scope">
            <label>
              <input
                type="checkbox"
                disabled={projectChanged || !contents}
                checked={all}
                aria-label="All panes"
                onChange={() => choose(new Set(all ? [] : visible.panes.map(sourceKey)))}
              />
              All panes{' '}
              <small>
                {scope.panes.length} of {visible.panes.length} visible
              </small>
            </label>
            {visible.panes.map((s) => {
              const id = sourceKey(s)
              const selection = s.tab && selections.get(s.tab)
              const tool = toolLabel(s.kind)
              const snapshot = s.tab ? snapshots.get(s.tab) : undefined
              return (
                <div key={id}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={projectChanged || !contents}
                      checked={selected.has(id)}
                      aria-label={'Include ' + label(s)}
                      onChange={() => choose(toggle(selected, id))}
                    />
                    <span>
                      {label(s)}
                      <small>
                        {layoutOnly
                          ? 'Title and content excluded'
                          : s.revision
                            ? (s.messages
                                ? 'Last ' + s.messages.length + ' messages'
                                : s.selection
                                  ? 'Selected passage'
                                  : 'Saved document') +
                              ' · Version ' +
                              s.revision
                            : tool
                              ? snapshot
                                ? 'Read-only snapshot'
                                : 'Layout only'
                              : 'Layout only · ' + (visible.notices.get(s.pane) ?? 'Content unavailable')}
                      </small>
                    </span>
                  </label>
                  {!layoutOnly && selected.has(id) && tool && s.tab && s.kind && (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={!!snapshot}
                          disabled={projectChanged || !contents}
                          onChange={(event) => {
                            fail('')
                            const next = new Map(snapshots)
                            if (event.target.checked) {
                              const value = captureTool(s.tab!, s.kind!)
                              if (!value)
                                return fail(
                                  'No shareable rows in Pane ' +
                                    s.position +
                                    '. Check for empty, unavailable or sensitive content.',
                                )
                              next.set(s.tab!, value)
                            } else next.delete(s.tab!)
                            setSnapshots(next)
                          }}
                        />
                        Include {tool} from Pane {s.position}
                      </label>
                      {snapshot && <pre tabIndex={0}>{snapshot.text}</pre>}
                    </>
                  )}
                  {!layoutOnly && s.tab && selection && (
                    <label>
                      <input
                        type="checkbox"
                        checked={excerpts.has(s.tab)}
                        disabled={
                          projectChanged ||
                          !contents ||
                          (!excerpts.has(s.tab) && selection.revision !== contents[s.tab]?.revision)
                        }
                        onChange={(event) => {
                          const next = new Map(excerpts)
                          if (event.target.checked) next.set(s.tab!, selection)
                          else next.delete(s.tab!)
                          setExcerpts(next)
                          // Expanding to the full text always requires a new opt-in.
                          if (!event.target.checked && selected.has(id)) choose(toggle(selected, id))
                        }}
                      />
                      Use selected text only in Pane {s.position}
                    </label>
                  )}
                  {!layoutOnly && selected.has(id) && s.revision && (
                    <pre tabIndex={0}>
                      {s.messages
                        ? s.messages
                            .map((m) => (m.role === 'user' ? 'You' : 'Assistant') + '\n' + m.text)
                            .join('\n\n')
                        : s.text}
                    </pre>
                  )}
                </div>
              )
            })}
          </section>
          <details>
            <summary>Preview data for Codex</summary>
            <pre tabIndex={0}>{JSON.stringify(preview, null, 2)}</pre>
          </details>
        </div>
      )}
      {request && (
        <div
          className="pr-body"
          key="review"
          ref={reviewBody}
          role="region"
          aria-label="Pane response"
          tabIndex={0}
        >
          <p className="pr-question">{prompt}</p>
          <small>{request.scope.panes.map(label).join(' · ')}</small>
          {request.memory && (
            <details>
              <summary>Memory included ({request.memory.length})</summary>
              {request.memory.map((text, index) => (
                <pre key={index} tabIndex={0}>
                  {text}
                </pre>
              ))}
            </details>
          )}
          {asking && <p role="status">Waiting for Codex…</p>}
          {proposal && (
            <>
              <p className="pr-answer">{proposal.answer}</p>
              {!!proposal.citations.length && (
                <section
                  aria-label="Citations"
                  className="pr-citations"
                  onClickCapture={(e) => {
                    if (!locked && e.target instanceof Element) citation.current = e.target.closest('button')
                  }}
                >
                  {proposal.citations.map(({ tab, quote }, i) => (
                    <CitationLinks
                      key={i}
                      source={request.scope.panes.find((s) => s.tab === tab)!}
                      title={sourceName(tab)}
                      quote={quote}
                      disabled={!!locked}
                      open={(passage) => void openSource(tab, passage)}
                    />
                  ))}
                </section>
              )}
              {(!!proposal.commands.length || !!proposal.edits.length) && (
                <>
                  <h3>Review proposed changes</h3>
                  {proposal.commands.map((command, i) => (
                    <div key={i}>{choice(String(i), describe(command, request)!)}</div>
                  ))}
                  {proposal.edits.map((edit) => (
                    <div key={edit.tab}>
                      {choice(
                        edit.tab,
                        'Update ' +
                          sourceName(edit.tab) +
                          (excerpts.has(edit.tab) ? ' · selected text only' : ''),
                      )}
                      <TextComparison before={edit.before} after={edit.after} />
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      )}
      {failure && (
        <div role="alert">
          Storage is unavailable. Keep this window open until the request is saved.{' '}
          {!blocked(prompt) && (
            <button
              className="btn"
              disabled={applying}
              onClick={() => {
                if (write(prompt)) confirm(false)
              }}
            >
              Retry save
            </button>
          )}
        </div>
      )}
      {!contents && !projectChanged && (
        <p role="status" className="pr-reselect">
          Save or recover your pane edits before continuing.
        </p>
      )}
      {contents && needsSelection && !request && !projectChanged && (
        <p role="status" className="pr-reselect">
          The panes changed. Select the sources again before asking.
        </p>
      )}
      {(error || (!request && problem) || (proposal && stale && !projectChanged)) && (
        <p role="alert">
          {error ||
            (proposal && stale
              ? 'The selected panes changed. Ask again to review the latest versions.'
              : problem)}
        </p>
      )}
      <div className="pr-actions">
        {request ? (
          <>
            <button type="button" className="btn" disabled={applying} onClick={reset}>
              {asking ? 'Stop' : 'Back to request'}
            </button>
            {proposal && (!!proposal.commands.length || !!proposal.edits.length) && (
              <button
                type="button"
                className="btn primary"
                disabled={locked || !accepted.size}
                onClick={() => void apply()}
              >
                {applying ? 'Applying…' : 'Apply selected'}
              </button>
            )}
          </>
        ) : (
          <>
            <DesignAccount selection={account} />
            {!account.multiple && <small>Codex · {account.label}</small>}
            <button type="button" className="btn primary" disabled={!canAsk} onClick={() => void ask()}>
              <SendHorizontal size={15} /> Ask Relay
            </button>
          </>
        )}
      </div>
    </dialog>,
    document.body,
  )
}

export default function PaneReview(props: Props) {
  return <Review key={props.space + ':' + props.project.id} {...props} />
}
