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

export function TokenMix({ workers, total }: { workers: Reading[]; total: number }) {
  let input = 0,
    output = 0,
    cached = 0,
    reasoning = 0
  for (const worker of workers) {
    const row = measured(worker)
    if (!row) continue
    input += row.inputTokens
    output += row.outputTokens
    cached += row.cachedInputTokens
    reasoning += row.reasoningTokens
  }
  const covered = input + output
  if (!covered || !count(total) || covered > total) return null
  return (
    <section className="usage-mix" aria-label="Token breakdown">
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
