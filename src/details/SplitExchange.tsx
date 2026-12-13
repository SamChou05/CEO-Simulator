import { useMemo } from 'react'
import { ArrowRight, Workflow } from 'lucide-react'
import { agentLabel } from '../agentLabel'
import { messageConnections, missionLabels, type Pair } from '../office/connections'
import { receiptContext } from '../office/mapReceiptContext'
import { mapRules, ruleHold, ruleStatus } from '../office/mapRules'
import { conversation, ConversationHistory } from '../office/PairConversation'
import type { DetailProps, Worker, Project } from '../types'
import '../office/map-inspector.css'
import './split-exchange.css'

type Props = Pick<DetailProps, 'p' | 'open' | 'snapshot'> & {
  id: string
  exchange: NonNullable<ReturnType<typeof useExchange>>
  repeat?: boolean
  setRepeat: (value: boolean) => void
  dismiss: () => void
}

export function useExchange(p: Project, workers?: readonly [Worker, Worker]) {
  const first = workers?.[0]
  const second = workers?.[1]
  return useMemo(() => {
    if (!first || !second) return
    const peers = [first, second].map((w) => ({ ...w, name: agentLabel(p.workers, w) ?? w.name }))
    const pair: Pair = { key: JSON.stringify([first.id, second.id].sort()), links: [] }
    messageConnections(p, new Map(peers.map((w) => [w.id, w.name])), missionLabels(p), (link) =>
      pair.links.push(link),
    )
    const rows = conversation(p.messages, pair)
    return { peers, rows, receipts: new Set(rows.map((row) => row.m)) }
  }, [first, second, p])
}

export function SplitExchange({ id, p, open, snapshot, exchange, dismiss, repeat, setRepeat }: Props) {
  const { peers, rows } = exchange
  const context = useMemo(() => receiptContext(p, snapshot?.accounts), [p, snapshot?.accounts])
  const rules = useMemo(() => mapRules(p), [p])
  const hold = ruleHold(p)
  return (
    <aside
      id={id}
      className="split-exchange map-inspector"
      aria-label="Agent exchange"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault()
          dismiss()
        }
      }}
    >
      <ConversationHistory
        p={p}
        rows={rows}
        peers={peers}
        open={open}
        reviews={[]}
        clear={dismiss}
        context={context}
      />
      {repeat !== undefined && (
        <label className="split-repeat">
          <input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} />
          Also show these messages in chats
        </label>
      )}
      <div className="split-exchange-rules" role="group" aria-label="Automatic updates">
        {hold ? (
          <span>{hold}</span>
        ) : (
          peers.map((from, i) => {
            const to = peers[1 - i]
            const row = rules.find((item) => item.from?.id === from.id && item.to?.id === to.id)
            const action = row?.link
              ? ruleStatus(row.link.rule, row.rule.defer)
              : row
                ? 'Unavailable'
                : 'Add rule'
            const title =
              row?.unavailable ?? (row ? 'Edit rule' : 'Add rule') + ' from ' + from.name + ' to ' + to.name
            return (
              <button
                key={from.id}
                type="button"
                title={title}
                aria-label={title}
                disabled={!!row && !row.link}
                onClick={() => open({ kind: 'message', worker: from.id, source: to.id, tab: 'rule' })}
              >
                <Workflow size={14} aria-hidden />
                <bdi>{from.name}</bdi>
                <ArrowRight size={13} aria-hidden />
                <bdi>{to.name}</bdi>
                <span>{action}</span>
              </button>
            )
          })
        )}
      </div>
    </aside>
  )
}
