import { useState, useEffect, useRef } from 'react'
import { Archive, ArrowRight, CalendarDays, Columns3, List, Plus, RotateCcw } from 'lucide-react'
import { type Project } from '../types'
import { DeskAssistant } from './DeskAssistant'
import { useDeskViews, capital, views } from './DeskViews'
import { useDeskData, useSession } from './data'
import { ContentDesk } from './ContentDesk'
import { OperationsDesk } from './OperationsDesk'
import { useToday } from './deskDate'
import { Destinations, SpaceIcon } from './Switcher'
import { deskNames, stageNames, type Destination, type DeskItem, type Space, type DeskData } from './types'
import './desks.css'

type Props = {
  active: Destination
  select: (d: Destination) => void
  revision?: number
  projects: Project[]
  disconnected: boolean
  decision: (project: Project, id: string) => void
}
type Target = { space: Space; id: string }
const spaces: Space[] = ['content', 'operations']
const icons = { calendar: CalendarDays, list: List, board: Columns3 }
type Draft = { item: DeskItem; request: string }
function validDraft(value: unknown, space: Space) {
  const d = value as Draft
  const row = d?.item
  return (
    row &&
    typeof d.request === 'string' &&
    typeof row.id === 'string' &&
    Number.isInteger(row.revision) &&
    [row.title, row.body, row.label, row.date, row.stage].every((v) => typeof v === 'string') &&
    Object.hasOwn(stageNames[space], row.stage)
  )
}
function draftFor(item: DeskItem): Draft {
  return { item, request: crypto.randomUUID() }
}
function createItem(space: Space, defaults?: Partial<DeskItem>): DeskItem {
  return {
    title: '',
    body: '',
    stage: space === 'content' ? 'draft' : 'todo',
    label: '',
    date: '',
    ...defaults,
    archived: false,
    id: crypto.randomUUID(),
    revision: 0,
    updatedAt: 0,
  }
}

function Today({
  data,
  projects,
  decision,
  open,
  disconnected,
}: { data: DeskData; open: (target: Target) => void } & Pick<
  Props,
  'projects' | 'decision' | 'disconnected'
>) {
  const today = useToday()
  const issues = projects
    .filter((p) => !p.demo)
    .flatMap((p) => p.issues.filter((i) => !i.closed).map((issue) => ({ project: p, issue })))
  const items = spaces
    .flatMap((space) =>
      data[space]
        .filter(
          (i) =>
            !i.archived &&
            !['published', 'done'].includes(i.stage) &&
            ((i.date && i.date <= today) || i.stage === 'blocked'),
        )
        .map((item) => ({ space, item })),
    )
    .sort((a, b) => (a.item.date || '').localeCompare(b.item.date || ''))
  return (
    <section className="desk-body">
      <div className="desk-line desk-heading">
        <h1>Today</h1>
        <span className="desk-help">
          {new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(
            new Date(today + 'T12:00'),
          )}
        </span>
      </div>
      <div className="desk-agenda">
        {issues.map(({ project, issue }) => (
          <button
            disabled={disconnected}
            key={project.id + ':' + issue.id}
            onClick={() => decision(project, issue.id)}
          >
            <SpaceIcon name="coding" />
            <span>
              <small>Coding · {project.name}</small>
              <strong>{issue.title}</strong>
            </span>
            <span>Needs you</span>
            <ArrowRight size={16} />
          </button>
        ))}
        {items.map(({ space, item }) => (
          <button key={space + item.id} onClick={() => open({ space, id: item.id })}>
            <SpaceIcon name={space} />
            <span>
              <small>
                {deskNames[space]} · {stageNames[space][item.stage]}
                {item.label && ' · ' + item.label}
              </small>
              <strong>{item.title}</strong>
            </span>
            <span>{item.date === today ? 'Today' : item.date || 'Blocked'}</span>
            <ArrowRight size={16} />
          </button>
        ))}
        {!issues.length && !items.length && (
          <div className="desk-quiet">
            <CalendarDays size={24} />
            <h2>Nothing due today</h2>
            <p>No open coding decisions, blocked tasks or overdue work.</p>
          </div>
        )}
      </div>
    </section>
  )
}

