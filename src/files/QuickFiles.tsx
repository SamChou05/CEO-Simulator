import { Clock3, FileText, Pin, PinOff, X } from 'lucide-react'
import { pinLimit, relativeFile, type useFileShortcuts } from './shortcuts'
import './shortcuts.css'

type Shortcuts = ReturnType<typeof useFileShortcuts>

export function FileIntroduction() {
  return (
    <section className="files-preview">
      <div className="files-notice files-intro">
        <FileText size={25} />
        <strong>Choose a file to preview</strong>
        <span>Pin up to {pinLimit} files in this checkout. Recent files stay in this tab.</span>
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
  select: (path: string) => void
  path?: string
}) {
  const { pins, recent } = shortcuts
  function section(pinned: boolean) {
    const group = pinned ? pins : recent
    const rows = pinned
      ? pins.paths
      : recent.paths.filter((item) => !pins.paths.includes(item) && available(item))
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
  if (!pins.paths.length && !recent.paths.length) return null
  return (
    <div className="files-quick">
      {section(true)}
      {section(false)}
    </div>
  )
}
