import { useLayoutEffect, useRef, useState } from 'react'
import { BookmarkPlus, Copy, Download, Pencil, Trash2, Upload, X } from 'lucide-react'
import type { Prefs } from './preferences'
import { layoutColors, workspaceTones } from './workspaceColors'
import { titles } from './Work'
import { captureMapView, groupSize, layerName, useVisibleMapGroup } from './office/mapVisit'
import { readMapArrangement } from './office/mapArrangeStore'
import { docks, readMapLook } from './office/mapAppearanceStore'
import { readMapZoom } from './office/mapZoomStore'
import { readTerminalDock } from './terminal/terminalDock'
import { readFilesDock } from './FilesDock'
import {
  appearance,
  useLayoutLibrary,
  valid,
  type Layout,
  type LayoutControls,
} from './workspaceLayoutsStore'
import { newIntentKey } from './useIntentKey'
import { StarterLayouts } from './workspaceLayoutsStarters'
import { builderOverride } from './missions/builderStyleStore'
import { readLayoutFile } from './workspaceLayoutFile'
import { LayoutTransfer, type Transfer } from './workspaceLayoutsTransfer'
import './workspaceLayouts.css'

function Preview({ layout }: { layout: Layout }) {
  const { prefs, page, focusMode } = layout
  const feed = !focusMode && prefs.feed && (page === 'office' || page === 'list')
  const look = layout.map?.look
  const panel = look && !look.collapsed ? (look.dock ?? 'right') : undefined
  const { palette } = layoutColors(prefs)
  const color = `light-dark(${workspaceTones(prefs, false).accent}, ${workspaceTones(prefs, true).accent})`
  const colorScheme = prefs.theme === 'system' ? 'light dark' : prefs.theme
  return (
    <span className="layout-preview" data-palette={palette} aria-hidden style={{ color, colorScheme }}>
      {!focusMode && prefs.sidebar && (
        <i
          style={{
            order: prefs.sidebarSide === 'right' ? 1 : undefined,
            width: (prefs.sidebarWidth ?? 230) / 29,
          }}
        />
      )}
      <span className="layout-canvas" data-panel={panel}>
        <b />
        {panel && (
          <i
            style={{
              flexBasis:
                panel === 'bottom' ? (look?.inspectorHeight ?? 240) / 34 : (look?.inspectorWidth ?? 320) / 38,
            }}
          />
        )}
      </span>
      {feed && <i />}
    </span>
  )
}

function panelSummary({ map, prefs }: Layout) {
  const look = map?.look
  const chat = prefs.dock ? 'Docked chat ' + (prefs.chatSide ?? 'right') : 'Floating chat'
  if (!look) return chat
  return (look.collapsed ? 'Connections hidden' : docks[look.dock ?? 'right'] + ' panel') + ' · ' + chat
}

function LayoutSummary({ layout, mapKey, review }: { layout: Layout; mapKey: string; review?: string }) {
  return (
    <>
      <Preview layout={layout} />
      <div className="layout-details">
        <strong dir="auto">{review ?? layout.name}</strong>
        <small>
          {titles[layout.page]}
          {layout.map?.view &&
            ' · ' + layerName(review ? { ...layout.map.view, group: undefined } : layout.map.view)}
          {' · '}
          {layout.focusMode
            ? 'Focus mode'
            : layout.prefs.density === 'compact'
              ? 'Compact'
              : 'Comfortable'} · {panelSummary(layout)}
          {layout.files?.frame?.floating
            ? ' · Floating Files (' + layout.files.frame.width + ' × ' + layout.files.frame.height + ' px)'
            : layout.files && ' · Files ' + layout.files.side + ' (' + layout.files.width + ' px)'}
          {layout.terminal?.dock && ' · Bottom terminal'}
          {layout.prefs.uiMode === 'simple' && ' · Simple mode'}
          {layout.builder && ' · Custom workflow canvas'}
        </small>
        {review && (
          <small>
            {layout.prefs.palette ?? 'Classic'} · {layout.prefs.theme} theme ·{' '}
            {layout.prefs.customAccent ?? layout.prefs.color}
            {layout.map?.zoom &&
              (layout.map.zoom === 'fit' ? ' · Fit to view' : ' · ' + layout.map.zoom + '% zoom')}
          </small>
        )}
        {!review && layout.map?.view?.group && layout.map.key !== mapKey && (
          <small className="layout-scope">Open the original project and mission filter to restore.</small>
        )}
      </div>
    </>
  )
}

