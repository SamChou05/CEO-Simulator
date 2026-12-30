import { FrontendSurface } from '../frontends/Surface'
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Archive, ArrowRight, CalendarDays, Columns3, List, Plus, RotateCcw, Hammer, X } from 'lucide-react'
import {
  DesignContext,
  DesignSlot,
  DesignReview,
  DesignStyle,
  useWorkspaceDesign,
} from '../design/WorkspaceDesign'
import { WorkspacePrompt } from '../WorkspacePrompt'
import type { Project, Account } from '../types'
import type { ChatConnection } from '../routines/ChatConnection'
import { DeskAssistant } from './DeskAssistant'
import { useDeskViews, capital, views } from './DeskViews'
import { useDeskData, useSession } from './data'
import { ContentDesk } from './ContentDesk'
import { OperationsDesk } from './OperationsDesk'
import { useToday } from './deskDate'
import { Destinations, SpaceIcon, type Navigation } from './Switcher'
import { deskNames, stageNames, type Destination, type DeskItem, type Space, type DeskData } from './types'
import type { WorkspaceDraft } from '../routines/workspaceDrafts'
import { RoutineSetup } from '../routines/Setup'
import LinkedLauncher from '../linked/LinkedLauncher'
import { onDemand } from '../onDemand'
import './desks.css'

const RoutineHome = onDemand(() => import('../routines/RoutineHome'), 'Opening workspace…')

type Props = Navigation & {
  accounts?: Account[]
  connection?: ChatConnection
  active: Destination
  revision?: number
  projects: Project[]
  disconnected: boolean
  decision: (project: Project, id: string) => void
  openConnection: () => void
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
  setup,
  data,
  projects,
  decision,
  open,
  disconnected,
}: { setup: ReactNode; data: DeskData; open: (target: Target) => void } & Pick<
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
    <section className="desk-body today-body">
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
      </div>
      {setup}
    </section>
  )
}

type AreaProps = {
  replaced: boolean
  header: (controls?: ReactNode) => ReactNode
  build: (text: string) => boolean
  space: Space
  active: boolean
  items: DeskItem[]
  target?: Target
  consume: () => void
  save: ReturnType<typeof useDeskData>['save']
}
function Area({ replaced, header, build, space, active, items, target, consume, save }: AreaProps) {
  const [draft, write, temporary] = useSession<Draft | null>('relay:desk-editor:' + space, null, (d) =>
    validDraft(d, space),
  )
  const content = space === 'content'
  const singular = content ? 'post' : 'task'
  const [archive, toggleArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, fail] = useState('')
  const [confirm, discard] = useState<false | 'cancel' | { revision: number }>(false)
  const bodyField = useRef<HTMLTextAreaElement>(null)
  const [previousBody, keepBody] = useState<string>()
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
  useEffect(() => {
    if (!active || (typeof confirm === 'object' && confirm.revision !== saved?.revision)) discard(false)
  }, [active, confirm, saved?.revision])
  const replacing = typeof confirm === 'object' && confirm.revision === saved?.revision
  const replacement = replacing && !saved?.archived ? saved : undefined
  const discardControls = (
    <>
      <button
        type="button"
        className="btn"
        autoFocus
        disabled={busy}
        onClick={() => {
          discard(false)
          bodyField.current?.focus()
        }}
      >
        Keep editing
      </button>
      <button type="button" className="btn" disabled={busy} onClick={() => edit(replacement)}>
        {replacement ? 'Discard changes and load saved version' : 'Discard changes'}
      </button>
    </>
  )
  function edit(row?: DeskItem) {
    if (lock.current) return
    discard(false)
    fail('')
    remember(undefined)
    keepBody(undefined)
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
      if (patch.body !== undefined) keepBody(undefined)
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
      {header(
        !replaced && !item && (
          <>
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
                {archive ? 'Back to ' + (content ? 'posts' : 'tasks') : 'Archive (' + archived.length + ')'}
              </button>
            )}
          </>
        ),
      )}
      {active && !replaced && (
        <>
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
                    {saved.archived
                      ? `This ${singular} was archived. You can keep your edits as a new ${singular}.`
                      : 'A newer version exists. Retry an unconfirmed save, or keep your edits separately.'}
                    <div className="desk-line">
                      {replacing ? (
                        discardControls
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            if (touched) discard({ revision: saved.revision })
                            else edit(saved.archived ? undefined : saved)
                          }}
                        >
                          {saved.archived ? 'Close archived item' : 'Load saved version'}
                        </button>
                      )}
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
                      autoFocus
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
                      ref={bodyField}
                      aria-label={content ? 'Draft' : 'Notes'}
                      maxLength={50000}
                      rows={9}
                      value={item.body}
                      onChange={(e) => change({ body: e.target.value })}
                    />
                  </label>
                  {previousBody !== undefined && (
                    <button type="button" className="btn" onClick={() => change({ body: previousBody })}>
                      Undo Codex edit
                    </button>
                  )}
                  {content && item.stage === 'scheduled' && (
                    <small>This date appears on your calendar. Relay won’t publish it automatically.</small>
                  )}
                  <div className="desk-line">
                    {confirm === 'cancel' ? (
                      discardControls
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => (touched ? discard('cancel') : edit())}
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
      {active && !replaced && (
        <>
          <DesignSlot location="chat" />
          <DesignSlot location="abovePrompt" />
        </>
      )}
      {!replaced && (
        <DeskAssistant
          build={build}
          space={space}
          item={item}
          disabled={busy}
          onView={(v) => {
            toggleArchive(false)
            layout.customize(v)
          }}
          onDraft={(v) => {
            if (!item) return create(v)
            change({ body: v.body })
            keepBody(item.body)
          }}
        />
      )}
    </div>
  )
}

