import { useState } from 'react'
import { useIntentKey } from '../useIntentKey'
import { DelegationNotice } from './AgentRows'
import {
  Archive,
  Check,
  ChevronRight,
  Crown,
  GitBranch,
  GitFork,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  UserRoundPlus,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { by as byId } from '../model'
import type { Worker } from '../types'
import { usePanel } from './context'
import { submit, value, Head, Footer } from './Panel'

function AgentSettings({ source, allowCheckout }: { source?: Worker; allowCheckout: boolean }) {
  const { p, snapshot } = usePanel()
  const [model, setModel] = useState(source?.model || '')
  const [effort, setEffort] = useState(source?.effort || '')
  const [isolated, setIsolated] = useState(!!p.isolated)
  const models = snapshot?.models || []
  const defaultId = p.model || snapshot?.defaultModel
  const selected = models.find((m) => m.id === (model || defaultId))
  const choices = selected?.efforts || []
  const defaultEffort = choices.includes(p.effort || '') ? p.effort : selected?.defaultEffort
  return (
    <>
      {!p.demo && allowCheckout && (
        <div className="rd-stack rd-tight">
          <label className="rd-field">
            Checkout
            <select
              aria-label="Checkout"
              name="checkout"
              value={isolated ? 'isolated' : 'shared'}
              onChange={(e) => setIsolated(e.target.value === 'isolated')}
            >
              <option value="shared">Shared checkout{p.branch ? ' · ' + p.branch : ''}</option>
              <option value="isolated">New isolated Git worktree</option>
            </select>
          </label>
          {isolated && (
            <span className="rd-muted">
              Starts from the latest commit on a new branch. Uncommitted changes stay in the shared checkout.
            </span>
          )}
        </div>
      )}
      {!p.demo && !allowCheckout && (
        <div className="rd-stack rd-tight">
          <span className="rd-name rd-inline">
            <GitBranch size={14} />
            {source?.cwd ? 'Isolated worktree' : 'Shared checkout'} · {source?.branch || p.branch}
          </span>
          <span className="rd-muted">{source?.cwd || p.cwd}</span>
        </div>
      )}
      <details
        className="rd-deps rd-agent-options"
        onToggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' })
        }}
      >
        <summary>
          <SlidersHorizontal size={15} />
          {p.demo ? 'Custom instructions' : 'Model, reasoning & instructions'}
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
                  onChange={(e) => {
                    setModel(e.target.value)
                    setEffort('')
                  }}
                >
                  <option value="">Project default{defaultId ? ' · ' + defaultId : ''}</option>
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
                  onChange={(e) => setEffort(e.target.value)}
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
          <label className="rd-field">
            Custom instructions
            <textarea
              rows={3}
              aria-label="Custom instructions"
              name="instructions"
              defaultValue={source?.instructions}
              placeholder="e.g. Keep API changes backward compatible and test error cases."
            />
            <span className="rd-muted">
              {p.demo ? 'Saved in this demo only.' : 'Applies to new assignments for this agent.'}
            </span>
          </label>
        </div>
      </details>
    </>
  )
}

