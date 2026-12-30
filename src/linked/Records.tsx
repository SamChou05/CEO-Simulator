import { CalendarDays, FileText, ListChecks, Send, type LucideIcon } from 'lucide-react'
import type { Item, View } from './model'
import { recordLabels } from './recordLabels'

const icons: Record<Item['kind'], LucideIcon> = { plan: FileText, task: ListChecks, update: Send }
const kindLabel = { plan: 'Plan', task: 'Task', update: 'Update' }
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

export default function Records({
  items,
  view,
  open,
  dirtyIds,
}: {
  items: Item[]
  view: View
  open: (id: string) => void
  dirtyIds: string[]
}) {
  const visible = items.filter((item) => view.kinds.includes(item.kind))
  const labels = recordLabels(items)
  function row(item: Item) {
    const Icon = icons[item.kind]
    return (
      <button
        className="lk-item"
        key={item.id}
        type="button"
        aria-label={'Open ' + (labels.get(item.id) ?? item.title)}
        data-record-id={item.id}
        data-pane-source={[
          item.title,
          ...(view.layout !== 'board' ? [item.status || '—'] : []),
          item.owner || 'Unassigned',
          ...(view.layout !== 'timeline' ? [item.date || 'No date'] : []),
        ].join(' · ')}
        data-kind={item.kind}
        onClick={() => open(item.id)}
      >
        <span className="lk-item-main">
          <Icon size={16} aria-hidden="true" />
          <span>
            <strong>{item.title}</strong>
            <small>
              {kindLabel[item.kind]}
              {item.source && ' · ' + item.source.file + ' · ' + item.source.row}
              {dirtyIds.includes(item.id) && ' · Unfinished'}
            </small>
          </span>
        </span>
        {view.layout !== 'board' && <span className="lk-status">{item.status || '—'}</span>}
        <span>{item.owner || 'Unassigned'}</span>
        {view.layout !== 'timeline' && (
          <time dateTime={item.date || undefined}>{item.date || 'No date'}</time>
        )}
      </button>
    )
  }
  if (!visible.length) return <p className="lk-empty">No matching records in this view.</p>
  if (view.layout === 'list')
    return (
      <div className="lk-list">
        <div className="lk-cols">
          {(['title', 'status', 'owner', 'date'] as const).map((k) => (
            <span key={k}>{view.labels?.[k] ?? k}</span>
          ))}
        </div>
        {visible.map(row)}
      </div>
    )
  const timeline = view.layout === 'timeline'
  const groups = new Map<string, Item[]>()
  for (const item of visible) {
    const group = timeline ? item.date : item.status
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(item)
  }
  const keys = [...groups.keys()]
  if (timeline) keys.sort((a, b) => (a || 'z').localeCompare(b || 'z'))
  return (
    <div className={timeline ? 'lk-timeline' : 'lk-board'}>
      {keys.map((k) => (
        <section key={k}>
          <h3>
            {timeline ? (
              <>
                <CalendarDays size={15} />
                {k ? dateFormat.format(new Date(k)) : 'No date'}
              </>
            ) : (
              k || 'No status'
            )}{' '}
            <small>{groups.get(k)!.length}</small>
          </h3>
          {groups.get(k)!.map(row)}
        </section>
      ))}
    </div>
  )
}
