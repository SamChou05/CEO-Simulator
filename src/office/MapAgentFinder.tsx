import { useContext, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { FindDialog } from '../FindDialog'
import { Avatar } from '../Avatar'
import { useMapLook } from './MapAppearance'
import { MapSavedGroups } from './MapSavedGroups'
import { useSavedGroups } from './mapGroupStore'
import { Bookmark, CheckSquare, ListChecks, Square, UserRoundSearch, UsersRound, X } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { currentTask } from '../model'
import { uniqueById } from '../records'
import type { Project, Worker } from '../types'
import type { MissionScope } from '../missions/scope'
import { MapAccounts } from './MapCard'
import { useMapAccents } from './mapAccents'
import './map-agent-finder.css'

type Props = {
  p: Project
  workers: Worker[]
  scope?: MissionScope
  connecting: boolean
  sender?: string
  select: (id: string) => void
  trigger: Ref<HTMLButtonElement>
  openFinder: Ref<(editing?: boolean, pair?: boolean) => void>
  changeSender?: () => void
  group?: ReadonlySet<string>
  apply?: (ids: string[]) => void
}

export function MapAgentFinder({
  p,
  workers,
  scope,
  connecting,
  sender,
  select,
  trigger,
  openFinder,
  changeSender,
  group,
  apply,
}: Props) {
  const { lookup } = useContext(MapAccounts)
  const { avatars } = useMapLook()
  const { get } = useMapAccents()
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [searching, show] = useState(false)
  const [bothSteps, setBothSteps] = useState(false)
  const [draft, pick] = useState<ReadonlySet<string>>()
  const saved = useSavedGroups(p)
  const [groups, browse] = useState<{ create?: string[] }>()
  const hasGroups = !!apply && !connecting && !!saved.groups?.length
  if (groups && (!apply || connecting)) browse(undefined)
  function start(editing = false, pair = false) {
    setBothSteps(connecting && pair)
    setQuery('')
    pick(editing ? group : undefined)
    show(true)
    dialog.current?.showModal()
  }
  useImperativeHandle(openFinder, () => start)
  const from = sender && connecting ? workers.find((worker) => worker.id === sender) : undefined
  const label = connecting
    ? sender
      ? 'Find recipient'
      : 'Find sender'
    : lookup
      ? 'Find agents by account'
      : 'Find agent'
  // Do not index hidden assignments or a checkout path. A role, an accent
  // label and the current in-scope task supplement the displayed identity.
  const terms = query.toLowerCase().trim().split(/\s+/)
  const matches: { worker: Worker; account?: ReturnType<NonNullable<typeof lookup>>; detail: string }[] = []
  const available: string[] = []
  if (searching) {
    const current = new Set(uniqueById(p.workers))
    for (const worker of workers) {
      if (!current.has(worker) || (connecting && (worker.id === sender || worker.provider === 'claude')))
        continue
      if (identifier(worker.id)) available.push(worker.id)
      const account = lookup?.(worker)
      const active = currentTask(p, worker)
      const task = active && (!scope || scope.tasks.has(active.id)) ? active.title : ''
      const tag = get(worker.id)?.label
      const byRole = query.trim() && terms.some((term) => worker.role?.toLowerCase().includes(term))
      const detail = [tag, byRole ? worker.role : task || worker.role].filter(Boolean).join(' · ')
      const index = [worker.name, worker.role, tag, task, account?.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!terms.every((term) => index.includes(term))) continue
      matches.push({ worker, account, detail })
    }
  }
  // Keep explicit picks through query changes. Only unique agents still on
  // this map can be applied, never a hidden or stale result.
  const picked = draft ? available.filter((id) => draft.has(id)) : matches.map(({ worker }) => worker.id)
  const quick = !draft && !!query.trim() && picked.length > 1 && picked.every(identifier)
  function nextStep() {
    setQuery('')
    const sheet = dialog.current
    sheet?.querySelector('input')?.focus()
    sheet?.querySelector('.map-account-results')?.scrollTo(0, 0)
  }
  function choose(worker: Worker) {
    if (draft) {
      const next = new Set(draft)
      if (next.has(worker.id)) next.delete(worker.id)
      else next.add(worker.id)
      pick(next)
      return
    }
    if (bothSteps && !sender) {
      nextStep()
      select(worker.id)
      return
    }
    dialog.current?.close()
    select(worker.id)
  }
  if (!lookup && !searching && !group && !hasGroups && workers.length < 2) return null
  return (
    <>
      {!connecting && (
        <button
          type="button"
          ref={trigger}
          className="map-find-account"
          title={
            apply
              ? 'Find an agent or group by name, ' + (lookup ? 'account, ' : '') + 'role, label or task'
              : label
          }
          aria-label={label}
          aria-keyshortcuts={apply ? 'Meta+F Control+F' : undefined}
          aria-haspopup="dialog"
          onClick={() => start()}
        >
          <UserRoundSearch size={16} aria-hidden />
          <span>Find</span>
        </button>
      )}
      <FindDialog
        dialog={dialog}
        label={label}
        context={
          bothSteps ? (
            <div className="map-wire-steps">
              <div className="map-wire-context" role="status">
                <span>{from ? '2 of 2' : '1 of 2'}</span>
                {from ? (
                  <>
                    From <bdi>{from.name}</bdi>
                  </>
                ) : (
                  <strong>Choose sender</strong>
                )}
              </div>
              {from && changeSender && (
                <button
                  type="button"
                  className="link"
                  aria-label="Change sender"
                  onClick={() => {
                    nextStep()
                    changeSender()
                  }}
                >
                  Change
                </button>
              )}
            </div>
          ) : (
            from && (
              <div className="map-wire-context">
                <span>From</span>
                <bdi>{from.name}</bdi>
              </div>
            )
          )
        }
        reset={() => {
          setQuery('')
          setBothSteps(false)
          pick(undefined)
          browse(undefined)
          show(false)
        }}
        panel={
          groups &&
          apply &&
          !connecting && (
            <MapSavedGroups
              p={p}
              saved={saved}
              available={available}
              create={groups.create}
              back={() => browse(undefined)}
              close={() => dialog.current?.close()}
              show={(ids) => {
                dialog.current?.close()
                apply(ids)
              }}
            />
          )
        }
        query={query}
        setQuery={setQuery}
        searchLabel={lookup ? 'Search accounts and agents' : 'Search agents'}
        closeLabel={lookup ? 'Close account search' : 'Close agent search'}
        placeholder={
          connecting ? label : lookup ? 'Agent, account, label or task' : 'Name, role, label or task'
        }
        chooseOnly={
          matches.length === 1 && (!bothSteps || query.trim()) ? () => choose(matches[0].worker) : undefined
        }
        footer={
          apply &&
          !connecting &&
          (available.length > 1 || draft || group || hasGroups) && (
            <div className="map-agent-picks">
              <button
                type="button"
                aria-label={draft ? 'Find one' : undefined}
                onClick={() => {
                  pick(draft ? undefined : (group ?? new Set()))
                  dialog.current?.querySelector('input')?.focus()
                }}
              >
                {draft ? (
                  <>
                    <UserRoundSearch size={15} aria-hidden /> <span>Find one</span>
                  </>
                ) : (
                  <>
                    <ListChecks size={15} aria-hidden /> {group ? 'Edit selection' : 'Select agents'}
                  </>
                )}
              </button>
              {draft && picked.length > 0 && (
                <button
                  type="button"
                  key={'save:' + JSON.stringify(picked)}
                  onClick={() => browse({ create: picked })}
                >
                  <Bookmark size={15} aria-hidden /> Save group
                </button>
              )}
              {hasGroups && !draft && (
                <button
                  type="button"
                  aria-label="Saved groups"
                  title="Saved groups"
                  onClick={() => browse({})}
                >
                  <Bookmark size={15} aria-hidden /> {!quick && 'Saved groups'}
                </button>
              )}
              {(quick || draft) && (
                <button
                  type="button"
                  key={JSON.stringify(picked)}
                  disabled={!picked.length}
                  className="map-show-agents"
                  title="Show only these agents and the connections between them"
                  onClick={() => {
                    dialog.current?.close()
                    apply(picked)
                  }}
                >
                  {draft
                    ? picked.length
                      ? 'Show ' + picked.length + (picked.length === 1 ? ' agent' : ' agents')
                      : 'Show selected'
                    : 'Show ' + picked.length + ' matches'}
                </button>
              )}
            </div>
          )
        }
      >
        {matches.map(({ worker, account, detail }) => (
          <button
            type="button"
            key={worker.id}
            aria-pressed={draft?.has(worker.id)}
            disabled={!!draft && !identifier(worker.id)}
            title={[
              worker.name,
              account?.name,
              account?.problem,
              !account && detail,
              worker.provider === 'claude' && 'Text only',
            ]
              .filter(Boolean)
              .join(' · ')}
            onClick={() => choose(worker)}
            className={bothSteps && avatars ? 'map-pick-person' : undefined}
          >
            {bothSteps && avatars && <Avatar skin={worker.skin} size={26} />}
            {draft &&
              (draft.has(worker.id) ? (
                <CheckSquare size={16} aria-hidden />
              ) : (
                <Square size={16} aria-hidden />
              ))}
            <strong className="map-agent-name" dir="auto">
              {worker.name}
            </strong>
            <span data-warning={!!account?.problem}>
              {account ? account.name && <bdi>{account.name}</bdi> : <bdi>{detail}</bdi>}
              {account?.problem}
              {worker.provider === 'claude' && ' · Text only'}
              {account && detail && !account.problem && <bdi className="map-agent-detail">{detail}</bdi>}
            </span>
          </button>
        ))}
        {!matches.length && <p role="status">No matching agents on this map.</p>}
      </FindDialog>
    </>
  )
}

export function AgentGroupBar({
  total,
  count,
  missing,
  edit,
  clear,
}: {
  total: number
  count: number
  missing: number
  edit?: () => void
  clear: () => void
}) {
  return (
    <div className="map-agent-group">
      <UsersRound size={15} aria-hidden />
      <span role="status">
        {count ? (
          <>
            {count} of {total} agents
            {missing ? ' · ' + missing + ' unavailable' : <small> · Connections within this group</small>}
          </>
        ) : (
          'No selected agents available'
        )}
      </span>
      {edit && (
        <button type="button" aria-label="Edit agent selection" onClick={edit}>
          Edit
        </button>
      )}
      <button type="button" aria-label="Show all agents" title="Show all agents on this map" onClick={clear}>
        <X size={14} aria-hidden />
        Show all
      </button>
    </div>
  )
}
