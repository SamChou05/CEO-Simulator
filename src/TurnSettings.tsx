import type { TurnSettings as Settings, Worker } from './types'
import './turn-settings.css'

function Row({ label, settings }: { label: string; settings?: Settings }) {
  const model = settings?.model?.trim()
  const effort = settings?.effort?.trim()
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {model || effort ? (
          <>
            {model ? <strong>{model}</strong> : 'Model unknown'}
            {' · '}
            {effort ? effort + ' reasoning' : 'reasoning unknown'}
          </>
        ) : (
          'Settings unknown'
        )}
      </dd>
    </div>
  )
}

export function turnSettings(worker: Worker) {
  const { run, nextSettings: next } = worker
  const current = run?.settings
  const active = !run?.checking && !!(run?.turn || current)
  // Display only reported settings. Codex can resolve omitted fields independently.
  const same = active && current?.model === next?.model && current?.effort === next?.effort
  return { active, current, next, same }
}

export function TurnSettings({ worker }: { worker: Worker }) {
  const { active, current, next, same } = turnSettings(worker)
  return (
    <dl className="turn-settings" aria-label="Turn settings">
      {active && !same && <Row label="Current turn" settings={current} />}
      <Row label={same ? 'Current & next' : worker.archived ? 'If restored' : 'Next turn'} settings={next} />
    </dl>
  )
}
