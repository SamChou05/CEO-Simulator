import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { Sparkles, X } from 'lucide-react'
import { deskRequest } from '../desks/data'
import { Destinations, SpaceIcon, type Navigation } from '../desks/Switcher'
import type { CustomSpace } from '../desks/types'
import { DesignContext, useWorkspaceDesign } from '../design/WorkspaceDesign'
import { onDemand } from '../onDemand'
import { FrontendSurface } from '../frontends/Surface'
import Workbench from './Workbench'
import AppRecovery from '../desks/AppRecovery'
import type { Version } from './workbench/model'
import { DesignerDrafts } from '../frontends/DesignerDrafts'
import type { WorkspaceDraft } from './workspaceDrafts'
import ChangeRoutine from './ChangeRoutine'

const Editor = onDemand(() => import('../frontends/Editor'), 'Opening designer…')
type Props = Navigation & {
  workspace: CustomSpace
  draft?: WorkspaceDraft
  onHandled: () => void
  visible: boolean
  accounts?: ComponentProps<typeof Workbench>['accounts']
  connection?: ComponentProps<typeof Workbench>['connection']
}
type Snapshot = {
  historyRevision?: number
  suggested?: boolean
  versions: Version[]
  entries: ComponentProps<typeof Workbench>['entries']
}

