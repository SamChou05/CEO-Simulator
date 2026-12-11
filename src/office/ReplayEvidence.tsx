import { useContext, useMemo } from 'react'
import { ChevronLeft, ChevronRight, FileCode2, FileCheck2, ScrollText } from 'lucide-react'
import { receiptPaths } from '../files/receiptPath'
import type { Panel } from '../types'
import { MapAccounts } from './MapCard'
import type { ReplaySteps } from './mapReplayHistory'
import './replay-evidence.css'

type Props = {
  steps: number[]
  frame: ReplaySteps[number]
  index: number
  seek: (step: number) => void
  freeze: () => void
  open: (panel: Panel) => void
  receipt: () => void
}

function References({ frame, open, receipt }: Pick<Props, 'frame' | 'open' | 'receipt'>) {
  // TeamMap qualifies duplicate names for display. Checkout identity must
  // use the original worker record, just as the Files reader does.
  const { project } = useContext(MapAccounts)
  const found = useMemo(() => project && receiptPaths(project, frame.message.id), [project, frame.message])
  if (!found)
    return (
      <button type="button" onClick={receipt} title="View file references in the receipt">
        <ScrollText size={14} aria-hidden />
        <bdi dir="auto">{frame.files}</bdi>
      </button>
    )
  const { checkout, name, sender, parts } = found
  const paths = parts.flatMap(({ ref }) => (ref ? [ref] : []))
  function more(visible: number) {
    const count = paths.length - visible
    if (count <= 0) return null
    return (
      <button
        type="button"
        className="replay-more"
        data-visible={visible}
        aria-label={`View ${count} more ${count === 1 ? 'file' : 'files'} in receipt`}
        title="View all files in the receipt"
        onClick={receipt}
      >
        +{count}
      </button>
    )
  }
  return (
    <div className="replay-paths" key={JSON.stringify([found.receipt, checkout.target])}>
      <span>Current files</span>
      {paths.slice(0, 2).map(({ address, path }, i) => {
        const folder = address.lastIndexOf('/') + 1
        const label = 'Open current file · ' + name + ' · ' + address
        return (
          <button
            type="button"
            key={i}
            className={i === 1 ? 'replay-second-path' : undefined}
            title={label + ' · ' + checkout.branch}
            aria-label={label}
            aria-description={
              'Opens the current checkout on ' + checkout.branch + '. Files may have changed.'
            }
            onClick={() =>
              open({
                kind: 'files',
                worker: sender,
                file: path,
                replyPath: { target: checkout.target, address, receipt: found.receipt },
              })
            }
          >
            <FileCode2 size={14} aria-hidden />
            <bdi dir="ltr">
              <span>{address.slice(0, folder)}</span>
              {address.slice(folder)}
            </bdi>
          </button>
        )
      })}
      {more(1)}
      {more(2)}
    </div>
  )
}

export function ReplayEvidence({ steps, frame, index, seek, freeze, open, receipt }: Props) {
  if (!steps.length) return null
  let at = 0
  while (at < steps.length && steps[at] < index) at++
  const prev = steps[at - 1]
  const next = steps[steps[at] === index ? at + 1 : at]
  const { check, files } = frame
  const result = check && check.name + ' · ' + check.status
  const label = check && 'Open task check · ' + result + ' · ' + new Date(check.at).toLocaleString()
  return (
    <div
      className="replay-evidence"
      role="group"
      aria-label="Files and checks"
      onFocus={freeze}
      onPointerDown={freeze}
    >
      <div className="replay-evidence-jumps">
        <button
          type="button"
          aria-disabled={prev === undefined}
          aria-label="Previous message with files or a check"
          title="Previous message with files or a check"
          onClick={() => prev !== undefined && seek(prev)}
        >
          <ChevronLeft size={15} aria-hidden />
        </button>
        <strong>Files &amp; checks</strong>
        <button
          type="button"
          aria-disabled={next === undefined}
          aria-label="Next message with files or a check"
          title="Next message with files or a check"
          onClick={() => next !== undefined && seek(next)}
        >
          <ChevronRight size={15} aria-hidden />
        </button>
      </div>
      {files && <References frame={frame} open={open} receipt={receipt} />}
      {check && (
        <button
          key={JSON.stringify([frame.token, check])}
          type="button"
          className="replay-check"
          data-status={check.status}
          aria-label={label}
          title={label}
          onClick={() => open({ kind: 'task', id: check.task, tab: 'checks', source: check.id })}
        >
          <FileCheck2 size={14} aria-hidden />
          <bdi>{check.name}</bdi>
          <span>{check.status}</span>
        </button>
      )}
      {!files && !check && <span>No files or checks shown</span>}
    </div>
  )
}
