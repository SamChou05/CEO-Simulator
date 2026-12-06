import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { AtSign, FileText, Pin } from 'lucide-react'
import { validCheckoutId } from '../../server/files/scope.mjs'
import { lineChoices, matchesPin, pathChoices, stillPinned } from '../files/pathChoices'
import { threadTarget } from '../files/threadTask'
import type { useChatDraft } from '../localDrafts'
import { unique } from '../records'
import type { Worker } from '../types'
import { usePanel } from './context'
import './thread-paths.css'

const trigger = '@file:'
const lineTrigger = '@line:'
type Edit = { start: number; end: number; text: string; target: string }
type Token = Edit & { key: string }
type Row = { path: string; pinned: boolean } | Awaited<ReturnType<typeof lineChoices>>[number]
type Results = { token: Token; rows: Row[]; completeQuery?: string; notice?: string }

// Never infer a request from draft text alone. Only a sequence of typed
// characters starting at a word boundary, or the visible button, arms it.
function editToken(e: ChangeEvent<HTMLTextAreaElement>, target: string, prior?: Token): Edit | undefined {
  const event = e.nativeEvent as InputEvent
  const { value: text, selectionStart: end, selectionEnd } = e.currentTarget
  if (event.isComposing || end !== selectionEnd) return
  const typed = event.inputType === 'insertText' && event.data?.length === 1
  const erased = event.inputType === 'deleteContentBackward'
  if (typed && event.data === '@' && (end === 1 || /\s/.test(text[end - 2])))
    return { start: end - 1, end, text, target }
  if (!prior || (!typed && !erased) || end !== prior.end + (typed ? 1 : -1)) return
  const { start } = prior
  const token = text.slice(start, end)
  if (
    !token ||
    token.length > trigger.length + 256 ||
    /\s/.test(token) ||
    ![trigger, lineTrigger].some((prefix) => prefix.startsWith(token) || token.startsWith(prefix))
  )
    return
  return { start, end, text, target }
}

