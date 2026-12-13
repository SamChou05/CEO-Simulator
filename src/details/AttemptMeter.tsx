import { measured } from '../usage/TokenMix'
import type { Attempt, Worker } from '../types'

const count = (n?: number): n is number => n != null && Number.isSafeInteger(n) && n >= 0

function duration(ms: number) {
  if (ms < 1000) return ms + 'ms'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + 's'
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's'
    : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm'
}

type Props = { attempt: Attempt; run?: Worker['run'] }

export function AttemptMeter({ attempt, run }: Props) {
  const confirmed = typeof attempt.turn === 'string' && !!attempt.turn.trim()
  const meter = confirmed ? attempt.meter : undefined
  const detail = meter && measured(meter)
  const open = confirmed && attempt.status === 'working' && !attempt.endedAt && !count(meter?.elapsedMs)
  const running = open && run && run.key === attempt.id && run.turn === attempt.turn
  const tokens = count(meter?.tokens)
    ? meter.tokens.toLocaleString() +
      (meter.tokens === 1 ? ' token' : ' tokens') +
      (meter.partial || (open && !running) ? ' (partial)' : running ? ' so far' : '')
    : 'Tokens unknown'
  const time = count(meter?.elapsedMs)
    ? duration(meter.elapsedMs) + ' turn time' + (meter.timePartial ? ' (partial)' : '')
    : running
      ? 'Turn in progress'
      : 'Turn time unknown'
  return (
    <span
      className="rd-muted rd-attempt-meter"
      title="Reported tokens for this run. Turn time spans dispatch to the observed end. If the end is missing, time stops at the last token report."
    >
      {tokens} · {time}
      {detail && (
        <>
          <br />
          {detail.inputTokens + detail.outputTokens !== meter?.tokens && 'Partial breakdown · '}
          {detail.inputTokens.toLocaleString()} input ({detail.cachedInputTokens.toLocaleString()} cached)
          {' · '}
          {detail.outputTokens.toLocaleString()} output ({detail.reasoningTokens.toLocaleString()} reasoning)
        </>
      )}
    </span>
  )
}
