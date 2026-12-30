import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, BookOpen, ChevronDown, Copy, Download, FilePlus2, Save, Sparkles } from 'lucide-react'
import { deskRequest } from '../desks/data'
import { onDemand } from '../onDemand'
import type { Job, Run } from '../automations/model'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import type { Account } from '../types'
import type { ChatConnection } from './ChatConnection'
import {
  blank,
  entryFields,
  fromEntry,
  initialVersion,
  inputLimit,
  inputsFor,
  outputLimit,
  retiredFields,
  sameInputs,
  titleLimit,
  updateInput,
  validText,
  validTitle,
  type Editor,
  type Entry,
  type Routine,
  type Version,
  type Writing,
} from './workbench/model'
import {
  listRoutineDraftMetadata,
  savedSnapshot,
  useRoutineDraft,
  type BrowserDraft,
} from './workbench/recovery'
import StartEntry from './workbench/StartEntry'
import EntryHistory from './workbench/EntryHistory'
import { SaveDraft } from './DraftFilesDialog'
import { duplicateLabels } from './draftLabels'
import './workbench.css'

export type { Version } from './workbench/model'

const Automations = onDemand(() => import('../automations/Automations'), 'Opening Automations…')

type Suggestion = Writing & { inputs: string[]; revision: number }
type EntryReview = { copyId: string; updated: number }
type Props = {
  space: string
  routine: Routine
  entries: Entry[]
  historyRevision?: number
  accounts?: Account[]
  connection?: ChatConnection
  active: boolean
  versions?: Version[]
  suggested?: boolean
  draftListRef?: (list: HTMLUListElement | null) => void
  onBusyChange?: (busy: boolean) => void
  reviewEntry?: EntryReview
  onReviewed?: () => void
}
type Confirm =
  | { action: 'clear' | 'replace' }
  | { action: 'open' | 'remove' | 'view'; entry: Entry }
  | { action: 'reuse'; entry: Entry; from: Version; revision: number }
  | { action: 'review-draft' | 'discard-draft'; copy: BrowserDraft }
type Notice = { text: string; error?: boolean }

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const alreadySaved = 'This report was already saved. Your draft is still here.'

function failure(error: unknown, fallback: string): Notice {
  return { text: error instanceof Error && error.message ? error.message : fallback, error: true }
}

const staleSetup = /\bstale (?:version|revision)\b|\b(?:workspace|routine|version) (?:has |was )?changed\b/i

function lengthWarning(id: string, value: string, limit: number) {
  if (value.length <= limit) return
  const extra = value.length - limit
  return {
    attributes: { 'aria-invalid': true, 'aria-describedby': id } as const,
    message: (
      <small id={id} role="alert">
        Shorten by {extra.toLocaleString('en-US')} {extra === 1 ? 'character' : 'characters'} to fit the{' '}
        {limit.toLocaleString('en-US')}-character limit.
      </small>
    ),
  }
}

function reviewCopyAvailable(space: string, { copyId, updated }: EntryReview) {
  try {
    const snapshots = [...listRoutineDraftMetadata(new Set([space])).values()]
    return (
      snapshots.some((copy) => copy.id === copyId && copy.updatedAt === updated) &&
      !snapshots.some((copy) => copy.replaces === copyId)
    )
  } catch {
    return false
  }
}

export default function Workbench(props: Props) {
  return <RoutineEditor key={props.space} {...props} />
}