export function useThreadPaths(
  worker: Worker,
  draft: ReturnType<typeof useChatDraft>,
  input: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  edit: (value: string) => void,
) {
  const { p, snapshot, act, foreground } = usePanel()
  const branch = worker.cwd ? worker.branch : p.branch
  const owner =
    enabled &&
    foreground !== false &&
    (p.demo || branch) &&
    !draft.retry &&
    !draft.changed &&
    !p.activityStale &&
    !p.storageHold &&
    (!snapshot || unique(snapshot.projects, p.id) === p) &&
    threadTarget(p, worker.id)
  const target = owner ? JSON.stringify([owner, worker.accountId, worker.provider, worker.codex]) : undefined
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const pending = useRef<Edit>(undefined)
  const caret = useRef<{ text: string; at: number }>(undefined)
  const [token, setToken] = useState<Token>()
  const [results, setResults] = useState<Results>()
  const [index, setIndex] = useState(0)
  const checkout = useRef<string>(undefined)
  const current =
    token && token.target === target && token.key === draft.intentKey && token.text === draft.text
      ? token
      : undefined
  const active = current && current.end - current.start >= trigger.length ? current : undefined

  const lines = active?.text.startsWith(lineTrigger, active.start) ?? false
  const verifying = useRef<Token>(undefined)
  const [checking, setChecking] = useState(false)
  useLayoutEffect(
    () => () => {
      verifying.current = undefined
    },
    [active],
  )

  function dismiss() {
    verifying.current = undefined
    setChecking(false)
    pending.current = undefined
    setToken(undefined)
    setResults(undefined)
    checkout.current = undefined
  }

  // The existing draft store gives every edit a new intent. Bind the token
  // to that exact intent, including when another tab writes identical text.
  useLayoutEffect(() => {
    const next = pending.current
    const position = caret.current
    pending.current = undefined
    caret.current = undefined
    setChecking(false)
    setIndex(0)
    if (next && next.target === target && next.text === draft.text && draft.intentKey)
      setToken({ ...next, key: draft.intentKey })
    else dismiss()
    if (position?.text === draft.text && target && input.current === document.activeElement)
      input.current?.setSelectionRange(position.at, position.at)
  }, [target, draft.intentKey, draft.text])

  function valid(token: Token) {
    const el = input.current
    return (
      el &&
      document.activeElement === el &&
      el.getClientRects().length &&
      !el.closest('[inert]') &&
      el.value === token.text &&
      el.selectionStart === token.end &&
      el.selectionEnd === token.end &&
      draft.copyForTask()?.key === token.key
    )
  }
  // Narrow a complete list locally for this open picker only. Broader
  // queries and capped lists still need a checked lookup in the same tree.
  const query = active?.text.slice(active.start + trigger.length, active.end) || ''
  const match = query.toLowerCase()
  const result =
    active &&
    results &&
    results.token.text.startsWith(lineTrigger, results.token.start) === lines &&
    (results.token === active ||
      (results.completeQuery !== undefined && match.includes(results.completeQuery)))
      ? results
      : undefined
  useEffect(() => {
    if (!active || result) return
    let cancelled = false
    const timer = setTimeout(async () => {
      if (!valid(active)) return
      const workerId = worker.cwd ? worker.id : ''
      try {
        const list = await act('listFiles', { worker: workerId, query, checkoutId: checkout.current })
        if (cancelled || !valid(active)) return
        if (
          !validCheckoutId(list.checkoutId) ||
          (checkout.current && list.checkoutId !== checkout.current) ||
          (!p.demo && list.branch !== branch)
        ) {
          setResults({ token: active, rows: [], notice: 'Checkout changed. Reopen the picker.' })
          return
        }
        checkout.current = list.checkoutId
        const rows = lines
          ? await lineChoices(p, workerId, list)
          : await pathChoices(p, workerId, list, match)
        if (cancelled || !valid(active)) return
        setResults({ token: active, rows, completeQuery: list.truncated === false ? match : undefined })
      } catch {
        if (!cancelled && valid(active))
          setResults({ token: active, rows: [], notice: 'Unable to list files in this checkout.' })
      }
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [active, result])

  const rows = result?.rows.filter(({ path }) => path.toLowerCase().includes(match)).slice(0, 8) || []
  const notice = checking
    ? 'Verifying pinned lines…'
    : !result
      ? 'Finding files…'
      : result.notice || (!rows.length && (lines ? 'No matching pinned lines.' : 'No matching files.'))
  useLayoutEffect(() => {
    const row = menu.current?.children[index] as HTMLElement | undefined
    if (row && menu.current) {
      const top = row.offsetTop
      const bottom = top + row.offsetHeight
      if (top < menu.current.scrollTop) menu.current.scrollTop = top
      else if (bottom > menu.current.scrollTop + menu.current.clientHeight)
        menu.current.scrollTop = bottom - menu.current.clientHeight
    }
  }, [index, result, active])

  function insert(path: string) {
    if (!active || !valid(active)) return dismiss()
    const text = active.text.slice(0, active.start) + path + active.text.slice(active.end)
    caret.current = { text, at: active.start + path.length }
    dismiss()
    edit(text)
  }

  async function choose(row: Row) {
    if (!('pin' in row)) return insert(row.path)
    if (!active || !valid(active) || !checkout.current || verifying.current) return
    setIndex(rows.indexOf(row))
    verifying.current = active
    setChecking(true)
    const currentSelection = () => verifying.current === active && valid(active)
    try {
      if (stillPinned(row.scope, row.pin)) {
        const source = await act('readFile', {
          worker: worker.cwd ? worker.id : '',
          path: row.path,
          checkoutId: checkout.current,
        })
        if (
          currentSelection() &&
          (await matchesPin(source, row.pin)) &&
          currentSelection() &&
          stillPinned(row.scope, row.pin)
        ) {
          insert(row.citation)
          return
        }
      }
    } catch {
      // A checkout change or unavailable preview invalidates the selection.
    }
    if (currentSelection()) {
      verifying.current = undefined
      setChecking(false)
      setResults({
        token: active,
        rows: [],
        notice: 'Could not verify these pinned lines. Reopen the picker.',
      })
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active || e.nativeEvent.isComposing || e.shiftKey) return false
    // A send chord while the picker owns Enter must never submit a query.
    if (e.key !== 'Enter' && (e.altKey || e.metaKey || e.ctrlKey)) return false
    if (e.key === 'Escape') dismiss()
    else if (e.key === 'Enter' || (e.key === 'Tab' && rows[index])) {
      if (rows[index] && !e.repeat && !(lines && (e.altKey || e.ctrlKey || e.metaKey)))
        void choose(rows[index])
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && rows.length) {
      if (!verifying.current) setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length)
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  return {
    onKeyDown,
    edited(e: ChangeEvent<HTMLTextAreaElement>) {
      pending.current = target ? editToken(e, target, current) : undefined
    },
    input: {
      onBlur: dismiss,
      onCompositionStart: dismiss,
      onPaste: dismiss,
      onDrop: dismiss,
      onSelect() {
        const el = input.current
        if (
          current &&
          el?.value === current.text &&
          (el.selectionStart !== current.end || el.selectionEnd !== current.end)
        )
          dismiss()
      },
      ...(active && {
        'aria-controls': id,
        'aria-autocomplete': 'list' as const,
        'aria-activedescendant': rows[index] ? id + '-' + index : undefined,
        'aria-describedby': id + '-hint ' + id + '-help',
      }),
    },
    button: target && !draft.text && (
      <button
        className="rd-icon"
        type="button"
        aria-label="Insert file path"
        title="Insert a file path (@file:) or type @line: for pinned lines"
        onClick={() => {
          draft.localCommand(() => {
            input.current?.focus()
            pending.current = { start: 0, end: trigger.length, text: trigger, target }
            edit(trigger)
            return false
          })
        }}
      >
        <AtSign size={16} />
      </button>
    ),
    list: active && (
      <div className="rd-command-popup rd-path-popup">
        <div className="rd-command-hint" id={id + '-hint'}>
          <div className="rd-ellipsis" title={branch}>
            <strong>{lines ? 'Pinned lines' : 'File path'}</strong> ·{' '}
            {worker.cwd ? worker.name : 'Shared checkout'}
            {branch && !p.demo && ' · ' + branch}
          </div>
          {notice && <div role="status">{notice}</div>}
        </div>
        <div
          role="listbox"
          aria-busy={checking || undefined}
          aria-label={lines ? 'Pinned lines' : 'File paths'}
          id={id}
          ref={menu}
        >
          {rows.map((row, i) => (
            <button
              key={'citation' in row ? row.citation : row.path}
              type="button"
              role="option"
              id={id + '-' + i}
              tabIndex={-1}
              title={'citation' in row ? row.citation : row.path}
              aria-selected={i === index}
              aria-disabled={checking || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void choose(row)}
            >
              {row.pinned ? <Pin size={14} /> : <FileText size={14} />}
              <bdi>{'citation' in row ? row.citation : row.path}</bdi>
            </button>
          ))}
        </div>
        <div className="rd-command-help" id={id + '-help'}>
          {rows.length
            ? lines
              ? '↑↓ Choose · Tab or Enter verifies and inserts · Esc cancels'
              : '↑↓ Choose · Tab or Enter inserts · Esc cancels'
            : 'Type a filename · Esc keeps plain text'}
        </div>
      </div>
    ),
  }
}
