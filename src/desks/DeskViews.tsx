import { useState } from 'react'
import { SlidersHorizontal, Trash2, X } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import { useToday } from './deskDate'
import { localDate, stageNames, type Space, type DeskItem } from './types'

export type CustomView = { title: string; stage: string; label: string; view: string; dates: string }
export const views: Record<Space, string[]> = {
  content: ['board', 'calendar'],
  operations: ['list', 'board'],
}
const dates: Record<string, string> = {
  all: 'Any date',
  today: 'Today',
  week: 'Next 7 days',
  overdue: 'Past date',
  undated: 'No date',
}
export const capital = (s: string) => s[0].toUpperCase() + s.slice(1)
function validView(v: CustomView, space: Space) {
  return (
    v &&
    typeof v.title === 'string' &&
    !!v.title.trim() &&
    v.title.length <= 40 &&
    typeof v.label === 'string' &&
    v.label.length <= 80 &&
    (v.stage === 'all' || Object.hasOwn(stageNames[space], v.stage)) &&
    Object.hasOwn(dates, v.dates) &&
    views[space].includes(v.view)
  )
}
export function useDeskViews(space: Space) {
  const store = useLocalText('relay:desk-views:' + space)
  const selected = useLocalText('relay:desk-view:' + space)
  const today = useToday()
  const end = new Date(today + 'T12:00:00')
  end.setDate(end.getDate() + 6)
  const until = localDate(end)
  let all: CustomView[] = []
  try {
    const list = JSON.parse(store.text || '[]')
    if (Array.isArray(list)) all = list.filter((v) => validView(v, space))
  } catch {}
  const current = all.find((v) => 'saved:' + v.title === selected.text)
  const view = current?.view ?? (views[space].includes(selected.text) ? selected.text : views[space][0])
  const [edit, customize] = useState<CustomView>()
  function match(row: DeskItem) {
    if (!current) return true
    const { stage, dates, label } = current
    if (stage !== 'all' && stage !== row.stage) return false
    if (!row.label.toLowerCase().includes(label.toLowerCase())) return false
    if (dates === 'week') return row.date >= today && row.date <= until
    if (dates === 'today') return row.date === today
    if (dates === 'undated') return !row.date
    if (dates === 'overdue') return !!row.date && row.date < today
    return true
  }
  const options = views[space]
  function apply(v: CustomView) {
    const entry = { ...v, title: v.title.trim(), label: v.label.trim() }
    if (!validView(entry, space)) return
    store.setText(JSON.stringify([...all.filter((x) => x.title !== entry.title), entry]))
    selected.setText('saved:' + entry.title)
    customize(undefined)
  }
  const custom = (
    <button
      className="btn"
      onClick={() => customize(current ?? { title: '', label: '', stage: 'all', dates: 'all', view })}
    >
      <SlidersHorizontal size={15} />
      Customize
    </button>
  )
  const saved = all.length > 0 && (
    <select
      aria-label="Saved views"
      className="desk-saved"
      value={current?.title ?? ''}
      onChange={(e) => selected.setText(e.target.value ? 'saved:' + e.target.value : view)}
    >
      <option value="">All {space === 'content' ? 'posts' : 'tasks'}</option>
      {all.map((v) => (
        <option key={v.title} value={v.title}>
          {v.title}
        </option>
      ))}
    </select>
  )
  const form = edit && (
    <form
      className="desk-box"
      onSubmit={(e) => {
        e.preventDefault()
        apply(edit)
      }}
    >
      <div className="desk-line">
        <h2>Customize view</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close customization"
          onClick={() => customize(undefined)}
        >
          <X size={16} />
        </button>
      </div>
      <div className="desk-fields">
        <label>
          View name
          <input
            required
            maxLength={40}
            value={edit.title}
            onChange={(e) => customize({ ...edit, title: e.target.value })}
          />
        </label>
        <label>
          Layout
          <select value={edit.view} onChange={(e) => customize({ ...edit, view: e.target.value })}>
            {options.map((v) => (
              <option value={v} key={v}>
                {capital(v)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Stage
          <select value={edit.stage} onChange={(e) => customize({ ...edit, stage: e.target.value })}>
            <option value="all">All stages</option>
            {Object.entries(stageNames[space]).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Date range
          <select value={edit.dates} onChange={(e) => customize({ ...edit, dates: e.target.value })}>
            {Object.entries(dates).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          {space === 'content' ? 'Channel' : 'Owner'} contains
          <input
            value={edit.label}
            maxLength={80}
            onChange={(e) => customize({ ...edit, label: e.target.value })}
          />
        </label>
      </div>
      <div className="desk-line">
        {current && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              store.setText(JSON.stringify(all.filter((x) => x.title !== current.title)))
              selected.setText(view)
              customize(undefined)
            }}
          >
            <Trash2 size={14} />
            Remove view
          </button>
        )}
        <button className="btn primary" disabled={!validView(edit, space)}>
          {all.some((v) => v.title === edit.title.trim()) ? 'Update view' : 'Save view'}
        </button>
      </div>
    </form>
  )
  return {
    current,
    customize,
    view,
    select: selected.setText,
    form,
    custom,
    saved,
    match,
    temporary: store.temporary || selected.temporary,
  }
}
