import { defaultModules, noCheckout, webSearch, withoutCheckout } from '../../server/agent-modules.mjs'
import { RoleAccountAdvice } from '../teams/RoleAccountAdvice'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { resolveTurnPlan, resolveTurnSettings, roleModel } from '../../server/turn-settings.mjs'
import { useIntentKey } from '../useIntentKey'
import { DelegationNotice } from './AgentRows'
import {
  Archive,
  Check,
  ChevronRight,
  Crown,
  GitBranch,
  GitFork,
  Inbox,
  Library,
  FileCode2,
  BookmarkPlus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { by as byId } from '../model'
import { unique, uniqueById } from '../records'
import type { Panel, Worker } from '../types'
import { Context, usePanel } from './context'
import { AccountSelect, workerAccount } from './AccountSelect'
import { submit, value, Head, Footer, Missing } from './Panel'
import { onDemand } from '../onDemand'
import { ModuleButton, ModulesPanel } from './AgentModules'
import './role-builder.css'
import { RolePicker, roleSettings, type RoleDraft } from './RolePicker'
import { SaveRolePreset } from './SaveRolePreset'
import { ProfileChanges, type Profile } from './ProfileChanges'
import { ReplyBoundary, sameReply, useReplyFork } from './ReplyFork'

const AgentYaml = onDemand(() => import('./AgentYaml'), 'Opening agent YAML…')

type Draft = Profile & {
  fromPreset?: boolean
  nameEdited?: boolean
  isolated: boolean
  expectedLeadId: string | null
  expectedReceiveDelegation: boolean
}

function AgentSettings({
  creating,
  plan,
  source,
  allowCheckout,
  accountId,
  accountDefault,
  draft,
  change,
}: {
  creating: boolean
  plan: ReturnType<typeof resolveTurnPlan>
  source?: Pick<Worker, 'cwd' | 'branch'>
  allowCheckout: boolean
  accountId?: string
  accountDefault?: boolean
  draft: Draft
  change: (patch: Partial<Draft>) => void
}) {
  const { p, snapshot } = usePanel()
  const { model, effort, isolated } = draft
  const models = snapshot?.models || []
  const role = roleModel(p, draft)
  const defaultId = role || p.model || snapshot?.defaultModel
  const selected = models.find((m) => m.id === (model || defaultId))
  const choices = selected?.efforts || []
  const owner = { model, accountId, lead: draft.lead }
  const defaultEffort = resolveTurnSettings(p, owner, snapshot).effort
  const summary = [plan.settings.model, plan.settings.effort].filter(Boolean).join(' · ')
  return (
    <>
      {!p.demo && allowCheckout && !p.noRepository && (
        <div className="rd-stack rd-tight">
          <label className="rd-field rd-agent-checkout">
            Checkout
            <select
              aria-label="Checkout"
              name="checkout"
              value={noCheckout(draft) ? 'none' : isolated ? 'isolated' : 'shared'}
              onChange={(e) => {
                const choice = e.target.value
                const modules = draft.modules ?? defaultModules()
                const patch =
                  choice === 'none'
                    ? { modules: withoutCheckout(modules) }
                    : noCheckout(draft)
                      ? {
                          modules: {
                            ...modules,
                            sandbox: 'read-only' as const,
                            tools: modules.tools.filter((t) => t !== 'web_search'),
                          },
                        }
                      : {}
                change({ isolated: choice === 'isolated', ...patch })
              }}
            >
              <option value="none">No checkout · Research and chat</option>
              <option value="shared">Shared checkout{p.branch ? ' · ' + p.branch : ''}</option>
              <option value="isolated">New isolated Git worktree</option>
            </select>
          </label>
          {!noCheckout(draft) && isolated && (
            <span className="rd-muted">
              Starts from the latest commit on a new branch. Uncommitted changes stay in the shared checkout.
            </span>
          )}
        </div>
      )}
      {!p.demo && noCheckout(draft) && (
        <div className="rd-stack rd-tight">
          <span className="rd-muted">
            No local files or shell. Use the conversation, shared project context and selected tools.
          </span>
          {creating && draft.modules && (
            <label className="rd-check">
              <input
                type="checkbox"
                checked={webSearch(draft)}
                onChange={(e) => {
                  const modules = draft.modules!
                  change({
                    modules: {
                      ...modules,
                      tools: e.target.checked
                        ? [...modules.tools, 'web_search']
                        : modules.tools.filter((tool) => tool !== 'web_search'),
                    },
                  })
                }}
              />
              Allow hosted web search
            </label>
          )}
          {webSearch(draft) && (
            <span className="rd-muted">
              When supported by your model, search queries can leave the project.
            </span>
          )}
        </div>
      )}
      {!p.demo && !allowCheckout && !noCheckout(draft) && (
        <div className="rd-stack rd-tight">
          <span className="rd-name rd-inline">
            <GitBranch size={14} />
            {source?.cwd && source.cwd !== p.cwd ? 'Isolated worktree' : 'Shared checkout'} ·{' '}
            {source?.branch || p.branch}
          </span>
          <span className="rd-muted">{source?.cwd || p.cwd}</span>
        </div>
      )}
      {(!creating || !p.demo) && (
        <details
          className="rd-deps rd-agent-options"
          onToggle={(e) => {
            if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' })
          }}
        >
          <summary>
            <SlidersHorizontal size={15} />
            {creating
              ? 'Model & reasoning'
              : p.demo
                ? 'Custom instructions'
                : 'Model, reasoning & instructions'}
            {creating && (
              <span className="rd-fill rd-muted rd-ellipsis" title={summary}>
                {summary || 'Default'}
              </span>
            )}
            <ChevronRight size={14} />
          </summary>
          <div className="rd-stack">
            {!p.demo && (
              <>
                <label className="rd-field">
                  Model
                  <select
                    aria-label="Model"
                    name="model"
                    value={model}
                    onChange={(e) => change({ model: e.target.value, effort: '' })}
                  >
                    <option value="">
                      {role ? 'Role default' : accountDefault ? 'Account default' : 'Project default'}
                      {defaultId ? ' · ' + defaultId : ''}
                    </option>
                    {model && !models.some((m) => m.id === model) && (
                      <option value={model}>{model} · saved</option>
                    )}
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="rd-field">
                  Reasoning effort
                  <select
                    aria-label="Reasoning effort"
                    name="effort"
                    value={effort}
                    onChange={(e) => change({ effort: e.target.value })}
                  >
                    <option value="">Default{defaultEffort ? ' · ' + defaultEffort : ''}</option>
                    {effort && !choices.includes(effort) && <option value={effort}>{effort} · saved</option>}
                    {choices.map((v) => (
                      <option key={v} value={v}>
                        {v === 'xhigh' ? 'Extra high' : v.charAt(0).toUpperCase() + v.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>
                {!models.length && (
                  <span className="rd-muted">Connect to Codex to choose from your account’s models.</span>
                )}
              </>
            )}
            {!creating && (
              <label className="rd-field">
                Custom instructions
                <textarea
                  rows={3}
                  aria-label="Custom instructions"
                  name="instructions"
                  value={draft.instructions}
                  onChange={(e) => change({ instructions: e.target.value })}
                  placeholder="e.g. Keep API changes backward compatible and test error cases."
                />
                <span className="rd-muted">
                  {p.demo ? 'Saved in this demo only.' : 'Applies to new assignments for this agent.'}
                </span>
              </label>
            )}
          </div>
        </details>
      )}
      {p.effortPolicy && p.effortPolicy !== 'off' && (
        <span className={plan.hold ? 'rd-warn' : 'rd-muted'} role="status">
          {plan.hold
            ? 'Next turn on hold. ' + plan.hold
            : 'Project policy · ' +
              (draft.lead ? 'Lead' : 'Worker') +
              ' · ' +
              plan.settings.effort +
              ' reasoning'}
          {role && !model && ' · Role default · ' + role}
          {effort &&
            effort !== plan.settings.effort &&
            ' Your saved preference stays available if the policy changes.'}
        </span>
      )}
    </>
  )
}

type ImportThread = { id: string; name?: string; preview?: string; cwd?: string }
type ThreadListing = {
  cwd?: string
  accountId: string
  loading?: boolean
  items?: ImportThread[]
  expired?: boolean
}

// If a response is lost, Back and reselect must retain the submitted fields
// (including the automatically chosen skin) and key for that exact source.
type ForkRetry = { selection: NonNullable<Panel['replyFork']>; draft: Draft; attempts: Map<string, string> }
const retries = new WeakMap<Panel, ForkRetry>()

export function WorkerForm() {
  const scope = usePanel()
  const { p, panel, snapshot } = scope
  const w = byId(p, panel.id),
    fork = byId(p, panel.worker)
  const [choice, chooseCreate] = useState(() => unique(p.workers, panel.parentThread)?.accountId ?? 'default')
  const [importChoice, chooseImport] = useState(panel.importThread?.accountId ?? 'default')
  const [importing, setImporting] = useState(!!panel.importThread)
  const account = workerAccount(scope, importing ? importChoice : ((w || fork)?.accountId ?? choice))
  const choose = importing ? chooseImport : chooseCreate
  // Check the import source even while its draft is hidden behind Create.
  function importOffline(id: string) {
    if (p.activityStale) return true
    const source = importing && id === importChoice ? account : workerAccount(scope, id)
    if (source) return !!source.problem
    const primary = snapshot?.accounts?.find((a) => a.id === 'default') ?? snapshot
    return primary?.online === false || primary?.signedIn === false
  }
  return (
    <Context.Provider value={account?.context ?? scope}>
      <WorkerFields {...{ w, fork, account, choose, importing, setImporting, importChoice, importOffline }} />
    </Context.Provider>
  )
}

type WorkerFieldsProps = {
  w?: Worker
  fork?: Worker
  account: ReturnType<typeof workerAccount>
  choose: (id: string) => void
  importing: boolean
  setImporting: (value: boolean) => void
  importChoice: string
  importOffline: (id: string) => boolean
}

function WorkerFields({
  w,
  fork,
  account,
  choose,
  importing,
  setImporting,
  importChoice,
  importOffline,
}: WorkerFieldsProps) {
  const { p, panel, parentPanel, act, run, open, close, busy, snapshot, foreground } = usePanel()
  const reply = useReplyFork(fork)
  const { selection } = reply
  const forking = !!panel.worker
  const parent = unique(p.workers, panel.parentThread)
  function childName() {
    if (!parent) return ''
    const used = new Set(p.workers.map((w) => w.name.toLowerCase()))
    let n = 1
    while (used.has((parent.name + ' · ' + n).toLowerCase())) n++
    return parent.name + ' · ' + n
  }
  const keyboardSubmit = useRef(false)
  const delegationHint = useId()
  const roleId = useId()
  const [discovery] = useState(() => panel.importThread && { ...panel.importThread })
  const requested = useRef(false)
  const prefillName = useRef(false)
  const [listing, setListing] = useState<ThreadListing>()
  const [importId, setImportId] = useState<string | null>('')
  const [picking, setPicking] = useState<boolean | NonNullable<Panel['rolePreset']>>(
    panel.rolePreset ?? false,
  )
  const presetButton = useRef<HTMLButtonElement>(null)
  const [roleUndo, setRoleUndo] = useState<Partial<Draft>>()
  const [savingRole, setSavingRole] = useState(false)
  const [modulesOpen, setModulesOpen] = useState(false)
  const [yaml, setYaml] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const currentLead = p.workers.find((x) => x.lead && !x.archived)
  const otherLead = currentLead !== w ? currentLead : undefined
  const source = w || fork
  const savedDelegation = w?.receiveDelegation === undefined || w.receiveDelegation === true
  const initial: Draft = {
    name: w?.name || (fork ? fork.name + ' fork' : childName()),
    skin: w?.skin ?? p.workers.length % 6,
    role: source?.role || parent?.role || '',
    model: source?.model || '',
    effort: source?.effort || '',
    instructions: source?.instructions || '',
    modules: source?.modules ?? (p.noRepository && !source ? defaultModules(true) : undefined),
    isolated: !!p.isolated,
    lead: w?.lead || false,
    expectedLeadId: currentLead?.id ?? null,
    receiveDelegation: savedDelegation,
    expectedReceiveDelegation: savedDelegation,
  }
  const [retry] = useState(() => {
    if (!selection || !parentPanel) return
    const previous = retries.get(parentPanel)
    return previous && sameReply(selection, previous.selection)
      ? previous
      : { selection, draft: initial, attempts: new Map<string, string>() }
  })
  const intent = useIntentKey(retry?.attempts)
  // Imports and new agents have separate drafts. Switching tabs must never
  // carry a preset onto an existing Codex thread or erase unsaved edits.
  const [createDraft, setCreateDraft] = useState(retry?.draft ?? initial)
  const [importDraft, setImportDraft] = useState(initial)
  const draft = importing ? importDraft : createDraft
  const { name: workerName, skin, lead, expectedLeadId, receiveDelegation, expectedReceiveDelegation } = draft
  const delegationChanged = !!w && expectedReceiveDelegation !== savedDelegation
  // A live snapshot supplies the comparison, never the revision submitted
  // with an already-open draft. Only an explicit merge advances the base.
  const revision = w?.profileRevision ?? 0
  const [base, setBase] = useState({ revision, fields: initial, merged: false })
  const stale = !!w && base.revision !== revision
  const profileNotice = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)
  const profileBlocked = stale || !!w?.archived
  useLayoutEffect(() => {
    if (profileBlocked) {
      setConfirmArchive(false)
      // The notice can push the field being typed in behind the sticky footer.
      // Keep the caret visible without taking focus away from the draft.
      const field = document.activeElement
      const form = profileNotice.current?.closest('form')
      if (field instanceof HTMLElement && form?.contains(field) && field.matches('input,textarea,select'))
        field.scrollIntoView({ block: 'center' })
    }
    if (restoreFocus.current) {
      restoreFocus.current = false
      profileNotice.current?.focus()
    }
  }, [profileBlocked, base, revision])
  function merge(patch: Partial<Profile>) {
    change({
      ...patch,
      ...(patch.lead !== undefined && { expectedLeadId: initial.expectedLeadId }),
      ...(patch.receiveDelegation !== undefined && { expectedReceiveDelegation: savedDelegation }),
    })
    restoreFocus.current = true
    setBase({ revision, fields: initial, merged: true })
  }
  function change(patch: Partial<Draft>) {
    const update = importing ? setImportDraft : setCreateDraft
    update((prev) => ({ ...prev, ...patch }))
    // Never undo subsequent typing or put one model's effort on another
    // model. Changing account also resets this pair, even to blank values.
    if (!importing && roleUndo) {
      const remaining = { ...roleUndo }
      for (const key of Object.keys(patch) as (keyof Draft)[]) delete remaining[key]
      if ('model' in patch || 'effort' in patch) {
        delete remaining.model
        delete remaining.effort
        delete remaining.fromPreset
      }
      setRoleUndo(Object.keys(remaining).some((key) => key !== 'fromPreset') ? remaining : undefined)
    }
  }
  const creating = !panel.id && !panel.worker && !importing
  const allowCheckout = creating && !panel.file && panel.evidenceKind !== 'review'
  const choosingAccount = creating || importing
  const settings = roleSettings(draft, p, snapshot, account?.useAccountDefault, lead)
  const plan = resolveTurnPlan(p, { ...draft, accountId: account?.id }, snapshot)
  const unavailable =
    choosingAccount &&
    !account?.problem &&
    !!settings.warning &&
    !!(draft.fromPreset || draft.model || draft.effort)
  const changingLead = lead || !!w?.lead
  const leadChanged = changingLead && (currentLead?.id ?? null) !== expectedLeadId
  const blocked =
    profileBlocked ||
    (creating && !allowCheckout && noCheckout(draft) && !p.noRepository) ||
    !!account?.selected?.accountChanged ||
    leadChanged ||
    delegationChanged ||
    unavailable ||
    (!!selection && !reply.point) ||
    (!w && !!account?.problem)
  const currentCount = p.workers.filter((x) => !x.archived).length + (w ? 0 : 1)
  const extra = Math.max((p.workerLimit || 0) - currentCount, 0)

  // Another tab can claim a thread while the list is open or still in flight.
  const owned = new Set<string>()
  if (listing) {
    for (const project of [p, ...(snapshot?.projects ?? [])]) {
      for (const worker of project.workers) if (worker.codex) owned.add(worker.codex)
    }
  }
  const offline = importOffline(importChoice)
  const sameCheckout = listing && listing.cwd === p.cwd && listing.accountId === importChoice && !p.demo
  const items =
    sameCheckout && !offline && listing.items
      ? uniqueById(listing.items).filter(
          (row) => !owned.has(row.id) && (row.cwd === undefined || row.cwd === p.cwd),
        )
      : undefined
  const selected = items?.find((row) => row.id === importId)
  const canImport = !!selected && !busy && foreground !== false
  const lostSelection =
    !!importId && (offline || !sameCheckout || owned.has(importId) || (!listing.loading && !selected))
  useLayoutEffect(() => {
    if (listing && !listing.expired && (offline || !sameCheckout))
      setListing({ cwd: listing.cwd, accountId: listing.accountId, expired: true })
    // A later refresh must not silently reselect a thread that disappeared.
    if (lostSelection) {
      prefillName.current = false
      setImportId(null)
      setImportDraft((draft) => (draft.nameEdited ? draft : { ...draft, name: '' }))
    } else if (selected && prefillName.current) {
      prefillName.current = false
      // A preview can contain private prompt text. Only offer an actual name
      // from this read, and never overwrite typing while the list was loading.
      const name = selected.name?.trim().slice(0, 28)
      if (
        name &&
        !p.workers.some((x) => !x.archived && (x.id === name || x.name.toLowerCase() === name.toLowerCase()))
      )
        setImportDraft((draft) => (draft.nameEdited === undefined ? { ...draft, name } : draft))
    }
  }, [listing, offline, sameCheckout, lostSelection, selected, p.workers])

  function getItems(accountId = importChoice) {
    const expired = importOffline(accountId)
    const request = { cwd: p.cwd, accountId, expired, loading: !expired }
    setImporting(true)
    setListing(request)
    if (expired) return
    // Allow switching accounts during a slow read. Only the latest live
    // request can populate the picker, even after a switch back to its source.
    function finish(items?: ImportThread[]) {
      setListing((current) => (current === request ? { ...request, items, loading: false } : current))
    }
    act('listThreads', accountId === 'default' ? {} : { accountId }).then(
      (items) => finish(Array.isArray(items) ? items : undefined),
      () => finish(),
    )
  }
  function changeAccount(id: string) {
    if (busy || id === account?.id) return
    choose(id)
    change({ model: '', effort: '', ...(importing && !draft.nameEdited && { name: '' }) })
    if (importing) {
      requested.current = true
      prefillName.current = false
      setImportId('')
      getItems(id)
    }
  }
  const invalidDiscovery =
    discovery?.id !== panel.importThread?.id ||
    discovery?.cwd !== panel.importThread?.cwd ||
    (discovery?.accountId ?? 'default') !== (panel.importThread?.accountId ?? 'default') ||
    (!!discovery && !!(panel.id || panel.worker || panel.replyFork || p.demo))
  useLayoutEffect(() => {
    if (!discovery || invalidDiscovery || requested.current || foreground === false || busy) return
    requested.current = true
    if (!discovery.cwd || discovery.cwd !== p.cwd || !discovery.id?.trim()) {
      setImportId(null)
      return
    }
    prefillName.current = !offline
    setImportId(offline ? null : discovery.id)
    getItems()
  })
  function save(fields: FormData) {
    if (busy || blocked || invalidDiscovery) return
    if (choosingAccount && account && fields.get('accountId') !== account.id) return
    if (
      importing &&
      (!canImport || fields.get('importId') !== selected.id || !workerName.trim() || !value(fields, 'role'))
    )
      return
    // The demo hides model settings. Editing other fields must preserve
    // values from the reviewed draft even when no select is rendered.
    const data = {
      name: workerName.trim(),
      ...(creating && draft.modules && { modules: draft.modules }),
      role: w ? draft.role.trim() : value(fields, 'role'),
      skin,
      lead,
      receiveDelegation,
      expectedLeadId: changingLead ? expectedLeadId : w ? (currentLead?.id ?? null) : undefined,
      model: w ? draft.model : value(fields, 'model'),
      effort: w ? draft.effort : value(fields, 'effort'),
      instructions: w ? draft.instructions.trim() : value(fields, 'instructions'),
      isolated: fields.get('checkout') === 'isolated',
    }
    if (w)
      run(
        'editWorker',
        { ...data, id: w.id, expectedReceiveDelegation, expectedProfileRevision: base.revision },
        () => open({ kind: 'thread', id: w.id }),
      )
    else {
      const payload = {
        ...data,
        ...(choosingAccount && account && account.id !== 'default' && { accountId: account.id }),
        fork: fork?.id,
        ...(parent && { parentThread: parent.id }),
        ...(reply.point && { forkPoint: reply.point }),
        importId: importing ? selected?.id : undefined,
      }
      if (retry && parentPanel) retries.set(parentPanel, { ...retry, draft })
      const focusComposer = creating && keyboardSubmit.current
      run('worker', { ...payload, key: intent.keyFor(payload) }, (id) => {
        intent.clear()
        if (retry && parentPanel) retries.delete(parentPanel)
        if (panel.onWorkerCreated) {
          panel.onWorkerCreated(id)
          close()
          return
        }
        open(
          panel.file || panel.contextDraft
            ? {
                kind: 'task',
                worker: id,
                file: panel.file,
                reviewDraft: panel.reviewDraft,
                contextDraft: panel.contextDraft,
                evidenceKind: panel.evidenceKind,
                replySource: panel.replySource,
                fileEvidence: panel.fileEvidence,
              }
            : { kind: 'thread', id, ...(focusComposer && { focusComposer: true }) },
        )
      })
    }
  }
  if (invalidDiscovery || (panel.parentThread && (!parent || parent.archived))) return <Missing />
  if (('replyFork' in panel || selection) && (!selection || !panel.worker || panel.id)) return <Missing />
  if ((panel.id && !w) || (panel.worker && !fork && !selection)) return <Missing />
  const canCapture =
    w &&
    !profileBlocked &&
    (w.provider ?? 'codex') === 'codex' &&
    !w.threadAccountMismatch &&
    unique(p.workers, panel.id) === w
  function applyRole(values: RoleDraft & { isolated?: boolean }) {
    if (p.noRepository) values = { ...values, modules: withoutCheckout(values.modules), isolated: false }
    const undo: Partial<Draft> = {}
    if (draft.name !== values.name) undo.name = draft.name
    for (const key of ['role', 'instructions'] as const)
      if (draft[key] !== values[key]) undo[key] = draft[key]
    if (JSON.stringify(draft.modules) !== JSON.stringify(values.modules)) undo.modules = draft.modules
    if (values.isolated !== undefined && draft.isolated !== values.isolated) undo.isolated = draft.isolated
    if (draft.model !== values.model || draft.effort !== values.effort) {
      undo.model = draft.model
      undo.effort = draft.effort
    }
    if (Object.keys(undo).length) setRoleUndo({ ...undo, fromPreset: draft.fromPreset })
    setCreateDraft({
      ...draft,
      ...values,
      modules: values.modules,
      fromPreset: true,
    })
    setPicking(false)
    setYaml(false)
  }
  const moduleProps = {
    value: draft.modules,
    revision: source?.definitionRevision,
    change: creating
      ? (modules: NonNullable<Draft['modules']>) => {
          change({ modules })
          setModulesOpen(false)
        }
      : undefined,
  }
  if (modulesOpen && (creating || source?.modules))
    return <ModulesPanel {...moduleProps} back={() => setModulesOpen(false)} />
  if ((creating || w) && savingRole)
    return (
      <SaveRolePreset
        draft={draft}
        creating={creating}
        blocked={!creating && !canCapture}
        back={() => setSavingRole(false)}
      />
    )
  if (yaml && (creating || canCapture))
    return <AgentYaml draft={draft} back={() => setYaml(false)} apply={creating ? applyRole : undefined} />
  if (creating && picking)
    return (
      <RolePicker
        initial={typeof picking === 'object' ? picking : undefined}
        draft={draft}
        allowCheckout={allowCheckout}
        accountId={account?.id}
        lead={lead}
        accountDefault={account?.useAccountDefault}
        back={() => setPicking(false)}
        apply={applyRole}
      />
    )
  const forkTitle = selection ? 'Fork from this reply' : fork && 'Fork ' + fork.name
  return (
    <>
      <Head
        icon={
          forking ? (
            <GitFork size={19} />
          ) : (
            <Avatar
              skin={skin}
              size={40}
              {...(!p.demo && !plan.hold && !settings.warning && plan.settings)}
            />
          )
        }
        title={
          parent
            ? 'New subthread'
            : w
              ? 'Edit agent'
              : forkTitle || (importing ? 'Import a thread' : 'Add agent')
        }
        actions={
          (creating || canCapture) && (
            <button
              type="button"
              className="rd-btn rd-mini"
              aria-label="Agent YAML"
              title="Agent YAML"
              disabled={busy}
              onClick={() => setYaml(true)}
            >
              <FileCode2 size={14} /> YAML
            </button>
          )
        }
        detail={p.demo ? p.name + ' · Demo' : p.name}
      />
      {selection && reply.warning && (
        <div className="rd-alert" role="alert">
          {reply.warning}
        </div>
      )}
      <form
        aria-label={selection ? 'Fork from this reply' : undefined}
        onSubmit={submit(save)}
        className="rd-form rd-agent-form"
        onKeyDown={(event) => {
          // Apply role remounts the focused name field. A held Enter there
          // must not turn a preview into a request to create the agent.
          if (
            creating &&
            event.repeat &&
            event.key === 'Enter' &&
            !event.nativeEvent.isComposing &&
            (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement)
          )
            event.preventDefault()
        }}
        onClickCapture={(event) => {
          // Native keyboard activation (including implicit Enter) has no
          // click count. Touch creation should not open the software keyboard.
          if ((event.target as Element).closest('button[type="submit"]'))
            keyboardSubmit.current = event.detail === 0
          // The sticky Create button can appear under Apply role on small screens.
          if (creating && event.detail > 1 && (event.target as Element).closest('.rd-foot')) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
        <div className="rd-body" inert={!!w && busy}>
          {w && !busy && (profileBlocked || base.merged) && (
            <div ref={profileNotice} tabIndex={-1}>
              {w.archived ? (
                <p className="rd-box rd-callout" role="alert">
                  This agent was archived. You can copy your edits or restore the agent before saving.
                </p>
              ) : stale ? (
                <ProfileChanges
                  key={revision}
                  before={base.fields}
                  draft={draft}
                  saved={initial}
                  apply={merge}
                />
              ) : (
                <p role="status" className="rd-muted">
                  Draft updated. Review your edits before saving.
                </p>
              )}
            </div>
          )}
          {parent && (
            <div className="rd-box">
              Under <strong>{parent.name}</strong> · Starts with an empty conversation. Use Fork thread
              instead to copy chat history.
            </div>
          )}
          {!p.demo && !p.noRepository && !w && !forking && !parent && (
            <div className="rd-tabs">
              <button type="button" aria-pressed={!importing} onClick={() => setImporting(false)}>
                Create
              </button>
              <button type="button" aria-pressed={importing} disabled={busy} onClick={() => getItems()}>
                Import from Codex
              </button>
            </div>
          )}
          {account && (
            <AccountSelect
              account={account}
              mode={w ? 'edit' : forking ? 'fork' : importing ? 'import' : 'create'}
              choose={changeAccount}
            />
          )}
          {creating && account && (
            <RoleAccountAdvice
              p={p}
              snapshot={snapshot}
              draft={{ lead, accountId: account.id, model: draft.model, effort: draft.effort }}
            />
          )}
          {importing && (
            <div className="rd-stack rd-tight">
              <div className="rd-inline rd-space">
                <span className="rd-name">Threads in this repository</span>
                <button
                  type="button"
                  className="rd-icon"
                  disabled={busy || offline || listing?.loading}
                  onClick={() => getItems()}
                  title="Refresh threads"
                >
                  <RefreshCw size={14} />
                </button>
              </div>
              <span className="rd-muted rd-copy" dir="ltr">
                {p.cwd}
              </span>
              <DelegationNotice />
              {offline ? (
                <div className="rd-muted" role="status">
                  Reconnect to Codex, then refresh the thread list.
                </div>
              ) : listing?.loading ? (
                <div className="rd-muted" role="status">
                  Reading Codex threads…
                </div>
              ) : !sameCheckout ? (
                <div className="rd-muted" role="status">
                  Checkout changed. Refresh to load its threads.
                </div>
              ) : listing.expired ? (
                <div className="rd-muted" role="status">
                  Refresh the thread list and choose a thread again.
                </div>
              ) : items?.length ? (
                <>
                  {importId === null && (
                    <span className="rd-warn" role="status">
                      Selection cleared. Choose a thread to continue.
                    </span>
                  )}
                  <select
                    required
                    name="importId"
                    aria-label="Codex thread"
                    value={selected?.id ?? ''}
                    onChange={(e) => {
                      const next = items.find((it) => it.id === e.target.value)
                      const name = (next?.name || next?.preview || '').slice(0, 28)
                      setImportId(e.target.value)
                      if (!draft.nameEdited) change({ name })
                    }}
                  >
                    <option value="">Select a thread</option>
                    {items.map((it) => (
                      <option key={it.id} value={it.id}>
                        {(it.name || it.preview || 'Untitled').slice(0, 80)} · {it.id.slice(-8)}
                      </option>
                    ))}
                  </select>
                  {selected && (
                    <span className="rd-muted rd-copy" dir="ltr">
                      Thread ID · {selected.id}
                    </span>
                  )}
                </>
              ) : (
                <div className="rd-muted" role="status">
                  {items
                    ? 'No other Codex threads found here.'
                    : 'Could not load threads. Refresh to try again.'}
                </div>
              )}
            </div>
          )}
          {selection && <ReplyBoundary selection={selection} />}
          {fork && !selection && (
            <div className="rd-box">
              The new thread inherits {fork.name}’s conversation. Its assignments stay separate.
            </div>
          )}
          <label className="rd-field">
            Agent name
            <input
              required
              autoFocus={!importing && !selection}
              value={workerName}
              onChange={(e) =>
                change({ name: e.target.value, ...(importing && { nameEdited: !!e.target.value.trim() }) })
              }
              placeholder="e.g. Nova"
              autoComplete="off"
            />
          </label>
          <div className="rd-field">
            <div className="rd-inline rd-space rd-wrap">
              <label htmlFor={roleId}>Role or purpose</label>
              {creating && (
                <div className="rd-inline rd-wrap">
                  {roleUndo && (
                    <button
                      type="button"
                      className="rd-link"
                      title="Undo the last role preset and keep later edits"
                      disabled={busy}
                      onClick={() => {
                        setCreateDraft({ ...draft, ...roleUndo })
                        setRoleUndo(undefined)
                        presetButton.current?.focus()
                      }}
                    >
                      <Undo2 size={14} /> Undo role
                    </button>
                  )}
                  <button
                    ref={presetButton}
                    type="button"
                    className="rd-link"
                    disabled={busy}
                    onClick={() => setPicking(true)}
                  >
                    <Library size={14} /> Use a role preset
                  </button>
                </div>
              )}
            </div>
            <input
              id={roleId}
              name="role"
              required
              value={draft.role}
              onChange={(e) => change({ role: e.target.value })}
              placeholder="e.g. Analyze customer feedback"
            />
          </div>
          {creating && !allowCheckout && noCheckout(draft) && !p.noRepository && (
            <p role="alert" className="rd-warn">
              Choose a role with a checkout for file assignments.
            </p>
          )}
          {creating && (
            <label className="rd-field">
              <span>
                Custom instructions{' '}
                <span aria-hidden="true" className="rd-muted">
                  · Optional
                </span>
              </span>
              <textarea
                rows={3}
                aria-label="Custom instructions"
                name="instructions"
                value={draft.instructions}
                onChange={(e) => change({ instructions: e.target.value })}
                placeholder="How should this agent work? Describe any rules to follow and how to share results."
              />
            </label>
          )}
          {(creating || draft.modules) && <ModuleButton {...moduleProps} open={() => setModulesOpen(true)} />}
          <AgentSettings
            creating={creating}
            plan={plan}
            accountId={account?.id}
            source={selection || source}
            accountDefault={account?.useAccountDefault}
            draft={draft}
            change={change}
            allowCheckout={allowCheckout}
          />
          <div className="rd-box rd-access">
            <div className="rd-inline rd-wrap rd-space">
              <label className="rd-check">
                <input
                  type="checkbox"
                  checked={lead}
                  onChange={(e) =>
                    change({ lead: e.target.checked, expectedLeadId: currentLead?.id ?? null })
                  }
                />
                <Crown size={15} />
                <span className="rd-name">Team lead</span>
              </label>
              <label className="rd-check">
                <input
                  type="checkbox"
                  name="receiveDelegation"
                  aria-describedby={delegationHint}
                  checked={receiveDelegation}
                  disabled={delegationChanged}
                  onChange={(e) => change({ receiveDelegation: e.target.checked })}
                />
                <Inbox size={15} />
                <span className="rd-name">Receive assignments from lead</span>
              </label>
            </div>
            {lead && (
              <p className="rd-muted">
                {otherLead ? 'Replaces ' + otherLead.name + ' as lead. ' : ''}Leads can delegate tasks to
                agents who accept them.
                {extra
                  ? ' This project has room for ' + extra + ' more agents.'
                  : ' The lead can only use existing agents.'}
              </p>
            )}
            {!profileBlocked && leadChanged && (
              <div className="rd-warn" role="alert">
                {currentLead
                  ? currentLead.name + ' is now the team lead.'
                  : 'The project no longer has a lead.'}{' '}
                <button
                  type="button"
                  className="rd-link"
                  onClick={() => change({ expectedLeadId: currentLead?.id ?? null })}
                >
                  {lead ? 'Confirm lead selection' : 'Confirm removal'}
                </button>
              </div>
            )}
            {lead && !p.demo && (
              <button
                type="button"
                className="rd-link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => open({ kind: 'settings' })}
              >
                Agent limits
                <ChevronRight size={13} />
              </button>
            )}
            <p id={delegationHint} hidden={receiveDelegation} className="rd-muted">
              Only applies to new tasks delegated by the lead. Existing work, direct assignments, manual
              missions and messages are unaffected.
            </p>
            {!profileBlocked && delegationChanged && (
              <div className="rd-warn" role="alert">
                The saved setting is now {savedDelegation ? 'on' : 'off'}.{' '}
                <button
                  type="button"
                  className="rd-link"
                  onClick={() =>
                    change({ receiveDelegation: savedDelegation, expectedReceiveDelegation: savedDelegation })
                  }
                >
                  Use saved setting
                </button>
              </div>
            )}
          </div>
          {unavailable && (
            <div className="rd-box rd-callout" role="alert">
              {settings.warning}
              {settings.chooseModel ? (
                <button
                  type="button"
                  className="rd-link"
                  onClick={(e) => {
                    const select =
                      e.currentTarget.form?.querySelector<HTMLSelectElement>('select[name=model]')
                    const details = select?.closest('details')
                    if (details) details.open = true
                    select?.focus()
                  }}
                >
                  Choose model
                </button>
              ) : (
                <button
                  type="button"
                  className="rd-link"
                  onClick={() => change({ model: settings.model, effort: settings.effort })}
                >
                  Use defaults
                </button>
              )}
            </div>
          )}
          {w && !profileBlocked && (
            <div className="rd-inline rd-wrap">
              {confirmArchive ? (
                <>
                  <span className="rd-muted rd-fill">Archive this thread{p.demo ? '' : ' in Codex'}?</span>
                  <button type="button" className="rd-btn rd-mini" onClick={() => setConfirmArchive(false)}>
                    Keep
                  </button>
                  <button
                    type="button"
                    className="rd-danger rd-mini"
                    disabled={busy}
                    onClick={() => run('archive', { id: w.id }, close)}
                  >
                    Archive
                  </button>
                </>
              ) : (
                <button type="button" className="rd-link rd-warn" onClick={() => setConfirmArchive(true)}>
                  <Archive size={14} />
                  Archive thread
                </button>
              )}
            </div>
          )}
        </div>
        <Footer
          disabled={
            blocked || !workerName.trim() || (creating && !draft.role.trim()) || (importing && !canImport)
          }
          label={
            parent
              ? 'Create subthread'
              : w
                ? 'Save changes'
                : forking
                  ? 'Fork thread'
                  : importing
                    ? 'Import thread'
                    : 'Create agent'
          }
          icon={w ? <Check size={15} /> : forking ? <GitFork size={15} /> : <Plus size={16} />}
        >
          {(creating || canCapture) && (
            <button
              type="button"
              className="rd-link rd-save-role"
              aria-label="Save as role preset"
              title="Save as role preset"
              disabled={busy || !workerName.trim() || !draft.role.trim()}
              onClick={() => setSavingRole(true)}
            >
              <BookmarkPlus size={16} /> <span>Save as role preset</span>
            </button>
          )}
          {profileBlocked && !busy && (
            <button type="button" className="rd-btn rd-mini" onClick={() => profileNotice.current?.focus()}>
              {w?.archived ? 'Agent archived' : 'Review changes'}
            </button>
          )}
        </Footer>
      </form>
    </>
  )
}
