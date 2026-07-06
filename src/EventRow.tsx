import { Avatar } from './Avatar'
import { by, destination, elapsed, label } from './model'
import type { Log, Project } from './types'
import type { Go } from './Work'

export function Face({ p, id, size = 28 }: { p: Project; id?: string; size?: number }) {
  const w = by(p, id)
  return w ? (
    <Avatar skin={w.skin} size={size} />
  ) : (
    <span style={{ width: size }} className="user-badge">
      {id ? '?' : 'Y'}
    </span>
  )
}

export function EventRow({ p, e, go, full = false }: { p: Project; e: Log; go: Go; full?: boolean }) {
  return (
    <button className="event-row" onClick={() => go(destination(p, e), p)}>
      <Face p={p} id={e.worker} size={25} />
      <div>
        <div className="inline">
          <strong>{label(p, e.worker)}</strong>
          {full && <small>{p.name}</small>}
          <time title={new Date(e.at).toLocaleString()}>{elapsed(e.at)}</time>
        </div>
        <span>{e.text}</span>
        {e.detail && <code title={e.detail}>{e.detail}</code>}
      </div>
    </button>
  )
}