export function WorkerForm() {
  const { p, panel, run, open, close, busy } = usePanel()
  const w = byId(p, panel.id),
    fork = byId(p, panel.worker)
  const intent = useIntentKey()
  const [importing, setImporting] = useState(false)
  const [items, setItems] = useState<{ id: string; name: string; preview: string }[]>()
  const [importId, setImportId] = useState('')
  const [skin, setSkin] = useState(w?.skin ?? p.workers.length % 6)
  const [workerName, setName] = useState(w?.name || (fork ? fork.name + ' fork' : ''))
  const [lead, setLead] = useState(w?.lead || false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const currentLead = p.workers.find((x) => x.lead && !x.archived)
  const otherLead = currentLead !== w ? currentLead : undefined
  const [expectedLeadId, expectLead] = useState(currentLead?.id ?? null)
  const changingLead = lead || !!w?.lead
  const leadChanged = changingLead && (currentLead?.id ?? null) !== expectedLeadId
  const currentCount = p.workers.filter((x) => !x.archived).length + (w ? 0 : 1)
  const extra = Math.max((p.workerLimit || 0) - currentCount, 0)
  function getItems() {
    setImporting(true)
    setItems(undefined)
    run('listThreads', {}, (list) =>
      setItems(list.filter((i: { id: string }) => !p.workers.some((x) => x.codex === i.id))),
    )
  }
  function save(fields: FormData) {
    if (leadChanged) return
    const data = {
      name: workerName.trim(),
      role: value(fields, 'role'),
      skin,
      lead,
      expectedLeadId: changingLead ? expectedLeadId : w ? (currentLead?.id ?? null) : undefined,
      model: value(fields, 'model'),
      effort: value(fields, 'effort'),
      instructions: value(fields, 'instructions'),
      isolated: fields.get('checkout') === 'isolated',
    }
    if (w) run('editWorker', { ...data, id: w.id }, () => open({ kind: 'thread', id: w.id }))
    else {
      const payload = { ...data, fork: fork?.id, importId: importing ? importId : undefined }
      run('worker', { ...payload, key: intent.keyFor(payload) }, (id) => {
        intent.clear()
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
            : { kind: 'thread', id },
        )
      })
    }
  }
  return (
    <>
      <Head
        icon={fork ? <GitFork size={19} /> : w ? <Pencil size={18} /> : <UserRoundPlus size={18} />}
        title={w ? 'Edit agent' : fork ? 'Fork ' + fork.name : importing ? 'Import a thread' : 'Add agent'}
        detail={p.demo ? p.name + ' · Demo' : p.name}
      />
      <form onSubmit={submit(save)} className="rd-form">
        <div className="rd-body">
          {!p.demo && !w && !fork && (
            <div className="rd-tabs">
              <button
                type="button"
                aria-pressed={!importing}
                onClick={() => {
                  setImporting(false)
                  setName('')
                }}
              >
                Create
              </button>
              <button type="button" aria-pressed={importing} onClick={getItems}>
                Import from Codex
              </button>
            </div>
          )}
          {importing && (
            <div className="rd-stack rd-tight">
              <div className="rd-inline rd-space">
                <span className="rd-name">Threads in this repository</span>
                <button
                  type="button"
                  className="rd-icon"
                  disabled={busy}
                  onClick={getItems}
                  title="Refresh threads"
                >
                  <RefreshCw size={14} />
                </button>
              </div>
              <DelegationNotice />
              {busy && !items ? (
                <div className="rd-muted">Reading Codex threads…</div>
              ) : items?.length ? (
                <select
                  required
                  aria-label="Codex thread"
                  value={importId}
                  onChange={(e) => {
                    const selected = items.find((it) => it.id === e.target.value)
                    setImportId(e.target.value)
                    setName((selected?.name || selected?.preview || '').slice(0, 28))
                  }}
                >
                  <option value="">Select a thread</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name || it.preview || it.id}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="rd-muted">
                  {items
                    ? 'No other Codex threads found here.'
                    : 'Could not load threads. Refresh to try again.'}
                </div>
              )}
            </div>
          )}
          {fork && (
            <div className="rd-box">
              The new thread inherits {fork.name}’s conversation. Its assignments stay separate.
            </div>
          )}
          <div className="rd-stack rd-tight">
            <span className="rd-name">Appearance</span>
            <div className="rd-avatars">
              {Array.from({ length: 6 }, (_, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={skin === i}
                  aria-label={'Appearance ' + (i + 1)}
                  onClick={() => setSkin(i)}
                >
                  <Avatar skin={i} size={34} />
                </button>
              ))}
            </div>
          </div>
          <label className="rd-field">
            Agent name
            <input
              required
              autoFocus={!importing}
              value={workerName}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Nova"
              autoComplete="off"
            />
          </label>
          <label className="rd-field">
            Role or purpose
            <input
              name="role"
              required
              defaultValue={w?.role || fork?.role}
              placeholder="e.g. Frontend development"
            />
          </label>
          <div className="rd-box">
            <label className="rd-check">
              <input
                type="checkbox"
                checked={lead}
                onChange={(e) => {
                  setLead(e.target.checked)
                  expectLead(currentLead?.id ?? null)
                }}
              />
              <Crown size={15} />
              <span className="rd-name">Team lead</span>
            </label>
            <p className="rd-muted">
              {lead && otherLead ? 'Replaces ' + otherLead.name + ' as lead. ' : ''}Leads can delegate tasks
              to teammates.
              {lead &&
                (extra
                  ? ' This project has room for ' + extra + ' more agents.'
                  : ' The lead can only use existing agents.')}
            </p>
            {leadChanged && (
              <div className="rd-warn" role="alert">
                {currentLead
                  ? currentLead.name + ' is now the team lead.'
                  : 'The project no longer has a lead.'}{' '}
                <button type="button" className="rd-link" onClick={() => expectLead(currentLead?.id ?? null)}>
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
          </div>
          <AgentSettings
            source={w || fork}
            allowCheckout={!w && !fork && !importing && !panel.file && panel.evidenceKind !== 'review'}
          />
          {w && !w.archived && (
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
          disabled={leadChanged || !workerName.trim() || (importing && !importId)}
          label={w ? 'Save changes' : fork ? 'Fork thread' : importing ? 'Import thread' : 'Create agent'}
          icon={w ? <Check size={15} /> : fork ? <GitFork size={15} /> : <Plus size={16} />}
        />
      </form>
    </>
  )
}
