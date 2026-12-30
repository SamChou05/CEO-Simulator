import { useEffect, useRef, useState } from 'react'
import { Bot, CheckCircle2, CircleDashed, Code2, GitBranch, Sparkles, Terminal } from 'lucide-react'
import type { SubagentAccount } from './types'
import { ClaudeProfiles } from './ClaudeProfiles'
import { providerNames } from './providers'
import './provider-hub.css'

type Provider = SubagentAccount['provider']
type Policy = { codex: boolean; gemini: boolean }
const icons = { codex: Code2, gemini: Sparkles, claude: Terminal, copilot: GitBranch, grok: Bot }
const providers: Provider[] = ['codex', 'claude', 'gemini', 'copilot', 'grok']
const setup = {
  codex: 'https://developers.openai.com/codex/cli/',
  gemini: 'https://antigravity.google/docs/getting-started/?tab=cli',
  copilot: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
  grok: 'https://docs.grok.com/build/overview',
}
const purposes = {
  codex: 'ChatGPT sign-in · Lead or checkout worker',
  gemini: 'Antigravity CLI · Gemini text lead or helper',
  claude: 'Interactive terminal · Reviewed handoff',
  copilot: 'Copilot CLI · Text lead or helper · Preview',
  grok: 'Grok CLI · Text lead or helper · Preview',
}
async function request(body: object, signal: AbortSignal) {
  const response = await fetch('/api/provider-profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Check the provider and try again.')
  return data
}

