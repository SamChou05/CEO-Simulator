import { agentLabel } from '../agentLabel'
import { questionAccount } from '../messageWait'
import type { Worker } from '../types'
import { usePanel } from './context'

export function QuestionAccount({ worker }: { worker: Worker }) {
  const { p, snapshot, open, busy } = usePanel()
  const wait = questionAccount(p, worker, snapshot)
  if (!wait) return null
  const {
    id,
    link: { panel, label },
  } = wait
  const recipient = agentLabel(
    p.workers.filter((w) => !w.archived),
    worker,
  )
  return (
    <div role="status" aria-label="Recipient account" className="rd-box rd-callout rd-tight">
      <strong>
        {wait.label} · <bdi>{recipient}</bdi> · <bdi>{wait.name}</bdi>
      </strong>
      <span>If sent now, this question will wait for delivery.</span>
      <button
        key={JSON.stringify([p.id, worker.id, id, wait.label, panel])}
        type="button"
        className="rd-link"
        disabled={busy}
        onClick={() => open(panel)}
      >
        {label}
      </button>
    </div>
  )
}
