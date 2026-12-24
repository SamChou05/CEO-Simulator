import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BookmarkPlus, Download } from 'lucide-react'
import { titles } from './Work'
import { downloadLayout, shareableName, suggestedName } from './workspaceLayoutFile'
import { type Layout, type useLayoutLibrary } from './workspaceLayoutsStore'
import { guardEnterRepeat } from './workspaceLayoutKeys'

export type Transfer = { kind: 'import' | 'export'; layout: Layout }

export function LayoutTransfer({
  transfer: { kind, layout },
  library: { layouts, isCurrent, add },
  mapKey,
  finish,
  children,
}: {
  transfer: Transfer
  library: ReturnType<typeof useLayoutLibrary>
  mapKey: string
  finish: (status?: string) => void
  children: ReactNode
}) {
  const importing = kind === 'import'
  const [name, setName] = useState(() =>
    importing
      ? suggestedName(layout.name, layouts ?? [])
      : shareableName(layout.name)
        ? layout.name
        : titles[layout.page] + ' layout',
  )
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
    input.current?.form?.scrollIntoView({ block: 'nearest' })
  }, [])
  const title = name.trim()
  const taken = (value: string) =>
    layouts?.some((row) => row.name.trim().toLowerCase() === value.toLowerCase())
  const changed = 'Saved layouts changed. Cancel and try again with the latest layouts.'
  function issue() {
    if (!title) return 'Enter a name for this layout.'
    if (!importing) {
      if (!shareableName(title)) return 'Use a simple name without paths, addresses or IDs.'
      const current = layouts?.find((row) => row.id === layout.id)
      if (JSON.stringify(current) !== JSON.stringify(layout)) return changed
    } else {
      if (layout.map && layout.map.key !== mapKey) return 'The Map changed. Cancel and select the file again.'
      if (layouts?.some((row) => row.id === layout.id)) return changed
      if (taken(title)) return 'That name is already in use. Choose a different name.'
    }
  }
  const warning = issue()

  function submit() {
    if (!layouts || warning) return
    try {
      if (!isCurrent()) return setError(changed)
      if (importing) {
        if (!add({ ...layout, name: title })) return setError(changed)
        finish('Added “' + title + '”. Choose Restore when you’re ready to use it.')
      } else {
        downloadLayout(layout, title)
        finish('Prepared “' + title + '” for download.')
      }
    } catch {
      setError(
        importing ? 'Could not save the layout. Check browser storage.' : 'Could not download this layout.',
      )
    }
  }

  return (
    <form
      className="layout-transfer"
      aria-label={importing ? 'Import preview' : 'Export preview'}
      onKeyDown={(event) => {
        guardEnterRepeat(event)
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          finish()
        }
      }}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="layout-file-summary">{children}</div>
      <p>
        {importing
          ? 'Save a copy in this browser. Your current view stays open.'
          : 'Check the name before sharing. The file includes only this name and display settings.'}
        {layout.map &&
          (importing
            ? ' Map settings apply to this project and mission. Agent positions stay in place.'
            : ' Map groups and agent positions stay here.')}
      </p>
      <label>
        {importing ? 'Save as' : 'Name in file'}
        <input
          ref={input}
          maxLength={60}
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setError('')
          }}
        />
      </label>
      {warning || error ? (
        <p role="alert">{warning || error}</p>
      ) : importing && taken(layout.name) ? (
        <p>
          “<bdi>{layout.name}</bdi>” already exists. Both layouts will be kept.
        </p>
      ) : null}
      <div className="layout-file-actions">
        <button type="button" className="btn" onClick={() => finish()}>
          Cancel
        </button>
        <button className="btn primary" disabled={!!warning}>
          {importing ? (
            <>
              <BookmarkPlus size={15} aria-hidden /> Add layout
            </>
          ) : (
            <>
              <Download size={15} aria-hidden /> Download JSON
            </>
          )}
        </button>
      </div>
    </form>
  )
}