export default function RoutineHome({
  workspace,
  visible,
  accounts,
  connection,
  draft,
  onHandled,
  ...navigation
}: Props) {
  const [record, setRecord] = useState<Snapshot>()
  const [error, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const space = workspace.id
  const design = useWorkspaceDesign(space)
  const [viewEntry, showEntry] = useState(false)
  const app = !!design.frontend.active
  const custom = app && !viewEntry
  const entry = draft?.kind === 'entry' ? draft : undefined
  const designer = entry ? undefined : draft
  const [busy, block] = useState(false)
  const [draftList, setDraftList] = useState<HTMLUListElement | null>(null)
  const [asking, setAsking] = useState(false)
  const [working, setWorking] = useState(false)
  const [generating, generate] = useState(false)
  const [dirty, markDirty] = useState(false)
  const [opened, open] = useState(false)
  const [editor, showEditor] = useState(false)
  const [full, choose] = useState(custom)
  const stage = useRef<HTMLDivElement>(null)
  const current = record?.versions[0]
  useEffect(() => {
    if (!app) showEntry(false)
  }, [app])
  useEffect(() => {
    if (!draft) return
    if (draft.kind === 'entry') {
      showEntry(app)
      open(false)
    } else {
      showEntry(false)
      open(true)
    }
    stage.current?.scrollTo({ top: 0 })
  }, [draft])
  function customize(app: boolean) {
    if (app) showEntry(false)
    open(true)
    choose(app)
    if (app) showEditor(true)
    stage.current?.scrollTo({ top: 0 })
  }
  useEffect(() => {
    if (visible && opened && !full) stage.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }, [visible, opened, full])
  useEffect(() => {
    const job = new AbortController()
    fail(false)
    void deskRequest('/routines', { action: 'inspect', space }, job.signal)
      .then(({ result, suggested, historyRevision }) => {
        if (!result?.versions?.[0] || !Array.isArray(result.entries)) throw Error()
        if (job.signal.aborted) return
        setRecord((previous) => {
          // Refresh the history without silently switching an open form to
          // another window's field mapping or rolling back a local revision.
          if (previous && (previous.historyRevision ?? 0) > historyRevision) return previous
          if (previous && previous.versions[0].revision !== result.versions[0].revision)
            return { ...previous, historyRevision, entries: result.entries, suggested: false }
          return { ...result, suggested, historyRevision }
        })
      })
      .catch(() => {
        if (!job.signal.aborted) fail(true)
      })
    return () => job.abort()
  }, [space, attempt, workspace.historyRevision])
  const commit: ComponentProps<typeof ChangeRoutine>['commit'] = async (body) => {
    if (working || busy || body.revision !== current?.revision)
      throw Error('This workspace changed. Check the latest version before applying.')
    setWorking(true)
    try {
      const { result, historyRevision } = await deskRequest('/routines', { space, ...body })
      if (result?.versions?.[0]?.revision !== body.revision + 1 || !Array.isArray(result.entries))
        throw Error('Could not confirm the change. Reload to check.')
      applyVersion({ ...result, historyRevision })
      void navigation.refreshSnapshot()
    } catch (error) {
      // A concurrent edit or a lost response may have advanced the setup.
      // Refresh without remounting the workbench or replaying the request.
      try {
        const { result, historyRevision } = await deskRequest('/routines', { action: 'inspect', space })
        if (result?.versions?.[0]?.revision > body.revision && Array.isArray(result.entries)) {
          applyVersion({ ...result, historyRevision })
          void navigation.refreshSnapshot()
        }
      } catch {}
      throw error
    } finally {
      setWorking(false)
    }
  }
  function applyVersion(next: Snapshot) {
    setRecord((previous) =>
      previous && (previous.historyRevision ?? 0) > (next.historyRevision ?? 0)
        ? { ...next, entries: previous.entries, historyRevision: previous.historyRevision }
        : next,
    )
  }
  return (
    <DesignContext.Provider
      value={{
        ...design,
        space,
        spaceName: current?.routine.name ?? workspace.name,
        accounts,
        refreshSnapshot: navigation.refreshSnapshot,
      }}
    >
      <div className="desk-home" hidden={!visible}>
        {visible && (
          <aside className="desk-side" aria-label="Workspace switcher">
            <div className="brand">
              <img src="/relay.svg" width={30} alt="" />
              Relay
            </div>
            <Destinations {...navigation} active={space} />
          </aside>
        )}
        <div className="desk-stage routine-stage" ref={stage}>
          <div className="desk-top">
            <SpaceIcon name={space} />
            <h1 className="desk-title">{current?.routine.name ?? workspace.name}</h1>
            <div className="desk-line desk-controls">
              {app && viewEntry && (
                <button type="button" className="btn" onClick={() => showEntry(false)}>
                  Back to app
                </button>
              )}
              <button
                className="btn"
                aria-expanded={opened}
                disabled={!record}
                onClick={() => (opened ? open(false) : customize(custom || dirty || generating || full))}
              >
                {opened ? <X size={15} /> : <Sparkles size={15} />}
                {opened ? 'Close designer' : 'Talk to Relay'}
              </button>
            </div>
          </div>
          {record && current ? (
            <>
              {error && (
                <div role="alert" className="desk-line desk-error">
                  Could not refresh saved entries. History may be out of date.
                  <button type="button" className="btn" onClick={() => retry((n) => n + 1)}>
                    Retry
                  </button>
                </div>
              )}
              <div className="desk-builder" hidden={!opened} inert={!!designer} aria-busy={!!designer}>
                <div className="front-mode" role="group" aria-label="What to change">
                  <button
                    aria-pressed={!full}
                    disabled={generating || dirty || !!design.frontend.preview}
                    onClick={() => customize(false)}
                  >
                    Routine
                  </button>
                  <button aria-pressed={full} disabled={working} onClick={() => customize(true)}>
                    Full workspace
                  </button>
                </div>
                <DesignerDrafts
                  draft={designer}
                  onHandled={onHandled}
                  mode={full ? 'full' : 'routine'}
                  busy={working || generating || busy || asking}
                  locked={dirty}
                  select={customize}
                />
                <div hidden={full}>
                  {custom && (
                    <p className="change-note">
                      These changes apply to the built-in routine. Switch to the built-in view to see them.
                    </p>
                  )}
                  <ChangeRoutine
                    space={space}
                    versions={record.versions}
                    accounts={accounts}
                    draftList={custom ? null : draftList}
                    working={working}
                    asking={asking}
                    onAsking={setAsking}
                    blocked={busy}
                    commit={commit}
                  />
                </div>
                {editor && (
                  <div hidden={!full}>
                    <p className="change-note">
                      Build a custom dashboard or interactive tool. Your routine, draft and entries stay in
                      the built-in view. A tool can request read-only access to saved entry summaries.
                    </p>
                    <Editor busy={generate} dirtyChanged={markDirty} close={() => open(false)} />
                    {opened && full && <AppRecovery space={space} />}
                  </div>
                )}
              </div>
              {app && (
                <div hidden={viewEntry} style={viewEntry ? undefined : { display: 'contents' }}>
                  <FrontendSurface edit={() => customize(true)} installed={() => open(false)} />
                </div>
              )}
              <div hidden={custom} inert={working}>
                <Workbench
                  space={space}
                  routine={current.routine}
                  entries={record.entries}
                  historyRevision={record.historyRevision}
                  suggested={record.suggested}
                  versions={record.versions}
                  reviewEntry={working ? undefined : entry}
                  onReviewed={onHandled}
                  draftListRef={setDraftList}
                  onBusyChange={block}
                  accounts={accounts}
                  connection={connection}
                  active={visible && !custom}
                />
              </div>
            </>
          ) : error ? (
            <div role="alert" className="desk-line desk-error">
              Could not open this workspace.
              <button type="button" className="btn" onClick={() => retry((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : (
            <p className="desk-body" role="status">
              Opening workspace…
            </p>
          )}
        </div>
      </div>
    </DesignContext.Provider>
  )
}
