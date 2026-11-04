import type { TokenBreakdown } from '../types'
import './TokenMix.css'

type Reading = { tokens?: number; breakdown?: TokenBreakdown }

const count = (n: number) => Number.isSafeInteger(n) && n >= 0

// A project can include older runs with totals only. Never present an
// incomplete breakdown as covering every token or infer cache misses.
export function measured({ tokens, breakdown }: Reading) {
  if (!breakdown || tokens == null || !count(tokens)) return
  const { inputTokens, cachedInputTokens, outputTokens, reasoningTokens } = breakdown
  if (
    [inputTokens, cachedInputTokens, outputTokens, reasoningTokens].every(count) &&
    cachedInputTokens <= inputTokens &&
    reasoningTokens <= outputTokens &&
    inputTokens + outputTokens <= tokens
  )
    return breakdown
}

export function tokenMix(workers: Reading[], total?: number) {
  if (total == null || !count(total)) return
  let reported = false
  let input = 0,
    output = 0,
    cached = 0,
    reasoning = 0
  for (const worker of workers) {
    const row = measured(worker)
    if (!row) continue
    reported = true
    input += row.inputTokens
    output += row.outputTokens
    cached += row.cachedInputTokens
    reasoning += row.reasoningTokens
  }
  const covered = input + output
  if (!reported || covered > total || (!covered && total)) return
  return { input, cached, output, reasoning, covered, total }
}

export function TokenMix({ workers, total, label }: { workers: Reading[]; total: number; label?: string }) {
  return <TokenCategories mix={tokenMix(workers, total)} label={label} />
}

export function TokenCategories({
  mix,
  label = 'Token breakdown',
}: {
  mix: ReturnType<typeof tokenMix>
  label?: string
}) {
  if (!mix?.covered) return null
  const { input, cached, output, reasoning, covered, total } = mix
  return (
    <section className="usage-mix" aria-label={label}>
      <div aria-hidden="true">
        <span style={{ flex: input }} />
        <span style={{ flex: output }} />
      </div>
      <dl>
        <div>
          <dt>Input</dt>
          <dd>
            {input.toLocaleString()} <small>incl. {cached.toLocaleString()} cached</small>
          </dd>
        </div>
        <div>
          <dt>Output</dt>
          <dd>
            {output.toLocaleString()} <small>incl. {reasoning.toLocaleString()} reasoning</small>
          </dd>
        </div>
      </dl>
      {covered < total && (
        <p>
          Breakdown available for {covered.toLocaleString()} of {total.toLocaleString()} reported tokens.
        </p>
      )}
    </section>
  )
}
