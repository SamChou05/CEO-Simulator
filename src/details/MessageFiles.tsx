import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { FileCode2, FolderSearch, Pin } from 'lucide-react'
import { validCheckoutId } from '../../server/files/scope.mjs'
import { agentLabel } from '../agentLabel'
import { FindDialog } from '../FindDialog'
import { pathChoices } from '../files/pathChoices'
import { replyCheckout } from '../files/replyPath'
import { unique } from '../records'
import { usePanel } from './context'
import './message-files.css'

type Checkout = NonNullable<ReturnType<typeof replyCheckout>>
type Result = {
  query: string
  complete?: boolean
  rows: Awaited<ReturnType<typeof pathChoices>>
  notice?: string
}

function Browse({
  checkout,
  name,
  add,
  close,
}: {
  checkout: Checkout
  name: string
  add: (path: string) => void
  close: () => void
}) {
  const { p, act } = usePanel()
  const dialog = useRef<HTMLDialogElement>(null)
  const scope = useRef<string>(undefined)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<Result>()
  const term = query.trim().toLowerCase()
  const active =
    result && (result.query === term || (result.complete && term.includes(result.query))) ? result : undefined
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (active) return
    let cancelled = false
    async function listPaths() {
      if (!dialog.current?.open) return
      try {
        const data = await act('listFiles', {
          worker: checkout.source,
          query: term,
          checkoutId: scope.current,
        })
        if (cancelled) return
        if (
          !validCheckoutId(data.checkoutId) ||
          data.branch !== checkout.branch ||
          (scope.current && scope.current !== data.checkoutId)
        ) {
          setResult({ query: term, notice: 'Checkout changed. Reopen the picker.', rows: [] })
          return
        }
        scope.current = data.checkoutId
        const rows = await pathChoices(p, checkout.source, data, term)
        // Never insert a name which would become two paths in the plain-text field.
        if (!cancelled)
          setResult({
            query: term,
            complete: data.truncated === false,
            rows: rows.filter((row) => !/,\s/.test(row.path) && row.path.trim() === row.path),
          })
      } catch {
        if (!cancelled) setResult({ query: term, notice: 'Unable to list files in this checkout.', rows: [] })
      }
    }
    const timer = setTimeout(listPaths, term ? 175 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [term, active])
  const matches = active?.rows.filter(({ path }) => path.toLowerCase().includes(term)) ?? []
  function choose(path: string) {
    if (!dialog.current?.open || !matches.some((row) => row.path === path)) return
    dialog.current.close()
    add(path)
  }
  return (
    <FindDialog
      dialog={dialog}
      label="Add a file path"
      searchLabel="Find a file in the sender checkout"
      placeholder="Filter by file name or path"
      closeLabel="Close file picker"
      reset={close}
      query={query}
      setQuery={(v) => setQuery(v.slice(0, 256))}
      context={
        <div className="message-path-head">
          <strong>Add a file path</strong>
          <span>
            <bdi>{name}</bdi> · <bdi>{checkout.branch}</bdi>
          </span>
          <span>Only the path goes into your message.</span>
        </div>
      }
      chooseOnly={matches.length === 1 && active?.complete ? () => choose(matches[0].path) : undefined}
    >
      {!active ? (
        <p role="status">Finding files…</p>
      ) : !matches.length ? (
        <p role="status">{active.notice || 'No matching files.'}</p>
      ) : (
        <>
          {matches.slice(0, 40).map(({ path, pinned }) => (
            <button
              key={path}
              type="button"
              className="message-path-choice"
              onClick={() => choose(path)}
              title={path}
              aria-label={'Add path · ' + path}
            >
              {pinned ? <Pin size={14} aria-label="Pinned" /> : <FileCode2 size={14} aria-hidden />}
              <bdi dir="ltr">{path}</bdi>
            </button>
          ))}
          {(!active.complete || matches.length > 40) && (
            <p>Showing the first matches. Refine your search to see more.</p>
          )}
        </>
      )}
    </FindDialog>
  )
}

export function MessageFiles({
  from,
  initial = '',
  edit,
  enabled,
}: {
  from: string
  initial?: string
  edit: () => void
  enabled: boolean
}) {
  const { p, snapshot, foreground, busy } = usePanel()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [files, change] = useState(initial)
  const [picker, show] = useState<string>()
  const sender = enabled && unique(p.workers, from)
  const checkout = sender && replyCheckout(p, from)
  const target =
    checkout && snapshot?.projects.filter((v) => v.id === p.id).length === 1 ? checkout.target : undefined
  const visible = !!target && target === picker && foreground !== false && !busy
  useLayoutEffect(() => {
    if (!visible && picker) show(undefined)
  }, [visible, picker])
  function add(path: string) {
    if (!visible || !input.current) return
    edit()
    const base = files.trimEnd()
    const next = base ? base + (base.endsWith(',') ? ' ' : ', ') + path : path
    change(next)
    show(undefined)
    input.current.focus()
  }
  return (
    <div className="rd-field">
      <div className="message-files-title">
        <label htmlFor={id}>Relevant files</label>
        {target && (
          <button
            type="button"
            className="rd-link"
            aria-haspopup="dialog"
            title="Add a path from the sender’s checkout"
            onClick={() => show(target)}
          >
            <FolderSearch size={14} aria-hidden />
            Find file
          </button>
        )}
      </div>
      <input
        ref={input}
        id={id}
        name="files"
        value={files}
        placeholder="src/types/user.ts"
        data-workspace-draft={files !== initial ? 'message' : undefined}
        onKeyDown={(event) => {
          // Finishing a file reference must not implicitly activate Send.
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
        }}
        onChange={(event) => change(event.currentTarget.value)}
      />
      {visible && sender && checkout && (
        <Browse
          checkout={checkout}
          name={agentLabel(p.workers, sender) ?? sender.name}
          add={add}
          close={() => show(undefined)}
        />
      )}
    </div>
  )
}
