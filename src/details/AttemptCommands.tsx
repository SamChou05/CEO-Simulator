import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, SquareTerminal } from 'lucide-react'
import type { Attempt, Log } from '../types'
import { commandPreview } from '../work/sidebarEvents'
import { usePanel } from './context'

type Scope = { task: string; worker: string; attempt: string; turn: string }
type Row = Log & {
  detail: string
  commandReceipt: Omit<Scope, 'worker'> & {
    exitCode: number | null
    commandLength: number
    truncated: boolean
  }
}
type Response = Scope & { commands: Row[]; more: boolean }

function matches(data: Response, scope: Scope) {
  const sameTurn = (value: Omit<Scope, 'worker'>) =>
    value?.task === scope.task && value.attempt === scope.attempt && value.turn === scope.turn
  return (
    sameTurn(data) &&
    data.worker === scope.worker &&
    typeof data.more === 'boolean' &&
    Array.isArray(data.commands) &&
    data.commands.every((row) => {
      const receipt = row?.commandReceipt
      return (
        row?.kind === 'command' &&
        row.worker === scope.worker &&
        sameTurn(receipt) &&
        typeof receipt.truncated === 'boolean' &&
        (receipt.exitCode === null || Number.isSafeInteger(receipt.exitCode)) &&
        Number.isSafeInteger(receipt.commandLength) &&
        receipt.commandLength > 0 &&
        typeof row.detail === 'string' &&
        row.detail[receipt.commandLength] === '\n'
      )
    })
  )
}

function Command({ row }: { row: Row }) {
  const [expanded, expand] = useState(false)
  const log = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    // Test runners typically put the summary at the end. Start there once
    // when opened, then leave the scroll position alone during live updates.
    if (expanded && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [expanded])
  const { exitCode, commandLength, truncated } = row.commandReceipt
  const command = row.detail.slice(0, commandLength)
  const output = row.detail.slice(commandLength + 1)
  return (
    <details className="rd-output" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={13} aria-hidden />
        <span className={exitCode !== 0 ? 'rd-warn' : 'rd-name'}>Exit {exitCode ?? 'unknown'}</span>
        <span className="rd-ellipsis" dir="ltr">
          {commandPreview(command)}
        </span>
      </summary>
      {expanded && (
        <>
          <code>{command}</code>
          <div className="rd-muted">{truncated ? 'Partial output' : 'Output'}</div>
          <code ref={log}>{output || (truncated ? 'Unavailable' : 'No output')}</code>
        </>
      )}
    </details>
  )
}

function CommandList({ result }: { result: Response }) {
  const [filter, setFilter] = useState(false)
  const { commands, more } = result
  if (!commands.length)
    return (
      <p role="status" className="rd-muted">
        No commands recorded for this attempt. Older runs may lack this information.
      </p>
    )
  const flagged = commands.filter((row) => row.commandReceipt.exitCode !== 0)
  return (
    <>
      <p className="rd-muted">
        {more ? 'Latest ' : ''}
        {commands.length} {commands.length === 1 ? 'command' : 'commands'} from this turn. Files may have
        changed since execution.
      </p>
      {flagged.length > 0 && flagged.length < commands.length && (
        <label className="rd-inline rd-muted">
          <input type="checkbox" checked={filter} onChange={(e) => setFilter(e.target.checked)} />
          Only nonzero or unknown exits ({flagged.length})
        </label>
      )}
      {(filter ? flagged : commands).map((row) => (
        <Command key={row.id} row={row} />
      ))}
    </>
  )
}

// The key on this component keeps a late history read with its original turn.
function Commands({ scope }: { scope: Scope }) {
  const { act } = usePanel()
  const [result, setResult] = useState<'loading' | 'failed' | Response>()
  const id = useId()
  const loading = result === 'loading'
  const expanded = !!result && typeof result === 'object'
  async function toggle() {
    if (expanded) return setResult(undefined)
    setResult('loading')
    try {
      const data = await act('attemptCommands', scope)
      setResult(matches(data, scope) ? data : 'failed')
    } catch {
      setResult('failed')
    }
  }
  return (
    <div className="rd-stack rd-tight rd-attempt-commands">
      <button
        type="button"
        className="rd-link"
        disabled={loading}
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        onClick={toggle}
      >
        <SquareTerminal size={14} aria-hidden />
        {loading
          ? 'Loading commands…'
          : result === 'failed'
            ? 'Retry'
            : expanded
              ? 'Hide commands'
              : 'View commands'}
      </button>
      {result === 'failed' && (
        <p role="alert" className="rd-warn">
          Couldn’t load commands for this attempt.
        </p>
      )}
      {expanded && (
        <div id={id} className="rd-stack rd-tight">
          <CommandList result={result} />
        </div>
      )}
    </div>
  )
}

export function AttemptCommands({ task, attempt }: { task: string; attempt: Attempt }) {
  const { p } = usePanel()
  if (
    p.demo ||
    attempt.status !== 'completed' ||
    attempt.recoveredAt != null ||
    attempt.recoveredItem != null ||
    !attempt.turn ||
    !attempt.endedAt
  )
    return null
  const scope = { task, worker: attempt.worker, attempt: attempt.id, turn: attempt.turn }
  return <Commands key={JSON.stringify([p.id, scope])} scope={scope} />
}
