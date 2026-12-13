import { useId, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft, Search, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import { status, statuses } from '../model'
import type { Project, Worker } from '../types'
import './desk-finder.css'

type Props = {
  project: Project
  profile?: (worker: Worker) => string | undefined
  workers: Worker[]
  relation: (worker: Worker) => string | undefined
  jump: (id: string) => void
  close: () => void
}

export function DeskFinder({ project, profile, workers, relation, jump, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  // Keep the keyboard target stable across incoming updates, even if a lead
  // change reorders desks or an archive removes the highlighted result.
  const [selected, setSelected] = useState(workers[0]?.id)
  function matches(value: string) {
    const query = value.trim().toLowerCase()
    if (!query) return workers
    const terms = query.split(/\s+/)
    const rank = (w: Worker) => {
      const name = w.name.toLowerCase()
      return name === query ? 0 : name.startsWith(query) ? 1 : 2
    }
    return workers
      .filter((w) => {
        const text = [w.name, w.role, profile?.(w)].join(' ').toLowerCase()
        return terms.every((term) => text.includes(term))
      })
      .sort((a, b) => rank(a) - rank(b))
  }
  const results = matches(query)
  const index = results.findIndex((w) => w.id === selected)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    input.current?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  return (
    <dialog
      ref={dialog}
      className="desk-finder"
      aria-label="Find agent"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div>
        <div className="desk-query">
          <Search size={17} />
          <input
            ref={input}
            value={query}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-label="Find agent by name or role"
            aria-description={profile ? 'You can also search by provider or profile.' : undefined}
            aria-expanded="true"
            aria-controls={id}
            aria-autocomplete="list"
            aria-activedescendant={index >= 0 ? id + '-' + index : undefined}
            placeholder={profile ? 'Name, role or profile' : 'Agent name or role'}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelected(matches(e.target.value)[0]?.id)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                if (index >= 0 && !e.repeat) jump(results[index].id)
              }
              if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && results.length) {
                e.preventDefault()
                const next =
                  e.key === 'ArrowDown'
                    ? (index + 1) % results.length
                    : index <= 0
                      ? results.length - 1
                      : index - 1
                setSelected(results[next].id)
              }
            }}
          />
          <button className="icon-btn" aria-label="Close agent finder" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div ref={list} id={id} role="listbox" aria-label="Agent desks">
          {results.map((w, i) => {
            const state = status(project, w)
            const scope = relation(w)
            const account = profile?.(w)
            return (
              <button
                id={id + '-' + i}
                key={w.id}
                role="option"
                aria-label={[w.name, w.role, statuses[state], scope].filter(Boolean).join(' · ')}
                aria-description={account}
                aria-selected={i === index}
                tabIndex={-1}
                onClick={() => jump(w.id)}
              >
                <Avatar size={27} skin={w.skin} />
                <span>
                  <strong>{w.name}</strong>
                  {w.role}
                  {account && <small dir="auto">{account}</small>}
                  {scope && <small>{scope}</small>}
                </span>
                <span className={'pill ' + state}>
                  <i />
                  {statuses[state]}
                </span>
              </button>
            )
          })}
        </div>
        <div className="desk-find-hint" role="status">
          {!results.length ? (
            'No matching agents'
          ) : index < 0 ? (
            'Agent unavailable. Choose another.'
          ) : (
            <>
              {results.length} {results.length === 1 ? 'agent' : 'agents'}
              <span>
                <CornerDownLeft size={13} />
                Jump to desk
              </span>
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