type AreaProps = {
  space: Space
  active: boolean
  items: DeskItem[]
  target?: Target
  consume: () => void
  save: ReturnType<typeof useDeskData>['save']
}
function Area({ space, active, items, target, consume, save }: AreaProps) {
  const [draft, write, temporary] = useSession<Draft | null>('relay:desk-editor:' + space, null, (d) =>
    validDraft(d, space),
  )
  const content = space === 'content'
  const singular = content ? 'post' : 'task'
  const [archive, toggleArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, fail] = useState('')
  const [confirm, discard] = useState(false)
  const [undo, remember] = useState<string>()
  const layout = useDeskViews(space)
  const item = draft?.item
  const saved = item && items.find((i) => i.id === item.id)
  const touched =
    !!item &&
    (!saved ||
      ['body', 'label', 'title', 'date', 'stage'].some(
        (k) => item[k as keyof DeskItem] !== saved[k as keyof DeskItem],
      ))
  const conflict = item && saved && item.revision !== saved.revision
  function edit(row?: DeskItem) {
    if (lock.current) return
    discard(false)
    fail('')
    remember(undefined)
    layout.customize(undefined)
    write(row ? draftFor(row) : null)
  }
  function create(defaults?: Partial<DeskItem>) {
    edit(createItem(space, defaults))
  }
  function open(id: string) {
    const row = items.find((i) => i.id === id)
    if (row) edit(row)
  }
  useEffect(() => {
    if (!active || target?.space !== space || busy) return
    if (item && item.id !== target.id && touched) {
      fail('Finish this draft before opening another item from Today.')
      consume()
      return
    }
    if (item?.id !== target.id) open(target.id)
    consume()
  }, [active, target, busy])
  function change(patch: Partial<DeskItem>) {
    if (item && !busy) {
      discard(false)
      fail('')
      write(draftFor({ ...item, ...patch }))
    }
  }
  async function commit(row: DeskItem, requestId?: string) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    fail('')
    try {
      const result = await save(space, row, requestId)
      write(null)
      discard(false)
      remember(result.archived ? result.id : undefined)
      if (!result.archived) {
        toggleArchive(false)
        if (!layout.match(result)) layout.select(layout.view)
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save changes.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const visible = items.filter((i) => !i.archived && layout.match(i))
  const archived = items.filter((i) => i.archived)
  const recent = undo && archived.find((i) => i.id === undo)
  const Screen = content ? ContentDesk : OperationsDesk
  const heading = archive
    ? 'Archive'
    : (layout.current?.title ??
      (content ? (layout.view === 'calendar' ? 'Publishing calendar' : 'Editorial board') : 'Tasks'))
  return (
    <div className="desk-area" hidden={!active}>
      {active && (
        <>
          <div className="desk-top">
            <SpaceIcon name={space} />
            {deskNames[space]}
            {!item && (
              <div className="desk-line desk-controls">
                {!archive && layout.saved}
                {!archive && layout.custom}
                {(archived.length > 0 || archive) && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      toggleArchive(!archive)
                      remember(undefined)
                      layout.customize(undefined)
                    }}
                  >
                    <Archive size={15} />
                    {archive
                      ? 'Back to ' + (content ? 'posts' : 'tasks')
                      : 'Archive (' + archived.length + ')'}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="desk-body">
            {error && (
              <p className="desk-error" role="alert">
                {error}
              </p>
            )}
            {item && draft ? (
              <form
                className="desk-editor"
                onSubmit={(e) => {
                  e.preventDefault()
                  void commit(item, draft.request)
                }}
              >
                <div className="desk-line desk-heading">
                  <h1>
                    {item.revision ? 'Edit' : 'New'} {singular}
                  </h1>
                  {item.revision > 0 && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || touched || !!conflict}
                      onClick={() => commit({ ...item, archived: true })}
                    >
                      <Archive size={15} />
                      Archive
                    </button>
                  )}
                </div>
                {temporary && (
                  <p role="alert">Draft recovery is unavailable. Save before closing this tab.</p>
                )}
                {conflict && (
                  <div className="desk-box" role="alert">
                    A newer version exists. Retry an unconfirmed save, or keep your edits separately.
                    <div className="desk-line">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => (saved.archived ? edit() : edit(saved))}
                      >
                        {saved.archived ? 'Close archived item' : 'Load saved version'}
                      </button>
                      <button type="button" className="btn" disabled={busy} onClick={() => create(item)}>
                        Keep as new {singular}
                      </button>
                    </div>
                  </div>
                )}
                <fieldset disabled={busy}>
                  <label>
                    Title
                    <input
                      required
                      maxLength={160}
                      value={item.title}
                      onChange={(e) => change({ title: e.target.value })}
                    />
                  </label>
                  <div className="desk-fields">
                    <label>
                      {content ? 'Channel' : 'Owner'}
                      <input
                        maxLength={80}
                        value={item.label}
                        onChange={(e) => change({ label: e.target.value })}
                      />
                    </label>
                    <label>
                      Stage
                      <select value={item.stage} onChange={(e) => change({ stage: e.target.value })}>
                        {Object.entries(stageNames[space]).map(([key, name]) => (
                          <option key={key} value={key}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {content ? 'Publish date' : 'Due date'}
                      <input
                        type="date"
                        min="0001-01-01"
                        max="9999-12-31"
                        required={item.stage === 'scheduled'}
                        value={item.date}
                        onChange={(e) => change({ date: e.target.value })}
                      />
                    </label>
                  </div>
                  <label>
                    {content ? 'Draft' : 'Notes'}
                    <textarea
                      aria-label={content ? 'Draft' : 'Notes'}
                      maxLength={50000}
                      rows={9}
                      value={item.body}
                      onChange={(e) => change({ body: e.target.value })}
                    />
                  </label>
                  {content && item.stage === 'scheduled' && (
                    <small>This date appears on your calendar. Relay won’t publish it automatically.</small>
                  )}
                  <div className="desk-line">
                    {confirm ? (
                      <>
                        <button type="button" className="btn" onClick={() => edit()}>
                          Discard changes
                        </button>
                        <button type="button" className="btn" onClick={() => discard(false)}>
                          Keep editing
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => (touched ? discard(true) : edit())}
                      >
                        Cancel
                      </button>
                    )}
                    <button type="submit" className="btn primary" disabled={!item.title.trim()}>
                      {busy ? 'Saving…' : 'Save ' + singular}
                    </button>
                  </div>
                </fieldset>
              </form>
            ) : (
              <>
                <div className="desk-line desk-heading">
                  <h1>{heading}</h1>
                  {!archive && (
                    <>
                      <div className="seg" role="group" aria-label="Layout">
                        {views[space].map((v) => {
                          const Icon = icons[v as keyof typeof icons]
                          return (
                            <button
                              key={v}
                              className={layout.view === v ? 'chosen' : ''}
                              aria-pressed={layout.view === v}
                              onClick={() => layout.select(v)}
                            >
                              <Icon size={15} />
                              {capital(v)}
                            </button>
                          )
                        })}
                      </div>
                      <button className="btn primary" onClick={() => create()}>
                        <Plus size={16} />
                        New {singular}
                      </button>
                    </>
                  )}
                </div>
                {recent && (
                  <div role="status" className="desk-line desk-box">
                    Archived {recent.title}
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => commit({ ...recent, archived: false })}
                    >
                      Undo
                    </button>
                  </div>
                )}
                {layout.temporary && <p role="alert">This layout is available until the tab closes.</p>}
                {layout.form}
                {archive ? (
                  <div className="desk-agenda">
                    {archived.map((row) => (
                      <button
                        key={row.id}
                        disabled={busy}
                        onClick={() => commit({ ...row, archived: false })}
                      >
                        <span>
                          <strong>{row.title}</strong>
                          <small>{row.label}</small>
                        </span>
                        <RotateCcw size={16} />
                        Restore
                      </button>
                    ))}
                  </div>
                ) : !visible.length && layout.current ? (
                  <div className="desk-quiet">
                    <p>No matching items.</p>
                    <button className="btn" onClick={() => layout.select(layout.view)}>
                      Show all
                    </button>
                  </div>
                ) : (
                  <Screen
                    items={visible}
                    view={layout.view}
                    open={open}
                    create={create}
                    save={(row) => save(space, row)}
                  />
                )}
              </>
            )}
          </div>
        </>
      )}
      <DeskAssistant
        space={space}
        item={item}
        disabled={busy}
        onView={(v) => {
          toggleArchive(false)
          layout.customize(v)
        }}
        onDraft={(v) => (item ? change({ body: v.body }) : create(v))}
      />
    </div>
  )
}

export function DeskHome({ active, select, revision, projects, decision, disconnected }: Props) {
  const { data, error, refresh, save } = useDeskData(revision)
  const [target, setTarget] = useState<Target>()
  return (
    <div className="desk-home" hidden={active === 'coding'}>
      <aside className="desk-side" aria-label="Workspace switcher">
        <div className="brand">
          <img src="/relay.svg" width={30} alt="" />
          Relay
        </div>
        <Destinations active={active} select={select} />
      </aside>
      <div className="desk-stage">
        {disconnected && (
          <span className="desk-error" role="alert">
            Reconnecting…
          </span>
        )}
        {error && (
          <div className="desk-line desk-error" role="alert">
            {error}
            <button className="btn" onClick={refresh}>
              Retry
            </button>
          </div>
        )}
        {!data && !error && (
          <p className="desk-body" role="status">
            Opening workspace…
          </p>
        )}
        {data && active === 'today' && (
          <Today
            data={data}
            projects={projects}
            decision={decision}
            disconnected={disconnected}
            open={(t) => {
              setTarget(t)
              select(t.space)
            }}
          />
        )}
        {data &&
          spaces.map((space) => (
            <Area
              key={space}
              space={space}
              active={active === space}
              items={data[space]}
              target={target}
              consume={() => setTarget(undefined)}
              save={save}
            />
          ))}
      </div>
    </div>
  )
}