function RoutineEditor({
  space,
  routine: definition,
  entries,
  historyRevision,
  accounts,
  connection,
  active,
  versions,
  suggested,
  draftListRef,
  onBusyChange,
  reviewEntry,
  onReviewed,
}: Props) {
  const id = useId()
  const versioned = !!versions?.length
  const initial = versions?.find((version) => version.revision === 1) ?? initialVersion(definition)
  const current = versions?.[0] ?? initial
  const { revision, routine } = current
  const {
    editor,
    write,
    temporary,
    copies,
    allCopies,
    recoveryId,
    backupError,
    backupPending,
    retryBackup,
    ensureCopy,
    resume,
    discard,
    startDraft,
  } = useRoutineDraft(space, initial, entries, versions)
  const labels = useMemo(
    () =>
      duplicateLabels(
        allCopies.map((copy) => ({
          id: copy.id,
          title: copy.editor.title.trim() || 'Untitled entry',
          updated: copy.updatedAt,
        })),
      ),
    [allCopies],
  )
  function copyTitle(copy: BrowserDraft) {
    const label = labels.get(copy.id)
    return (copy.editor.title.trim() || 'Untitled draft') + (label ? ' · ' + label : '')
  }
  const inputs = inputsFor(editor, current)
  const retired = retiredFields(editor, current, versions ?? [])
  const [localEntries, setLocalEntries] = useState<(Entry & { receipt?: number })[]>([])
  const [removedIds, setRemovedIds] = useState<string[]>([])
  const [message, setNotice] = useState<Notice & { saveId?: string }>()
  const [staleRevision, setStaleRevision] = useState<number>()
  const [automations, showAutomations] = useState(false)
  const [offer, showOffer] = useState(!!suggested)
  useEffect(() => showOffer(!!suggested), [suggested, revision])
  const [historyNotice, setHistoryNotice] = useState<Notice>()
  const [lastSaved, setLastSaved] = useState<string>()
  const [exporting, setExporting] = useState<Writing & { saved: boolean }>()
  const [recoveryNotice, setRecoveryNotice] = useState<Notice>()
  const [assistNotice, setAssistNotice] = useState<Notice>()
  const [suggestion, setSuggestion] = useState<Suggestion>()
  const [drafting, setDrafting] = useState(false)
  const [mutation, setMutation] = useState<'save' | 'remove'>()
  const [confirm, setConfirm] = useState<Confirm>()
  const [openError, setOpenError] = useState(false)
  const reviewedEntry = useRef<EntryReview>(undefined)
  const draftJob = useRef<AbortController | null>(null)
  const historyJob = useRef<AbortController | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const firstInput = useRef<HTMLTextAreaElement>(null)
  const inputFields = useRef<HTMLDivElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const outputInput = useRef<HTMLTextAreaElement>(null)
  const saveCopy = useRef<HTMLButtonElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const entryNotice = useRef<HTMLDivElement>(null)
  const backupWarning = useRef<HTMLParagraphElement>(null)
  const [retryFailed, setRetryFailed] = useState(false)
  const preview = useRef<HTMLElement>(null)
  const reportBusy = useRef(onBusyChange)
  const selection = useDesignAccount(space, accounts)
  const pendingEntries = useMemo(() => {
    // Keep local receipts only until a snapshot covers them. A delayed
    // response must not bring back a row already removed in another window.
    const incomingIds = new Set(entries.map((entry) => entry.id))
    return localEntries.filter(
      ({ id, receipt }) =>
        !incomingIds.has(id) &&
        (receipt === undefined || historyRevision === undefined || receipt > historyRevision),
    )
  }, [entries, localEntries, historyRevision])
  const history = useMemo(
    () => [...pendingEntries, ...entries].filter((entry) => !removedIds.includes(entry.id)),
    [entries, pendingEntries, removedIds],
  )
  const original =
    history.find((entry) => entry.id === editor.pending?.id) ??
    history.find((entry) => entry.id === editor.entryId)
  const versionOf = (entry: Entry) =>
    versioned ? versions?.find((version) => version.revision === (entry.revision ?? 1)) : initial
  const baseline = original && fromEntry(original, versionOf(original))
  const dirty =
    editor.title !== (baseline?.title ?? '') ||
    editor.output !== (baseline?.output ?? '') ||
    !sameInputs(inputs, inputsFor(baseline ?? blank, current))
  const hasContent = !!editor.title || !!editor.output || !!editor.fields.length
  const retiredDirty = retired.some(
    (field) => baseline?.fields.find(({ id }) => id === field.id)?.value !== field.value,
  )
  const busy = !!mutation || drafting || !!suggestion || !!exporting
  const stale = staleRevision === revision
  const unfinished = dirty || retiredDirty
  const removed = editor.entryId && !editor.pending && !original
  // Pending receipts belong to this window. Another entry from the same
  // run needs a deliberate choice, even if the reviewer rewrote every word.
  const report = editor.report
  const reportWarning = !report
    ? undefined
    : report.revision !== revision
      ? 'This report came from an earlier version of the routine.'
      : message?.text === alreadySaved ||
          history.some((entry) => entry.runId === report.runId && entry.id !== editor.pending?.id)
        ? alreadySaved
        : undefined
  const notice =
    message?.saveId && message.saveId === editor.entryId && !dirty && original
      ? { text: 'Entry saved.' }
      : removed && message?.saveId
        ? undefined
        : message
  const titleWarning = lengthWarning(id + '-title-limit', editor.title, titleLimit)
  const outputWarning = lengthWarning(id + '-output-limit', editor.output, outputLimit)
  const requestedCopy =
    reviewEntry &&
    allCopies.find(({ id, updatedAt }) => id === reviewEntry.copyId && updatedAt === reviewEntry.updated)

  // Opening a blank workbench is asynchronous. Accept typing on the first
  // paint only if the user hasn't moved to another control while it loaded.
  useLayoutEffect(() => {
    if (!active || reviewEntry || hasContent || copies.length || entries.length) return
    if (document.activeElement !== document.body || document.querySelector('dialog[open]')) return
    const field = current.layout === 'writing-first' ? titleInput.current : firstInput.current
    field?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (unfinished) ensureCopy()
  })

  useEffect(() => {
    if (!backupPending) setRetryFailed(false)
    else if (active && !document.querySelector('dialog[open]'))
      backupWarning.current?.scrollIntoView({ block: 'nearest' })
  }, [active, backupPending])

  useEffect(() => {
    if (!active || !(stale || notice?.error) || document.querySelector('dialog[open]')) return
    // Disabling the submit button while saving can leave focus on the body.
    // Keep keyboard retry available without stealing focus from another field.
    if (!stale && document.activeElement === document.body) saveButton.current?.focus({ preventScroll: true })
    entryNotice.current?.scrollIntoView({ block: 'nearest' })
  }, [active, stale, notice])

  useLayoutEffect(() => {
    // A peer may save while this window is still editing. Reveal the
    // alternative only if the reviewer is already looking at Save.
    const button = saveButton.current
    if (!active || !reportWarning || !button || document.querySelector('dialog[open]')) return
    const { left, top, width, height } = button.getBoundingClientRect()
    if (button.contains(document.elementFromPoint(left + width / 2, top + height / 2)))
      entryNotice.current?.scrollIntoView({ block: 'nearest' })
  }, [active, reportWarning])

  useEffect(() => {
    if (!active) {
      setExporting(undefined)
      showAutomations(false)
      return
    }
    function shortcut(event: KeyboardEvent) {
      const button = saveCopy.current
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 's' ||
        !button?.getClientRects().length ||
        button.closest('[inert]') ||
        document.querySelector('dialog[open]')
      )
        return
      const target = document.activeElement
      // A shortcut in History must never export the unrelated edit above it.
      const action = target?.closest('.routine-history')
        ? target.closest('li')?.querySelector<HTMLButtonElement>('.routine-export')
        : button
      if (target !== document.body && !button.closest('.routine-workbench')?.contains(target)) return
      event.preventDefault()
      if (action && !action.disabled) action.click()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [active])

  useEffect(() => {
    reportBusy.current = onBusyChange
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    if (pendingEntries.length !== localEntries.length)
      setLocalEntries((rows) => (rows === localEntries ? pendingEntries : rows))
  }, [pendingEntries, localEntries])

  useEffect(() => {
    return () => {
      draftJob.current?.abort()
      historyJob.current?.abort()
      reportBusy.current?.(false)
    }
  }, [])

  useEffect(() => {
    if (!active || (confirm?.action === 'reuse' && confirm.revision !== revision)) {
      setConfirm(undefined)
      return
    }
    setOpenError(false)
    if (!confirm) return
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [active, confirm, revision])

  useEffect(() => {
    // A delayed history refresh may confirm a save while its recovery
    // dialog is open. The pending copy is retired by useRoutineDraft.
    if (confirm?.action !== 'review-draft' && confirm?.action !== 'discard-draft') return
    const entry = savedSnapshot(confirm.copy.editor, entries, initial, versions)
    if (entry) {
      setRecoveryNotice(undefined)
      setConfirm({ action: 'view', entry })
    }
  }, [confirm, entries, initial, versions])

  useEffect(() => {
    if (!reviewEntry) {
      reviewedEntry.current = undefined
      return
    }
    if (
      !active ||
      busy ||
      confirm ||
      (reviewedEntry.current?.copyId === reviewEntry.copyId &&
        reviewedEntry.current.updated === reviewEntry.updated)
    )
      return
    reviewedEntry.current = reviewEntry

    const available = reviewCopyAvailable(space, reviewEntry)
    setRecoveryNotice(undefined)
    const saved = requestedCopy && savedSnapshot(requestedCopy.editor, entries, initial, versions)
    if (saved) {
      setConfirm({ action: 'view', entry: saved })
    } else if (available && reviewEntry.copyId === recoveryId) {
      setNotice({ text: 'This draft is already open in this tab.' })
      const input = titleInput.current
      input?.focus({ preventScroll: true })
      // Let the workspace finish its initial scroll before revealing the entry.
      requestAnimationFrame(() => {
        if (input && document.activeElement === input) input.scrollIntoView({ block: 'nearest' })
      })
    } else if (available && requestedCopy) {
      setConfirm({ action: 'review-draft', copy: requestedCopy })
    } else {
      setRecoveryNotice({
        text: 'This draft changed or was cleared. Check Draft recovery for available drafts.',
        error: true,
      })
    }
    onReviewed?.()
  }, [
    active,
    busy,
    confirm,
    onReviewed,
    recoveryId,
    requestedCopy,
    reviewEntry,
    space,
    entries,
    initial,
    versions,
  ])

  function edit(patch: Partial<Pick<Editor, 'title' | 'output' | 'fields'>>) {
    write({ ...editor, ...patch, pending: undefined }, true)
    setNotice(undefined)
  }

  // A request, its preview and its notices belong to the same entry. Only
  // clear them when a switch succeeds, so a failed switch preserves work.
  function resetDraftRequest(notice?: Notice) {
    draftJob.current?.abort()
    draftJob.current = null
    setDrafting(false)
    setSuggestion(undefined)
    setAssistNotice(notice)
  }

  function loadEntry(entry?: Entry) {
    dialog.current?.close()
    resetDraftRequest()
    setNotice(undefined)
    write(entry ? fromEntry(entry, versionOf(entry)) : blank, false)
    if (entry) titleInput.current?.focus()
    else firstInput.current?.focus()
  }

  function switchEntry(entry?: Entry) {
    if (entry && (busy || (versioned && (entry.revision ?? 1) !== revision))) {
      setConfirm({ action: 'view', entry })
      return
    }
    if (unfinished || suggestion || drafting)
      setConfirm(entry ? { action: 'open', entry } : { action: 'clear' })
    else loadEntry(entry)
  }

  function startEntry(next: Editor) {
    if (!active || !dialog.current?.open || busy || !startDraft(next, unfinished)) return false
    dialog.current?.close()
    setConfirm(undefined)
    resetDraftRequest()
    setRecoveryNotice(undefined)
    setNotice(unfinished ? { text: 'Find your previous draft in Draft recovery.' } : undefined)
    titleInput.current?.focus()
    return true
  }

  function openReport(job: Job, run: Run) {
    if (!active || busy || stale || job.revision !== revision || run.status !== 'complete')
      throw Error('Review the latest workspace version before opening this report.')
    // A completed run owns its output. Never borrow inputs from the open
    // entry or a later scheduled run when making an independent draft.
    const report = { runId: run.id, revision: job.revision }
    if (!startDraft({ title: run.title, output: run.output, fields: [], report }, unfinished))
      throw Error('Could not keep both drafts. Free up local storage and try again.')
    showAutomations(false)
    resetDraftRequest()
    setRecoveryNotice(undefined)
    setNotice(
      unfinished
        ? { text: 'Find your previous draft in Draft recovery.' }
        : history.some((entry) => entry.runId === run.id)
          ? undefined
          : { text: 'Report ready to edit.' },
    )
    requestAnimationFrame(() => {
      outputInput.current?.focus()
      entryNotice.current?.scrollIntoView({ block: 'nearest' })
    })
  }

  function startButton(entry: Entry, inHistory = false) {
    const from = versionOf(entry)
    if (!from || !entry.inputs.some((value) => value.trim())) return null
    return (
      <button
        type="button"
        className="btn routine-next-entry"
        aria-label={inHistory ? 'Start next entry from ' + entry.title : undefined}
        disabled={busy || stale}
        onClick={() => setConfirm({ action: 'reuse', entry, from, revision })}
      >
        <FilePlus2 size={15} aria-hidden="true" /> <span>Start next entry</span>
      </button>
    )
  }

  function checkLengths(includeEntry: boolean) {
    let invalid: HTMLInputElement | HTMLTextAreaElement | null | undefined =
      inputFields.current?.querySelector<HTMLTextAreaElement>('[aria-invalid="true"]')
    if (!invalid && includeEntry) {
      if (titleWarning) invalid = titleInput.current
      else if (outputWarning) invalid = outputInput.current
    }
    if (!invalid) return true
    invalid.focus({ preventScroll: true })
    invalid.scrollIntoView({ block: 'center' })
    return false
  }

  async function generate() {
    if (!active || stale || selection.problem || draftJob.current || suggestion) return
    if (!checkLengths(false)) return
    if (inputs.some((input) => !validText(input, inputLimit))) {
      setAssistNotice({ text: 'Check the text in your input fields and try again.', error: true })
      return
    }
    const job = new AbortController()
    draftJob.current = job
    setDrafting(true)
    setAssistNotice(undefined)
    try {
      const { result } = await deskRequest(
        '/routine-assist',
        { mode: 'draft', space, revision, routine, inputs, account: selection.account },
        job.signal,
      )
      if (job.signal.aborted) return
      if (
        typeof result?.title !== 'string' ||
        !validTitle(result.title) ||
        typeof result.output !== 'string' ||
        !result.output.trim() ||
        !validText(result.output, outputLimit)
      ) {
        throw new Error('Codex returned an incomplete draft. Try again or write your entry here.')
      }
      setSuggestion({ title: result.title, output: result.output, inputs, revision })
      setAssistNotice({ text: 'Codex draft ready to review.' })
    } catch (error) {
      if (!job.signal.aborted) {
        const response = failure(error, 'Could not draft with Codex.')
        if (staleSetup.test(response.text)) setStaleRevision(revision)
        else setAssistNotice(response)
      }
    } finally {
      if (draftJob.current === job) {
        draftJob.current = null
        setDrafting(false)
      }
    }
  }

  function applySuggestion() {
    if (!active || !suggestion) return
    dialog.current?.close()
    edit({ title: suggestion.title, output: suggestion.output })
    resetDraftRequest()
    titleInput.current?.focus()
  }

  async function saveEntry(separate = false) {
    if (!active || !dirty || stale || historyJob.current) return
    if (!!reportWarning !== separate) return
    if (!checkLengths(true)) return
    if (!validTitle(editor.title)) {
      setNotice({ text: 'Enter a title using plain text on one line.', error: true })
      titleInput.current?.focus()
      return
    }
    if (!editor.output.trim() || !validText(editor.output, outputLimit)) {
      setNotice({ text: 'Enter text in the output field.', error: true })
      outputInput.current?.focus()
      return
    }
    if (inputs.some((input) => !validText(input, inputLimit))) {
      setNotice({ text: 'Check the text in your input fields and try again.', error: true })
      return
    }
    const job = new AbortController()
    const source = separate ? undefined : report
    const entry = {
      id: !separate && editor.pending?.revision === revision ? editor.pending.id : crypto.randomUUID(),
      title: editor.title,
      inputs,
      output: editor.output,
    }
    historyJob.current = job
    // Keep the request ID with the draft so a lost response can be retried after a reload.
    write({ ...editor, report: source, pending: { id: entry.id, revision } }, true)
    setNotice(undefined)
    setMutation('save')
    try {
      const {
        result,
        suggested,
        historyRevision: receipt,
      } = await deskRequest(
        '/routines',
        {
          action: 'save',
          space,
          entry,
          ...(versioned ? { revision } : {}),
          ...(source && { runId: source.runId }),
        },
        job.signal,
      )
      if (job.signal.aborted) return
      if (
        result?.id !== entry.id ||
        result.runId !== source?.runId ||
        typeof result.createdAt !== 'number' ||
        !Number.isFinite(result.createdAt) ||
        (versioned && result.revision !== revision)
      )
        throw new Error('Relay could not confirm the save. Try saving again.')
      const saved = { ...entry, runId: result.runId, createdAt: result.createdAt, revision, receipt }
      setLocalEntries((rows) => [saved, ...rows.filter((row) => row.id !== saved.id)])
      showOffer(!!suggested)
      setLastSaved(saved.id)
      setHistoryNotice(undefined)
      write({ ...editor, entryId: entry.id, pending: undefined, report: undefined }, !!retired.length)
      setNotice({ text: 'Entry saved.', saveId: entry.id })
    } catch (error) {
      if (!job.signal.aborted) {
        const response = failure(error, 'Could not save this entry.')
        if (staleSetup.test(response.text)) setStaleRevision(revision)
        else setNotice({ ...response, saveId: entry.id })
      }
    } finally {
      if (historyJob.current === job) {
        historyJob.current = null
        setMutation(undefined)
      }
    }
  }

  async function removeEntry(entry: Entry) {
    if (!active || historyJob.current) return
    const job = new AbortController()
    historyJob.current = job
    setMutation('remove')
    setHistoryNotice(undefined)
    try {
      const { result, suggested } = await deskRequest(
        '/routines',
        { action: 'remove', space, id: entry.id },
        job.signal,
      )
      if (job.signal.aborted) return
      if (result?.id !== entry.id) throw new Error('Relay could not confirm the removal.')
      showOffer(!!suggested)
      setRemovedIds((ids) => [...ids, entry.id])
      setLocalEntries((rows) => rows.filter((row) => row.id !== entry.id))
      setHistoryNotice({ text: 'Entry removed from history.' })
    } catch (error) {
      if (!job.signal.aborted) setHistoryNotice(failure(error, 'Could not remove this entry.'))
    } finally {
      if (historyJob.current === job) {
        historyJob.current = null
        setMutation(undefined)
      }
    }
  }

  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(editor.output)
      setNotice({ text: 'Output copied.' })
    } catch {
      outputInput.current?.focus()
      outputInput.current?.select()
      setNotice({ text: 'Output selected. Use your copy shortcut to copy it.' })
    }
  }

  function exportOutput({ title, output }: Writing, saved: boolean) {
    setExporting({ title, output, saved })
  }

  function closeConfirmation() {
    if (active && confirm && 'copy' in confirm) {
      // A review opened from Today has no trigger in this workspace for
      // the browser to restore. Return to its row before the next Tab.
      dialog.current?.close()
      const row = document.getElementById(id + '-copy-' + confirm.copy.id)
      row?.focus()
    } else if (active && sourceRemoved) {
      // The history button that opened this dialog no longer exists.
      dialog.current?.close()
      titleInput.current?.focus()
    }
    setConfirm(undefined)
  }

  function finishConfirmation() {
    if (!confirm) return
    if (confirm.action === 'open') {
      if (!startEntry(fromEntry(confirm.entry, versionOf(confirm.entry)))) setOpenError(true)
      return
    }
    setConfirm(undefined)
    switch (confirm.action) {
      case 'clear':
        loadEntry()
        break
      case 'replace':
        applySuggestion()
        break
      case 'remove':
        void removeEntry(confirm.entry)
        break
      case 'discard-draft':
        if (!discard(confirm.copy.id)) {
          setRecoveryNotice({ text: 'Could not discard this browser draft.', error: true })
        }
        break
    }
  }

  function resumeDraft(copy: BrowserDraft) {
    if (busy) return
    const outcome = resume(copy.id, unfinished)
    if (outcome !== 'resumed') {
      setRecoveryNotice({
        error: true,
        text:
          outcome === 'missing'
            ? 'This draft changed or was cleared. Review the available drafts again.'
            : 'Browser storage could not keep your current draft. Copy your text before switching drafts.',
      })
      return
    }
    dialog.current?.close()
    setConfirm(undefined)
    resetDraftRequest()
    setRecoveryNotice(undefined)
    setNotice({ text: 'Browser draft reopened.' })
    titleInput.current?.focus()
  }

  const saving = mutation === 'save'
  const draftWarning =
    suggestion &&
    (suggestion.revision !== revision
      ? 'This draft used an earlier version of the workspace.'
      : !sameInputs(inputs, suggestion.inputs)
        ? 'Your inputs have changed since you requested this draft.'
        : '')
  const hasWriting = !!(editor.title || editor.output)
  const replacing = confirm?.action === 'replace'
  const replacementTitle = hasWriting ? 'Replace title and output?' : 'Use earlier draft?'
  const replacementAction = hasWriting ? 'Replace with draft' : 'Use earlier draft'
  // Unmount StartEntry and abort its check as soon as a newer history
  // snapshot removes the source, even if an earlier response is in flight.
  const sourceRemoved =
    (confirm?.action === 'reuse' || confirm?.action === 'open' || confirm?.action === 'view') &&
    !history.some((row) => row.id === confirm.entry.id)
  const removing = confirm?.action === 'remove'
  const opening = confirm?.action === 'open'
  const viewed = confirm?.action === 'view' ? confirm.entry : undefined
  const reviewing = confirm?.action === 'review-draft' ? confirm.copy : undefined
  const discarding = confirm?.action === 'discard-draft'
  const targetTitle = confirm && 'entry' in confirm ? confirm.entry.title : ''

  const inputsPanel = (
    <section key="inputs" className="routine-panel routine-inputs" aria-labelledby={id + '-inputs'}>
      <h2 id={id + '-inputs'}>Inputs</h2>
      <div className="routine-fields" ref={inputFields}>
        {routine.fields.map((label, index) => {
          const warning = lengthWarning(id + '-input-limit-' + index, inputs[index], inputLimit)
          return (
            <label key={current.fieldIds[index]}>
              <span>{label}</span>
              <textarea
                ref={index === 0 ? firstInput : undefined}
                rows={3}
                aria-label={label}
                {...warning?.attributes}
                value={inputs[index]}
                disabled={saving}
                onChange={(event) =>
                  edit({
                    fields: updateInput(editor, current.fieldIds[index], label, event.target.value),
                  })
                }
              />
              {warning?.message}
            </label>
          )
        })}
      </div>
      <div className="routine-assist">
        <p id={id + '-disclosure'}>
          Drafting sends the routine name, instructions, field labels and current inputs to the selected Codex
          account.
        </p>
        <div className="routine-actions">
          <DesignAccount selection={selection} disabled={drafting} />
          {drafting ? (
            <button
              className="btn"
              type="button"
              onClick={() => resetDraftRequest({ text: 'Draft request canceled.' })}
            >
              Cancel draft
            </button>
          ) : suggestion ? (
            <button className="btn" type="button" onClick={() => preview.current?.focus()}>
              Review draft
            </button>
          ) : (
            <button
              className="btn routine-draft-button"
              type="button"
              aria-describedby={id + '-disclosure'}
              disabled={!!selection.problem || saving || stale}
              onClick={generate}
            >
              <Sparkles size={15} aria-hidden="true" /> Draft with Codex
            </button>
          )}
        </div>
        {drafting && <p role="status">Drafting with Codex…</p>}
        {selection.problem && <p>{selection.problem}</p>}
        {assistNotice && <p role={assistNotice.error ? 'alert' : 'status'}>{assistNotice.text}</p>}
      </div>
    </section>
  )

  const writingPanel = (
    <div key="writing" className="routine-writing">
      <form
        className="routine-panel routine-entry"
        aria-labelledby={id + '-entry'}
        onSubmit={(event) => {
          event.preventDefault()
          void saveEntry()
        }}
      >
        <div className="routine-panel-heading">
          <h2 id={id + '-entry'}>Entry</h2>
          {original && !dirty && <span className="routine-state">Saved</span>}
          {dirty && <span className="routine-state">Unsaved</span>}
        </div>
        <div className="routine-fields">
          <label>
            <span>Entry title</span>
            <input
              ref={titleInput}
              value={editor.title}
              aria-label="Entry title"
              {...titleWarning?.attributes}
              required
              disabled={saving}
              onChange={(event) => edit({ title: event.target.value })}
            />
            {titleWarning?.message}
          </label>
          <div className="routine-output">
            <div className="routine-output-heading">
              <label htmlFor={id + '-output'}>
                <span>Output</span>
              </label>
              <button type="button" disabled={!editor.output || saving} onClick={copyOutput}>
                <Copy size={14} aria-hidden="true" /> Copy output
              </button>
              <button
                type="button"
                ref={saveCopy}
                disabled={!editor.output.trim() || saving}
                title="Save a copy (⌘S or Ctrl+S)"
                onClick={() => exportOutput(editor, false)}
              >
                <Download size={15} aria-hidden="true" /> Save a copy
              </button>
            </div>
            <textarea
              id={id + '-output'}
              ref={outputInput}
              rows={12}
              {...outputWarning?.attributes}
              value={editor.output}
              required
              disabled={saving}
              onChange={(event) => edit({ output: event.target.value })}
            />
            {outputWarning?.message}
          </div>
        </div>
        {backupPending && (
          <p className="routine-message" role="alert" ref={backupWarning}>
            {retryFailed
              ? 'Backup failed again. Check available storage or copy your edits before quitting.'
              : 'Edits are only in this window. Retry or copy them before quitting.'}{' '}
            <button
              type="button"
              className="link"
              disabled={saving}
              onClick={() => {
                if (!retryBackup()) setRetryFailed(true)
                else if (!notice?.error) setNotice({ text: 'Draft backed up on this device.' })
              }}
            >
              Retry backup
            </button>
          </p>
        )}
        <div className="routine-actions routine-editor-actions">
          <button
            className="btn"
            type="button"
            disabled={!!mutation || !hasContent}
            onClick={() => switchEntry()}
          >
            Clear for next
          </button>
          <button
            ref={saveButton}
            className="btn primary"
            type="submit"
            disabled={!!mutation || !dirty || stale || !!reportWarning}
            aria-describedby={reportWarning ? id + '-report-warning' : undefined}
          >
            <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save entry'}
          </button>
        </div>
        {backupError && !backupPending && (
          <p className="routine-message" role="status">
            Browser storage could not remove an older draft. Check Draft recovery.
          </p>
        )}
        {temporary && !backupError && !backupPending && (
          <p className="routine-message" role="status">
            If you reload, reopen your draft from Draft recovery.
          </p>
        )}
        <div ref={entryNotice} className="routine-notices">
          {stale && (
            <p className="routine-message" role="alert">
              This workspace has changed. Reload this page to get the latest version before drafting or
              saving.
            </p>
          )}
          {removed && (
            <p className="routine-message" role="status">
              This entry was removed from history. Your draft is still here. Save to create a new entry.
            </p>
          )}
          {reportWarning && (
            <div className="routine-message">
              <p role="status" id={id + '-report-warning'}>
                {reportWarning}
              </p>
              <button
                type="button"
                className="link"
                disabled={!!mutation || !dirty || stale}
                onClick={() => void saveEntry(true)}
              >
                Save as another entry
              </button>
            </div>
          )}
          {notice && notice.text !== reportWarning && (
            <p className="routine-message" role={notice.error ? 'alert' : 'status'}>
              {notice.text}
            </p>
          )}
        </div>
      </form>
      {suggestion && (
        <section
          className="routine-panel routine-preview"
          ref={preview}
          tabIndex={-1}
          aria-labelledby={id + '-preview'}
        >
          <h2 id={id + '-preview'}>
            <Sparkles size={16} aria-hidden="true" /> Codex draft
          </h2>
          {draftWarning && <p className="routine-message">{draftWarning}</p>}
          <h3>{suggestion.title}</h3>
          <p className="routine-preview-output">{suggestion.output}</p>
          <div className="routine-actions">
            <button className="btn" type="button" onClick={() => resetDraftRequest()}>
              Dismiss draft
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={saving}
              onClick={() => {
                if (hasWriting || draftWarning) setConfirm({ action: 'replace' })
                else applySuggestion()
              }}
            >
              Use draft
            </button>
          </div>
        </section>
      )}
    </div>
  )

  return (
    <section
      className="routine-workbench"
      aria-label="Routine workbench"
      data-layout={current.layout}
      data-accent={current.accent}
      hidden={!active}
    >
      <div className="routine-workbench-tools">
        <details className="routine-guidance">
          <summary>
            <BookOpen size={17} aria-hidden="true" />
            Routine instructions
            <ChevronDown className="routine-chevron" size={16} aria-hidden="true" />
          </summary>
          <p>{routine.instructions}</p>
        </details>
        <button
          type="button"
          className="btn"
          disabled={busy || stale}
          aria-label="Automations"
          aria-haspopup="dialog"
          onClick={() => {
            showAutomations(true)
            showOffer(false)
          }}
        >
          <CalendarClock size={16} aria-hidden="true" /> Automations
          {offer && (
            <span className="routine-offer" role="status">
              Suggestion ready
            </span>
          )}
        </button>
      </div>
      {active && automations && (
        <Automations
          space={space}
          version={current}
          accounts={accounts}
          connection={connection}
          close={() => showAutomations(false)}
          useDraft={openReport}
          historyNote={(job, run) => {
            const saved = history.find((entry) => entry.runId === run.id)
            if (saved) return 'Saved from this run · ' + saved.title
            return history.some(
              (entry) =>
                !entry.runId &&
                (entry.revision ?? 1) === job.revision &&
                entry.title === run.title &&
                entry.output === run.output,
            )
              ? 'A saved entry has this title and output. Opening it again creates a separate draft.'
              : undefined
          }}
        />
      )}
      {(!!copies.length || recoveryNotice) && (
        <section className="routine-recovery" aria-labelledby={id + '-recovery'}>
          <h2 id={id + '-recovery'}>Draft recovery</h2>
          {!!copies.length && (
            <ul ref={draftListRef}>
              {copies.map((copy) => {
                const date = new Date(copy.updatedAt)
                const title = copyTitle(copy)
                return (
                  <li key={copy.id}>
                    <button
                      id={id + '-copy-' + copy.id}
                      className="routine-open"
                      type="button"
                      aria-label={'Review draft: ' + title}
                      onClick={() => {
                        setRecoveryNotice(undefined)
                        setConfirm({ action: 'review-draft', copy })
                      }}
                    >
                      <strong>{title}</strong>
                      <time dateTime={date.toISOString()}>{dates.format(date)}</time>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {recoveryNotice && !reviewing && (
            <p className="routine-message" role="alert">
              {recoveryNotice.text}
            </p>
          )}
        </section>
      )}

      <div className="routine-layout">
        {current.layout === 'writing-first' ? [writingPanel, inputsPanel] : [inputsPanel, writingPanel]}
      </div>

      {!!retired.length && (
        <section className="routine-panel routine-retired" aria-labelledby={id + '-retired'}>
          <h2 id={id + '-retired'}>Retired inputs</h2>
          <p className="routine-message">
            These values stay in your browser draft. Copy them to reuse them, or restore a version with these
            fields.
          </p>
          <div className="routine-fields">
            {retired.map(({ id, label, value }) => (
              <label key={id}>
                <span>{label}</span>
                <textarea readOnly rows={2} value={value} />
              </label>
            ))}
          </div>
        </section>
      )}

      <EntryHistory
        entries={history}
        active={active}
        currentId={original?.id}
        disabled={!!mutation}
        notice={historyNotice}
        resetKey={lastSaved}
        open={switchEntry}
        remove={(entry) => setConfirm({ action: 'remove', entry })}
        actions={(entry) => (
          <>
            {startButton(entry, true)}
            <button
              className="btn routine-export"
              type="button"
              aria-label={'Save a copy of ' + entry.title}
              title="Save a copy"
              disabled={!!mutation}
              onClick={() => exportOutput(entry, true)}
            >
              <Download size={16} aria-hidden="true" />
            </button>
          </>
        )}
      />

      {active && exporting && (
        <SaveDraft
          text={exporting.output}
          output={{ title: exporting.title, saved: exporting.saved }}
          close={(message) => {
            setExporting(undefined)
            if (!message) return
            if (exporting.saved) setHistoryNotice({ text: message })
            else setNotice({ text: message })
          }}
        />
      )}

      <dialog
        ref={dialog}
        className={confirm?.action === 'reuse' ? 'routine-dialog routine-reuse' : 'routine-dialog'}
        aria-labelledby={id + '-confirmation'}
        aria-describedby={reviewing || discarding || replacing ? id + '-copy-description' : undefined}
        onCancel={(event) => {
          event.preventDefault()
          closeConfirmation()
        }}
      >
        {sourceRemoved ? (
          <>
            <h2 id={id + '-confirmation'}>
              {confirm.action === 'reuse' ? 'Start next entry' : 'Saved entry'}
            </h2>
            <p role="alert">This saved entry was removed. Your current entry is unchanged.</p>
            <div className="routine-actions">
              <button type="button" className="btn" autoFocus onClick={closeConfirmation}>
                Close
              </button>
            </div>
          </>
        ) : confirm?.action === 'reuse' ? (
          <StartEntry
            heading={id + '-confirmation'}
            entry={confirm.entry}
            from={confirm.from}
            current={current}
            space={versioned ? space : undefined}
            unfinished={unfinished}
            start={startEntry}
            cancel={() => setConfirm(undefined)}
          />
        ) : reviewing ? (
          <>
            <h2 id={id + '-confirmation'}>Review browser draft</h2>
            <h3 id={id + '-copy-description'}>{copyTitle(reviewing)}</h3>
            <div className="routine-fields">
              {reviewing.editor.fields.map(({ id, label, value }) => (
                <label key={id}>
                  <span>{label}</span>
                  <textarea readOnly rows={2} value={value} />
                </label>
              ))}
              <label>
                <span>Output</span>
                <textarea readOnly rows={6} value={reviewing.editor.output} />
              </label>
            </div>
            {unfinished && <p>After reopening this draft, find your current draft in Draft recovery.</p>}
            {busy && <p>Finish the current save, removal or Codex draft before reopening.</p>}
            {recoveryNotice && <p role="alert">{recoveryNotice.text}</p>}
            <div className="routine-actions">
              <button
                className="btn"
                type="button"
                onClick={() => {
                  setRecoveryNotice(undefined)
                  setConfirm({ action: 'discard-draft', copy: reviewing })
                }}
              >
                Discard draft
              </button>
              <button className="btn" type="button" onClick={closeConfirmation}>
                Close
              </button>
              <button
                className="btn primary"
                type="button"
                disabled={busy}
                onClick={() => resumeDraft(reviewing)}
              >
                Reopen draft
              </button>
            </div>
          </>
        ) : viewed ? (
          <>
            <h2 id={id + '-confirmation'}>Saved entry</h2>
            <h3>{viewed.title}</h3>
            <div className="routine-fields">
              {entryFields(viewed, versionOf(viewed)).map(({ label, value }) => (
                <label key={label}>
                  <span>{label}</span>
                  <textarea readOnly rows={2} value={value} />
                </label>
              ))}
              <label>
                <span>Output</span>
                <textarea readOnly rows={6} value={viewed.output} />
              </label>
            </div>
            <div className="routine-actions">
              <button className="btn" type="button" onClick={() => setConfirm(undefined)}>
                Close
              </button>
              {startButton(viewed)}
              {!busy &&
                (viewed.revision ?? 1) === revision &&
                history.some((row) => row.id === viewed.id) && (
                  <button
                    className="btn primary"
                    type="button"
                    onClick={() => {
                      setConfirm(undefined)
                      switchEntry(viewed)
                    }}
                  >
                    Open entry
                  </button>
                )}
              <button className="btn" type="button" onClick={() => exportOutput(viewed, true)}>
                <Download size={15} aria-hidden="true" /> Save a copy
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id={id + '-confirmation'}>
              {removing
                ? 'Remove saved entry?'
                : replacing
                  ? replacementTitle
                  : opening
                    ? 'Open saved entry?'
                    : discarding
                      ? 'Discard this browser draft?'
                      : 'Clear this draft?'}
            </h2>
            <p id={discarding || replacing ? id + '-copy-description' : undefined}>
              {replacing && draftWarning && (
                <>
                  {draftWarning} The draft may contain outdated details. Your current inputs will stay as they
                  are.{' '}
                </>
              )}
              {removing
                ? `“${targetTitle}” will be removed from history.`
                : replacing
                  ? hasWriting && 'Use the Codex draft in place of the current title and output.'
                  : opening
                    ? `Open “${targetTitle}” and keep your current draft in Draft recovery.`
                    : discarding
                      ? `Remove “${copyTitle(confirm.copy)}” from browser recovery.`
                      : 'Discard the current draft and start a new entry.'}
            </p>
            {opening && openError && (
              <p role="alert">
                Relay couldn’t keep your draft on this device. Your current entry is still open.
              </p>
            )}
            <div className="routine-actions">
              <button className="btn" type="button" onClick={closeConfirmation}>
                Cancel
              </button>
              {confirm?.action === 'open' && startButton(confirm.entry)}
              <button className="btn primary" type="button" onClick={finishConfirmation}>
                {removing
                  ? 'Remove entry'
                  : replacing
                    ? replacementAction
                    : opening
                      ? 'Open entry'
                      : discarding
                        ? 'Discard draft'
                        : 'Clear draft'}
              </button>
            </div>
          </>
        )}
      </dialog>
    </section>
  )
}
