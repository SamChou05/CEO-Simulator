import { useState } from 'react'
import { Bookmark, Clock3, FileText, Pin, PinOff, X } from 'lucide-react'
import { pinLimit, relativeFile, type LinePin, type useFileShortcuts } from './shortcuts'
import { citationFor } from './excerpts'
import './shortcuts.css'

type Shortcuts = ReturnType<typeof useFileShortcuts>

export function FileIntroduction() {
  return (
    <section className="files-preview">
      <div className="files-notice files-intro">
        <FileText size={25} />
        <strong>Choose a file to preview</strong>
        <span>Pin a file or select lines to bookmark a range. Recent files stay in this tab.</span>
      </div>
    </section>
  )
}

export function PinFile({ path, shortcuts }: { path: string; shortcuts: Shortcuts }) {
  const { pins } = shortcuts
  if (!shortcuts.ready || !relativeFile(path)) return null
  const pinned = pins.paths.includes(path)
  const full = !pinned && pins.paths.length >= pinLimit
  const label = pinned ? 'Unpin file' : 'Pin file'
  const Icon = pinned ? PinOff : Pin
  return (
    <button
      className="icon-btn files-pin"
      title={full ? 'Unpin a file first. Up to ' + pinLimit + ' pins per checkout.' : label}
      aria-label={label}
      aria-pressed={pinned}
      disabled={full}
      onClick={() => pins.change(path, !pinned)}
    >
      <Icon size={15} />
    </button>
  )
}

export function QuickFiles({
  shortcuts,
  available,
  select,
  path,
}: {
  shortcuts: Shortcuts
  available: (path: string) => boolean
  select: (path: string, pin?: LinePin) => void
  path?: string
}) {
  const { pins, recent, lines } = shortcuts
  const [selected, setSelected] = useState<'pins' | 'lines' | 'recent'>('pins')
  const visits = recent.paths.filter((item) => !pins.paths.includes(item) && available(item))
  const sections = [
    { id: 'pins', label: 'Pinned', name: 'Pinned files', icon: Pin, count: pins.paths.length },
    { id: 'lines', label: 'Lines', name: 'Pinned lines', icon: Bookmark, count: lines.items.length },
    { id: 'recent', label: 'Recent', name: 'Recent files', icon: Clock3, count: visits.length },
  ] as const
  const groups = sections.filter((s) => s.count)
  if (!groups.length) return null
  // A long list of files shouldn't push every line pin and recent file
  // out of view. Keep short lists together to avoid an extra click.
  const grouped = groups.length > 1 && pins.paths.length + lines.items.length + visits.length > 3
  const active = groups.find((s) => s.id === selected)?.id ?? groups[0].id
  function section(pinned: boolean) {
    const group = pinned ? pins : recent
    const rows = pinned ? pins.paths : visits
    if (!rows.length) return null
    const label = pinned ? 'Pinned' : 'Recent'
    const Icon = pinned ? Pin : Clock3
    return (
      <section aria-label={label + ' files'}>
        <h3>
          <Icon size={13} />
          {label}
          {pinned && (
            <small>
              {rows.length} / {pinLimit}
            </small>
          )}
        </h3>
        {rows.map((item) => {
          const slash = item.lastIndexOf('/') + 1
          const missing = !available(item)
          const remove = (pinned ? 'Unpin ' : 'Remove recent file ') + item
          return (
            <div key={item}>
              <button
                className="files-jump"
                aria-label={'Open ' + label.toLowerCase() + ' file ' + item}
                aria-current={path === item || undefined}
                title={item + (missing ? ' · Unavailable' : '')}
                disabled={missing}
                onClick={() => select(item)}
              >
                <bdi>{item.slice(slash)}</bdi>
                {missing ? (
                  <small>Unavailable</small>
                ) : (
                  slash > 0 && (
                    <small>
                      <bdi>{item.slice(0, slash - 1)}</bdi>
                    </small>
                  )
                )}
              </button>
              <button
                className="icon-btn"
                title={remove}
                aria-label={remove}
                onClick={() => group.change(item, false)}
              >
                <X size={13} />
              </button>
            </div>
          )
        })}
      </section>
    )
  }
  return (
    <div className="files-quick" data-grouped={grouped}>
      {grouped && (
        <div className="files-shortcut-groups" role="group" aria-label="File shortcuts">
          {groups.map(({ id, name, label, icon: Icon, count }) => (
            <button
              type="button"
              key={id}
              title={name}
              aria-label={name + ' (' + count + ')'}
              aria-pressed={active === id}
              onClick={() => setSelected(id)}
            >
              <Icon size={13} />
              {label} <small>{count}</small>
            </button>
          ))}
        </div>
      )}
      <div className="files-quick-list" key={grouped ? active : 'all'}>
        {(!grouped || active === 'pins') && section(true)}
        {(!grouped || active === 'lines') && !!lines.items.length && (
          <section aria-label="Pinned lines">
            <h3>
              <Bookmark size={13} /> Pinned lines
              <small>
                {lines.items.length} / {pinLimit}
              </small>
            </h3>
            {lines.items.map((pin) => {
              const { path, start, end } = pin
              const slash = path.lastIndexOf('/') + 1
              const citation = citationFor(path, start, end)
              const missing = !available(path)
              const remove = 'Unpin lines ' + citation
              return (
                <div key={citation}>
                  <button
                    className="files-jump"
                    aria-label={'Open pinned lines ' + citation}
                    title={citation + (missing ? ' · Unavailable' : '')}
                    disabled={missing}
                    onClick={() => select(path, pin)}
                  >
                    <span className="files-pinned-range">
                      <bdi>{path.slice(slash)}</bdi>
                      {(missing || slash > 0) && (
                        <small>{missing ? 'Unavailable' : <bdi>{path.slice(0, slash - 1)}</bdi>}</small>
                      )}
                    </span>
                    <small>{citation.slice(path.length)}</small>
                  </button>
                  <button
                    className="icon-btn"
                    title={remove}
                    aria-label={remove}
                    onClick={() => lines.change(pin, false)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )
            })}
          </section>
        )}
        {(!grouped || active === 'recent') && section(false)}
      </div>
    </div>
  )
}