export function ProviderHub({
  policy,
  accounts,
  blocked,
  openClaude,
  run,
}: {
  policy?: Policy
  accounts: SubagentAccount[]
  blocked: boolean
  openClaude?: (name: string) => void
  run: (action: string, data?: Record<string, unknown>) => void
}) {
  const [expanded, expand] = useState<Provider>()
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState<Provider>()
  const [notice, setNotice] = useState<{ provider: Provider; text: string; failed?: boolean }>()
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function change(provider: Provider, action: string, name: string) {
    if (controller.current || blocked) return
    const op = new AbortController()
    controller.current = op
    setBusy(provider)
    setNotice(undefined)
    try {
      const { state } = await request({ provider, name, action }, op.signal)
      if (op.signal.aborted) return
      if (state === 'Ready' || state === 'Signed in') {
        setLabel('')
        if (provider !== 'claude') expand(undefined)
      }
      setNotice(
        state === 'Disconnected'
          ? { provider, text: name + ' disconnected. The native login stays on disk.' }
          : undefined,
      )
    } catch (err) {
      setNotice({
        provider,
        failed: true,
        text: op.signal.aborted
          ? 'Sign-in cancelled. Check the profile before retrying.'
          : err instanceof Error
            ? err.message
            : 'Check the connection and try again.',
      })
    } finally {
      controller.current = null
      setBusy(undefined)
    }
  }
  const disabled = blocked || !!busy
  const valid = /^[a-z][a-z0-9_-]{0,31}$/.test(label) && !label.startsWith('sk-') && label !== 'default'
  return (
    <section className="provider-hub" aria-label="Provider subscriptions">
      <h3>Subscriptions</h3>
      <p>
        Connect an account, then open <strong>New task</strong> on a team lead. Choose a{' '}
        <strong>Lead model</strong> for a text task and approve helpers in <strong>Subagent models</strong>.
        Keep the current agent settings for checkout work.
      </p>
      <div className="provider-list">
        {providers.map((provider) => {
          const rows = accounts.filter((a) => a.provider === provider)
          const title = providerNames[provider]
          const Icon = icons[provider]
          const visible = expanded === provider
          const managed = (provider === 'codex' || provider === 'gemini') && !policy?.[provider]
          const claude = provider === 'claude'
          const preview = provider === 'copilot' || provider === 'grok'
          return (
            <section key={provider} aria-label={title + ' accounts'} className="provider-item">
              <div className="provider-line">
                <Icon aria-hidden size={18} />
                <div className="provider-fill">
                  <strong>{title}</strong>
                  <small>
                    {claude && rows.some((row) => row.personal)
                      ? 'Terminal · Reviewed handoff · Personal text lead or helper'
                      : purposes[provider]}
                  </small>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-expanded={visible}
                  disabled={disabled}
                  onClick={() => {
                    expand(visible ? undefined : provider)
                    setLabel('')
                    setNotice(undefined)
                  }}
                >
                  {claude
                    ? visible
                      ? 'Hide profiles'
                      : 'Manage profiles'
                    : visible
                      ? 'Close'
                      : managed
                        ? 'Setup'
                        : rows.length
                          ? 'Add account'
                          : 'Connect'}
                </button>
              </div>
              {visible &&
                (provider === 'claude' ? (
                  <ClaudeProfiles onOpen={openClaude ? ({ name }) => openClaude(name) : undefined} />
                ) : (
                  <div className="provider-setup">
                    {managed ? (
                      <small>
                        This host manages profiles at startup. See Set up additional accounts below.
                      </small>
                    ) : (
                      <>
                        <small>
                          Enter a unique account label, then finish sign-in through the provider. Use a
                          different label for each Codex and Google account.
                        </small>
                        <form
                          onSubmit={(event) => {
                            event.preventDefault()
                            if (valid) void change(provider, 'connect', label)
                          }}
                        >
                          <input
                            aria-label={title + ' profile label'}
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            autoComplete="off"
                            maxLength={32}
                            placeholder="work"
                            disabled={disabled}
                          />
                          <button className="btn primary" type="submit" disabled={disabled || !valid}>
                            Connect {title}
                          </button>
                        </form>
                        <small>
                          Start with a lowercase letter. Use lowercase letters, digits, dashes or underscores.
                          {preview
                            ? ' Disconnect removes this helper from Relay and keeps the native login on disk.'
                            : ''}
                        </small>
                      </>
                    )}
                    <a href={setup[provider]} target="_blank" rel="noreferrer">
                      CLI setup guide
                    </a>
                  </div>
                ))}
              {busy === provider && (
                <div className="provider-line">
                  <span role="status" className="provider-fill">
                    Checking profile. Finish any browser sign-in…
                  </span>
                  <button className="btn" onClick={() => controller.current?.abort()}>
                    Cancel
                  </button>
                </div>
              )}
              {notice?.provider === provider && (
                <small role={notice.failed ? 'alert' : 'status'}>{notice.text}</small>
              )}
              {rows.map((row) => {
                const labels = [...new Set(row.choices.map((c) => c.label))]
                const ready = labels.length > 0
                const Status = ready ? CheckCircle2 : CircleDashed
                const name = row.managedLabel ?? row.account
                return (
                  <div className="provider-line provider-account" key={row.account}>
                    <Status aria-hidden size={14} className={ready ? 'provider-ready' : ''} />
                    <div className="provider-fill">
                      <bdi>{row.account}</bdi> · {row.state}
                      {claude && (
                        <small>
                          {row.personal ? 'Personal text lead or helper' : 'Configured API worker'}
                        </small>
                      )}
                      {ready && (
                        <details>
                          <summary>
                            {labels.length} {labels.length === 1 ? 'model' : 'models'}
                          </summary>
                          <small>{labels.join(', ')}</small>
                        </details>
                      )}
                    </div>
                    {provider === 'codex' &&
                      !managed &&
                      row.account !== 'Default' &&
                      row.state === 'Unavailable' && (
                        <button
                          className="btn"
                          disabled={disabled}
                          onClick={() => change(provider, 'connect', name)}
                        >
                          Sign in
                        </button>
                      )}
                    {(row.personal || provider === 'gemini') && (
                      <button
                        className="btn"
                        disabled={disabled || row.state === 'Signing in'}
                        onClick={() =>
                          run(!row.personal && !ready ? 'loginGemini' : 'refreshSubagents', {
                            account: row.account,
                          })
                        }
                      >
                        {row.personal || ready ? 'Refresh models' : 'Sign in'}
                      </button>
                    )}
                    {preview && (
                      <button
                        className="btn"
                        disabled={disabled}
                        onClick={() => change(provider, ready ? 'refresh' : 'connect', name)}
                      >
                        {ready ? 'Refresh models' : 'Retry'}
                      </button>
                    )}
                    {row.managedLabel && (
                      <button
                        type="button"
                        className="btn"
                        disabled={disabled}
                        onClick={() => change(provider, 'disconnect', name)}
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      <p>
        Text helpers get the brief the lead writes. They can consume subscription limits. Check remaining
        usage with each provider.
      </p>
    </section>
  )
}