type Place = Exclude<Destination, 'coding'>
function SpaceHome({
  space,
  name,
  active,
  select,
  customSpaces,
  refreshSnapshot,
  accounts,
  projects,
  decision,
  openConnection,
  connection,
  disconnected,
  desks,
  initialApp,
  draft,
  onHandled,
  openDraft,
  startApp,
  target,
  consume,
  open,
}: Props & {
  space: Place
  name: string
  desks: ReturnType<typeof useDeskData>
  initialApp?: string
  draft?: WorkspaceDraft
  onHandled: () => void
  openDraft: (draft: WorkspaceDraft) => void
  startApp: (space: Destination, prompt: string) => void
  target?: Target
  consume: () => void
  open: (t: Target) => void
}) {
  const visible = space === active
  const [chatSidebar, mountSidebar] = useState<HTMLDivElement | null>(null)
  const design = useWorkspaceDesign(space)
  const empty = space.startsWith('custom-') && !design.design && !design.frontend.active
  const [prompt, show] = useState<{ text: string } | undefined>(
    empty ? { text: initialApp ? 'full ' + initialApp : '' } : undefined,
  )
  const [builder, expand] = useState(empty)
  const [generating, setGenerating] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const { data, error, refresh, save } = desks
  const hasItems = space === 'operations' || space === 'content'
  const blank = !hasItems && space !== 'today'
  useEffect(() => {
    if (!draft) return
    show((current) => current ?? { text: '' })
    expand(true)
    stage.current?.scrollTo({ top: 0 })
  }, [draft])
  function focusRequest() {
    stage.current?.querySelector<HTMLTextAreaElement>('.desk-builder .layout-request textarea')?.focus()
  }
  // The editor stays mounted when a preview opens. On return, autoFocus won't
  // run again and the next Tab from Edit app would go to Discard preview.
  useLayoutEffect(() => {
    if (builder) focusRequest()
  }, [builder, prompt])
  function build(text: string) {
    if (generating) return false
    show({ text })
    expand(true)
    stage.current?.scrollTo({ top: 0 })
    return true
  }
  useEffect(() => {
    if (!visible) return
    function shortcut(e: KeyboardEvent) {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.key.toLowerCase() !== 'k' ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      e.preventDefault()
      if (!prompt) build('')
      else if (builder) focusRequest()
      else expand(true)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [visible, prompt, generating, builder])
  function header(controls?: ReactNode) {
    return (
      <>
        <div className="desk-top">
          <SpaceIcon name={space} />
          {space === 'today' ? (
            <h1 className="desk-title">{name}</h1>
          ) : (
            <span className="desk-title">{name}</span>
          )}
          <div className="desk-line desk-controls">
            {controls}
            {space === 'today' && visible && <LinkedLauncher accounts={accounts} />}
            <button
              type="button"
              className="btn"
              aria-expanded={builder}
              disabled={generating}
              onClick={() => (builder ? expand(false) : prompt ? expand(true) : build(''))}
            >
              {builder ? <X size={14} /> : <Hammer size={14} />}
              {generating
                ? 'Building…'
                : builder
                  ? 'Close builder'
                  : blank
                    ? 'Talk to Relay'
                    : 'Build with Codex'}
            </button>
          </div>
        </div>
        {prompt && (
          <div className="desk-builder" hidden={!builder} inert={!!draft} aria-busy={!!draft}>
            <WorkspacePrompt
              draft={draft}
              onHandled={onHandled}
              onBusy={setGenerating}
              prompt={prompt}
              close={() => expand(false)}
            />
          </div>
        )}
        {visible && !builder && <DesignReview />}
        {design.frontend.active
          ? (visible || blank) && <FrontendSurface edit={() => build('full')} />
          : visible && <DesignSlot location="workspace" />}
      </>
    )
  }
  return (
    <DesignContext.Provider value={{ ...design, space, spaceName: name, accounts, refreshSnapshot }}>
      <div className="desk-home" data-design-space={space} hidden={!visible}>
        {visible && (
          <>
            {!design.frontend.active && <DesignStyle />}
            <aside className="desk-side" aria-label="Workspace switcher">
              <div className="brand">
                <img src="/relay.svg" width={30} alt="" />
                Relay
              </div>
              <Destinations
                active={active}
                select={select}
                refreshSnapshot={refreshSnapshot}
                customSpaces={customSpaces}
              />
              {space === 'today' && <div ref={mountSidebar} className="relay-sidebar" />}
              {!design.frontend.active && <DesignSlot location="sidebar" />}
            </aside>
          </>
        )}
        <div className="desk-stage" ref={stage}>
          {visible && disconnected && (
            <span className="desk-error" role="alert">
              Reconnecting…
            </span>
          )}
          {!hasItems && header()}
          {visible && (
            <>
              {blank && !design.frontend.active && !design.design && !builder && (
                <div className="desk-quiet">
                  <h2>{name}</h2>
                  <button className="btn primary" onClick={() => build('')}>
                    Build your first tool
                  </button>
                </div>
              )}
              {!blank && error && (
                <div className="desk-line desk-error" role="alert">
                  {error}
                  <button className="btn" onClick={refresh}>
                    Retry
                  </button>
                </div>
              )}
              {!blank && !data && !error && (
                <p className="desk-body" role="status">
                  Opening workspace…
                </p>
              )}
              {!design.frontend.active && data && space === 'today' && (
                <Today
                  setup={
                    <RoutineSetup
                      openConnection={openConnection}
                      connection={connection}
                      sidebar={chatSidebar}
                      visible={visible}
                      openWorkspaceDraft={openDraft}
                      startApp={startApp}
                      accounts={accounts}
                      customSpaces={customSpaces}
                      refreshSnapshot={refreshSnapshot}
                      select={select}
                    />
                  }
                  data={data}
                  projects={projects}
                  decision={decision}
                  disconnected={disconnected}
                  open={open}
                />
              )}
              {!design.frontend.active && !hasItems && (
                <>
                  <DesignSlot location="chat" />
                  <DesignSlot location="abovePrompt" />
                </>
              )}
            </>
          )}
          {data && hasItems && (
            <Area
              replaced={!!design.frontend.active}
              space={space}
              active={visible}
              items={data[space]}
              target={target}
              consume={consume}
              save={save}
              build={build}
              header={header}
            />
          )}
        </div>
      </div>
    </DesignContext.Provider>
  )
}
export function DeskHome(props: Props) {
  const { active, select, revision, customSpaces = [] } = props
  const desks = useDeskData(revision)
  const [app, setApp] = useState<{ space: Destination; prompt: string }>()
  const [target, setTarget] = useState<Target>()
  const [pending, resume] = useState<WorkspaceDraft>()
  // A selection is one-shot. Never replay a delayed draft after leaving its destination.
  if (pending && active !== pending.space) resume(undefined)
  function openDraft(draft: WorkspaceDraft) {
    resume(draft)
    select(draft.space)
  }
  function onHandled() {
    resume((current) => (current === pending ? undefined : current))
  }
  // Keep ongoing jobs, unsaved prompts and previews with their original workspace.
  const [visited, visit] = useState<Place[]>([])
  if (active !== 'coding' && !visited.includes(active)) visit([...visited, active])
  return visited.map((space) => {
    const draft = pending?.space === space && active === space ? pending : undefined
    const custom = customSpaces.find((d) => d.id === space)
    if (custom?.routine)
      return (
        <RoutineHome
          key={space}
          {...props}
          workspace={custom}
          draft={draft}
          onHandled={onHandled}
          visible={space === active}
        />
      )
    const name =
      space === 'content' || space === 'operations' || space === 'today' ? deskNames[space] : custom?.name
    if (!name) return null
    return (
      <SpaceHome
        key={space}
        {...props}
        space={space}
        name={name}
        desks={desks}
        draft={draft}
        onHandled={onHandled}
        openDraft={openDraft}
        initialApp={app?.space === space ? app.prompt : undefined}
        startApp={(space, prompt) => {
          setApp({ space, prompt })
          select(space)
        }}
        target={target}
        consume={() => setTarget(undefined)}
        open={(t) => {
          setTarget(t)
          select(t.space)
        }}
      />
    )
  })
}
