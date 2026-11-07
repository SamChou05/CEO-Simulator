import { useRef, useState } from 'react'
import { Calculator, ChevronUp, Pencil } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import type { tokenMix } from './TokenMix'
import './TokenPrices.css'

const fields = [
  ['input', 'Uncached input'],
  ['cached', 'Cached input'],
  ['output', 'Output'],
] as const
type Prices = Record<(typeof fields)[number][0], number>
type Coverage = { mix: ReturnType<typeof tokenMix>; partial: boolean }

function readPrices(text: string): Prices | undefined {
  if (!text) return
  try {
    const prices = JSON.parse(text)
    if (
      fields.every(
        ([key]) =>
          Number.isFinite(prices?.[key]) && prices[key] >= 0 && prices[key] <= Number.MAX_SAFE_INTEGER,
      )
    )
      return prices
  } catch {
    // An unreadable or incomplete price list leaves estimates off.
  }
}

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
})
function amount(value: number) {
  return value > 0 && value < 0.0001 ? '< $0.0001' : dollars.format(value)
}

function Estimate({ mix, partial, prices }: Coverage & { prices: Prices }) {
  if (!mix) return <p>Cost and cache savings unknown. No reliable token breakdown yet.</p>
  const { input, output, cached, covered, total } = mix
  const cost = ((input - cached) * prices.input + cached * prices.cached + output * prices.output) / 1_000_000
  const savings = (cached * (prices.input - prices.cached)) / 1_000_000
  return (
    <>
      <dl>
        <div>
          <dt>Estimated cost</dt>
          <dd>{amount(cost)}</dd>
        </div>
        <div>
          <dt>{savings < 0 ? 'Estimated extra cache cost' : 'Estimated cache savings'}</dt>
          <dd>{amount(Math.abs(savings))}</dd>
        </div>
      </dl>
      <p>
        {(partial || covered < total) && <strong>Partial estimate · </strong>}
        {covered < total
          ? `${covered.toLocaleString()} of ${total.toLocaleString()} reported tokens priced.`
          : 'Based on reported tokens.'}{' '}
        Your prices apply to all models. Actual charges may differ.
      </p>
    </>
  )
}

export function TokenPrices({ project, mix, partial }: Coverage & { project: string }) {
  const { text, setText, temporary } = useLocalText('relay:tokenPrices:' + project)
  const prices = readPrices(text)
  const [editing, setEditing] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  function close() {
    setEditing(false)
    toggle.current?.focus()
  }
  const Icon = editing ? ChevronUp : prices ? Pencil : Calculator
  return (
    <section className="token-prices" aria-label="Token pricing">
      <button
        type="button"
        ref={toggle}
        className="inline"
        aria-expanded={editing}
        onClick={() => setEditing(!editing)}
      >
        <Icon size={14} aria-hidden />
        {editing ? 'USD per million tokens' : prices ? 'Edit prices' : 'Set token prices'}
      </button>
      {editing ? (
        <form
          aria-label="Token prices in USD per million tokens"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const values = Object.fromEntries(fields.map(([key]) => [key, Number(data.get(key))]))
            setText(JSON.stringify(values))
            close()
          }}
        >
          <p>Prices apply to all models in this project and stay in this browser.</p>
          <div className="token-price-fields">
            {fields.map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  name={key}
                  type="number"
                  min="0"
                  max={Number.MAX_SAFE_INTEGER}
                  step="any"
                  inputMode="decimal"
                  required
                  autoFocus={key === 'input'}
                  defaultValue={prices?.[key]}
                />
              </label>
            ))}
          </div>
          <p>Savings compare the two input rates for reported cached tokens.</p>
          <div className="inline">
            <button className="btn primary">Save prices</button>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            {prices && (
              <button
                type="button"
                className="token-price-clear"
                onClick={() => {
                  setText('')
                  close()
                }}
              >
                Clear prices
              </button>
            )}
          </div>
        </form>
      ) : (
        prices && <Estimate mix={mix} partial={partial} prices={prices} />
      )}
      {temporary && <p role="status">Price changes apply only in this tab until reload.</p>}
    </section>
  )
}