function capture(
  prefs: Prefs,
  workspace: LayoutControls,
  name: string,
  includeGroup: boolean,
  id: string = newIntentKey(),
): Layout {
  const { page, focusMode, sidebar, mapKey } = workspace
  return {
    id,
    name,
    page,
    focusMode,
    prefs: appearance({ ...prefs, feed: workspace.feed }, sidebar),
    builder: builderOverride(),
    terminal: readTerminalDock(),
    files: readFilesDock(),
    map:
      page === 'map'
        ? {
            key: mapKey,
            positions: readMapArrangement(mapKey),
            view: captureMapView(mapKey, includeGroup),
            zoom: readMapZoom(mapKey),
            look: readMapLook(),
          }
        : undefined,
  }
}

type Edit = { original: Layout; name: string; mode: 'rename' | 'replace' | 'copy' }

export function WorkspaceLayouts({
  prefs,
  workspace,
  keepSettings,
  focusLayouts,
  onDraftChange,
}: {
  prefs: Prefs
  workspace: LayoutControls
  keepSettings: boolean
  focusLayouts?: boolean
  onDraftChange?: (dirty: boolean) => void
}) {
  const library = useLayoutLibrary()
  const { layouts, write, isCurrent, temporary } = library
  const picker = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const [reading, setReading] = useState(false)
  const [transfer, setTransfer] = useState<Transfer>()
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [editing, edit] = useState<Edit>()
  const copying = editing?.mode === 'copy'
  const replacing = editing?.mode === 'replace'
  const currentGroup = useVisibleMapGroup(workspace.mapKey)
  const group = workspace.page === 'map' && (!editing || replacing) ? currentGroup : undefined
  const [included, include] = useState<string>()
  const originalGroup = editing?.original.map?.view?.group
  const version = group && JSON.stringify([workspace.mapKey, group])
  if (included && included !== version) include(undefined)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (!focusLayouts) return
    input.current?.focus()
    input.current?.closest('section')?.scrollIntoView({ block: 'start' })
  }, [focusLayouts])
  const title = (editing?.name ?? name).trim()
  const duplicate = layouts?.some(
    (row) => (copying || row.id !== editing?.original.id) && row.name.toLowerCase() === title.toLowerCase(),
  )
  const current = editing && layouts?.find((row) => row.id === editing.original.id)
  const stale = editing && JSON.stringify(current) !== JSON.stringify(editing.original)
  const dirty = !editing || copying || replacing || title !== editing.original.name
  const busy = !!editing || !!transfer || reading
  const drafting = !!name || busy
  const keepOpen = keepSettings || drafting
  useLayoutEffect(() => onDraftChange?.(drafting), [drafting, onDraftChange])
  useLayoutEffect(() => {
    if (!editing) return
    input.current?.focus()
    input.current?.select()
    input.current?.closest('form')?.scrollIntoView({ block: 'nearest' })
  }, [editing?.original.id])
  useLayoutEffect(() => {
    if (reading || transfer || !returnFocus.current) return
    const target = returnFocus.current
    returnFocus.current = null
    if (target.isConnected) target.focus()
    else input.current?.focus()
  }, [reading, transfer])

  async function readFile(file: File) {
    setReading(true)
    setStatus('')
    setDeleting('')
    setError('')
    try {
      const layout = await readLayoutFile(file, workspace.mapKey)
      setTransfer({ kind: 'import', layout })
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setReading(false)
    }
  }

  function beginEdit(original: Layout, mode: 'copy' | 'rename') {
    include(undefined)
    setStatus('')
    setError('')
    setDeleting('')
    edit({ original, mode, name: mode === 'copy' ? '' : original.name })
  }

  function cancel() {
    include(undefined)
    setError('')
    setStatus('')
    edit(undefined)
    input.current?.focus()
  }

  function commit(change: 'save' | 'restore' | 'remove', row?: Layout) {
    if (!layouts) return
    setError('')
    setStatus('')
    try {
      const changed = () =>
        setError('Saved layouts changed in another tab. Check the latest layouts before trying again.')
      if (change === 'save') {
        if (!title || duplicate) return
        if (editing && (stale || !dirty)) return
        const item =
          editing && !replacing
            ? { ...editing.original, id: copying ? newIntentKey() : editing.original.id, name: title }
            : capture(prefs, workspace, title, !!included, editing?.original.id)
        if (included && included !== JSON.stringify([workspace.mapKey, item.map?.view?.group])) {
          setError('The Map group changed. Review the current group before saving.')
          return
        }
        if (!valid(item)) {
          setError('Check the appearance and pane sizes before saving this layout.')
          return
        }
        if (editing && !copying) {
          if (!write(layouts.map((row) => (row.id === item.id ? item : row)))) return changed()
          setStatus('Updated “' + title + '”.')
        } else {
          if (!write([item, ...layouts])) return changed()
          if (!copying) setName('')
          setStatus('Added “' + title + '”. Find it by name in Quick search.')
        }
        edit(undefined)
        include(undefined)
      } else if (change === 'remove' && row) {
        if (!write(layouts.filter((item) => item.id !== row.id))) return changed()
        setStatus('Removed “' + row.name + '”.')
      } else if (row) {
        if (!isCurrent()) return changed()
        if (workspace.restore(row, keepOpen)) {
          include(undefined)
          setStatus('Restored “' + row.name + '”.')
        } else setError('Could not restore the layout. Check the available browser storage.')
      }
      setDeleting('')
    } catch {
      setError('Could not access browser storage. Check the available space and try again.')
    }
  }

  const starters = <StarterLayouts prefs={prefs} workspace={workspace} keepSettings={keepOpen} />
  if (!layouts)
    return (
      <>
        {starters}
        <p role="alert">Relay could not read saved layouts in this browser.</p>
      </>
    )
  return (
    <>
      {starters}
      <section
        className="workspace-layouts"
        aria-label="Saved layouts"
        data-workspace-draft={transfer || name.trim() || (editing && dirty) ? 'layout' : undefined}
      >
        <div className="layout-library-heading">
          <h4>Saved layouts</h4>
          <input
            ref={picker}
            hidden
            type="file"
            aria-label="Workspace layout file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) readFile(file)
            }}
          />
          <button
            type="button"
            className="link"
            hidden={!!transfer}
            disabled={busy}
            onClick={(event) => {
              returnFocus.current = event.currentTarget
              picker.current?.click()
            }}
          >
            <Upload size={14} aria-hidden /> {reading ? 'Reading…' : 'Import layout'}
          </button>
        </div>
        {transfer ? (
          <LayoutTransfer
            transfer={transfer}
            library={library}
            mapKey={workspace.mapKey}
            finish={(message = '') => {
              setTransfer(undefined)
              setStatus(message)
            }}
          >
            <LayoutSummary
              layout={transfer.layout}
              mapKey={workspace.mapKey}
              review={transfer.kind === 'import' ? 'Import layout' : 'Export layout'}
            />
          </LayoutTransfer>
        ) : (
          <>
            <p>
              Save the current view, appearance and panel sizes. Map positions, zoom, layer and message filter
              apply only to the same project and mission. Restoring a layout never opens files or starts a
              shell.
            </p>
            <form
              className={editing ? 'layout-update' : group ? 'layout-capture' : undefined}
              onKeyDown={(event) => {
                if (editing && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.stopPropagation()
                  cancel()
                }
              }}
              onSubmit={(event) => {
                event.preventDefault()
                commit('save')
              }}
            >
              {editing && (
                <strong>
                  {copying ? 'Duplicating' : 'Editing'} “<bdi>{editing.original.name}</bdi>”
                  {originalGroup && ' · Map group of ' + groupSize(originalGroup)}
                </strong>
              )}
              <input
                ref={input}
                aria-label="Layout name"
                placeholder="Layout name"
                value={editing?.name ?? name}
                maxLength={60}
                onChange={(event) => {
                  if (editing) edit({ ...editing, name: event.target.value })
                  else setName(event.target.value)
                  setStatus('')
                  setError('')
                  setDeleting('')
                }}
              />
              {editing && !copying && (
                <label>
                  <input
                    type="checkbox"
                    checked={replacing}
                    onChange={(event) =>
                      edit({ ...editing, mode: event.target.checked ? 'replace' : 'rename' })
                    }
                  />
                  <span>
                    Replace the saved view and appearance with this workspace ({titles[workspace.page]}
                    {workspace.page === 'map' && ' · ' + layerName(captureMapView(workspace.mapKey))})
                  </span>
                </label>
              )}
              {group && (
                <label className="layout-group">
                  <input
                    type="checkbox"
                    checked={!!included}
                    onChange={(event) => include(event.target.checked ? version : undefined)}
                  />
                  <span>
                    Include Map group ({groupSize(group)})
                    <small>
                      {included
                        ? 'Restores these exact agents and group zoom in this project and mission only.'
                        : 'Leave unchecked to save the full Map.'}
                    </small>
                  </span>
                </label>
              )}
              {editing ? (
                <>
                  {replacing && originalGroup && !included && (
                    <span>This replacement removes the saved Map group.</span>
                  )}
                  {stale && (
                    <span role="alert">
                      This layout changed in another tab. Cancel to review the latest version.
                    </span>
                  )}
                  <button type="button" className="btn" onClick={cancel}>
                    Cancel
                  </button>
                  <button className="btn primary" disabled={stale || !dirty || !title || duplicate}>
                    {copying ? 'Duplicate layout' : replacing ? 'Replace layout' : 'Rename layout'}
                  </button>
                </>
              ) : (
                <button className="btn" disabled={reading || !title || duplicate}>
                  <BookmarkPlus size={15} aria-hidden /> Save layout
                </button>
              )}
            </form>
          </>
        )}
        {temporary && <p role="alert">Changes to saved layouts are temporary in this tab.</p>}
        {!transfer && (duplicate || error) && (
          <p role="alert">{error || 'Choose a different layout name.'}</p>
        )}
        {status && <p role="status">{status}</p>}
        {layouts.map((layout) => (
          <div className="layout-row" key={layout.id}>
            <LayoutSummary layout={layout} mapKey={workspace.mapKey} />
            {deleting === JSON.stringify(layout) ? (
              <>
                <button
                  type="button"
                  className="btn"
                  aria-label={'Confirm removal of ' + layout.name}
                  onClick={() => commit('remove', layout)}
                >
                  Remove
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Cancel removal"
                  onClick={() => setDeleting('')}
                >
                  <X size={16} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || (!!layout.map?.view?.group && layout.map.key !== workspace.mapKey)}
                  aria-label={'Restore layout ' + layout.name}
                  onClick={() => commit('restore', layout)}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Edit layout"
                  aria-label={'Edit layout ' + layout.name}
                  disabled={busy}
                  onClick={() => beginEdit(layout, 'rename')}
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Duplicate layout"
                  aria-label={'Duplicate layout ' + layout.name}
                  disabled={busy}
                  onClick={() => beginEdit(layout, 'copy')}
                >
                  <Copy size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Export layout ' + layout.name}
                  title="Export layout"
                  disabled={busy}
                  onClick={(event) => {
                    returnFocus.current = event.currentTarget
                    setDeleting('')
                    setStatus('')
                    setError('')
                    setTransfer({ kind: 'export', layout })
                  }}
                >
                  <Download size={15} aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy}
                  title="Remove layout"
                  aria-label={'Remove layout ' + layout.name}
                  onClick={() => setDeleting(JSON.stringify(layout))}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </div>
        ))}
      </section>
    </>
  )
}
