import { resolveTurnPlan } from '../server/turn-settings.mjs'
import { turnAccount } from './work/threadAccount'
import { unique } from './records'
import type { Account, Project, Snapshot, TurnSettings as Settings, Worker } from './types'
import './turn-settings.css'

export const speedLabel = (speed: NonNullable<Settings['speed']>) =>
  ({ fast: 'Fast', ultrafast: 'Ultrafast', standard: 'Standard', flex: 'Flex' })[speed]

function Row({ label, settings }: { label: string; settings?: Settings }) {
  const model = settings?.model?.trim()
  const effort = settings?.effort?.trim()
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {model || effort || settings?.speed ? (
          <>
            {model ? <strong>{model}</strong> : 'Model unknown'}
            {' · '}
            {effort ? effort + ' reasoning' : 'reasoning unknown'}
            {settings?.speed && ' · ' + speedLabel(settings.speed)}
          </>
        ) : (
          'Settings unknown'
        )}
      </dd>
    </div>
  )
}

// Older single-account hosts report the default connection at the top level.
// Never use that connection or catalog for a missing pool entry.
export function turnAccounts(
  snapshot?: Pick<Snapshot, 'accounts' | 'online' | 'signedIn' | 'models' | 'accountChanged'>,
): Account[] {
  if (!snapshot) return []
  if (snapshot.accounts) return snapshot.accounts
  return [
    {
      id: 'default',
      name: 'Default',
      provider: 'codex',
      online: snapshot.online,
      ...(snapshot.accountChanged === true && { accountChanged: true }),
      signedIn: snapshot.signedIn === true,
      models: snapshot.models,
    },
  ]
}

// The projection can preserve an explicit preference while its account is
// unavailable. Never substitute another profile, or predict a fallback here.
export function confirmedNext(p: Project, worker: Worker, accounts: Account[] = []) {
  const next = worker.nextSettings
  if (p.demo || p.activityStale || p.storageHold || worker.effortHold || !next?.model) return
  const { profile, provider } = turnAccount(worker, accounts)
  if (
    profile?.provider !== provider ||
    profile.accountChanged === true ||
    profile.online !== true ||
    profile.signedIn !== true
  )
    return
  if (provider === 'claude') {
    if (worker.textAssignmentHold) return
    // The host offers one fixed request. A broader or changed catalog
    // cannot confirm it, even if it still lists the old model.
    const { settings, hold } = resolveTurnPlan(p, worker, { accounts: [profile] })
    if (!hold && settings.model === next.model && settings.effort === next.effort) return next
    return
  }
  const model = unique(profile.models ?? [], next.model)
  if (!model) return
  if (next.effort && !model.efforts?.includes(next.effort)) return { model: next.model }
  return next
}

export function turnSettings(worker: Worker, next: Settings | undefined) {
  const { run } = worker
  const current = run?.settings
  const active = !run?.checking && !!(run?.turn || current)
  // Display only reported settings. Codex can resolve omitted fields independently.
  const same =
    active &&
    !!current &&
    !!next &&
    current.model === next.model &&
    current.effort === next.effort &&
    current.speed === next.speed
  return { active, current, next, same }
}

export function TurnSettings({ worker, next }: { worker: Worker; next: Settings | undefined }) {
  const { active, current, same } = turnSettings(worker, next)
  return (
    <dl className="turn-settings" aria-label="Turn settings">
      {active && !same && <Row label="Current turn" settings={current} />}
      <Row label={same ? 'Current & next' : worker.archived ? 'If restored' : 'Next turn'} settings={next} />
    </dl>
  )
}
