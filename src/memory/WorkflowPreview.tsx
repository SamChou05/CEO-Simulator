import { useEffect, useState } from 'react'
import { ExampleDetails } from './WorkflowExamples'
import type { Payload } from './WorkflowModel'
import { uniqueById } from '../records'
import type { Account, Snapshot } from '../types'
import { accountProblem } from '../work/loginChange.mjs'

function codexAccounts(snapshot: Snapshot) {
  if (snapshot.accounts?.length) {
    return uniqueById(snapshot.accounts).filter((account) => account.provider === 'codex')
  }
  const { online, signedIn, accountChanged } = snapshot
  return [
    {
      id: 'default',
      name: 'Default',
      provider: 'codex',
      online,
      signedIn: !!signedIn,
      accountChanged,
    } satisfies Account,
  ]
}

type Props = {
  payload: Payload
  busy: boolean
  account: string
  choose: (id: string) => void
  back: () => void
  stop: () => void
  send: () => void
}

export function WorkflowPreview({ payload, busy, account, choose, back, send, stop }: Props) {
  const [accounts, setAccounts] = useState<Account[]>()
  const [attempt, retry] = useState(0)
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timer = window.setTimeout(() => controller.abort(), 15000)
    async function load() {
      try {
        const response = await fetch('/api/state', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw Error()
        const snapshot = await response.json()
        if (active) setAccounts(codexAccounts(snapshot))
      } catch {
        if (active) fail(true)
      } finally {
        clearTimeout(timer)
      }
    }
    void load()
    return () => {
      active = false
      controller.abort()
    }
  }, [attempt])
  const selected = accounts?.find((item) => item.id === account)
  return (
    <>
      <h2 tabIndex={-1}>Review what goes to Codex</h2>
      <p>
        Check for private details. Codex will compare these examples once and suggest a workflow if it finds a
        pattern. This preview expires in 5 minutes.
      </p>
      <div role="region" aria-label="Selected examples" tabIndex={0} className="workflow-preview">
        {payload.examples.map((example) => (
          <div key={example.number}>
            <strong>Example {example.number}</strong>
            <ExampleDetails example={example} />
          </div>
        ))}
      </div>
      <details>
        <summary>Exact data</summary>
        <pre tabIndex={0} aria-label="Exact example data" dir="ltr">
          {JSON.stringify(payload, null, 2)}
        </pre>
      </details>
      {accounts && (
        <label>
          Codex account
          <select value={account} onChange={(e) => choose(e.target.value)} disabled={busy}>
            {!selected && (
              <option value={account} disabled>
                Choose a connected account
              </option>
            )}
            {accounts.map((item) => {
              const problem = accountProblem(item)
              return (
                <option key={item.id} value={item.id} disabled={!!problem}>
                  {item.id === 'default' ? 'Default Codex' : item.name + ' · ' + item.id}
                  {problem && ' · ' + problem}
                </option>
              )
            })}
          </select>
        </label>
      )}
      {!accounts && !failed && <p role="status">Checking Codex accounts…</p>}
      {(failed || (accounts && !!accountProblem(selected))) && (
        <div className="memory-actions">
          <p role="status">
            {failed
              ? 'Couldn’t check Codex accounts.'
              : 'Connect Codex in Settings or select an available account.'}
          </p>
          <button
            className="btn"
            onClick={() => {
              setAccounts(undefined)
              fail(false)
              retry((n) => n + 1)
            }}
          >
            Check again
          </button>
        </div>
      )}
      {busy && <p role="status">Codex may already have received the examples.</p>}
      <div className="memory-actions">
        <button className="btn" onClick={busy ? stop : back}>
          {busy ? 'Stop waiting' : 'Back'}
        </button>
        <button className="btn primary" disabled={busy || !!accountProblem(selected)} onClick={send}>
          {busy ? 'Comparing examples…' : 'Send to Codex'}
        </button>
      </div>
    </>
  )
}
