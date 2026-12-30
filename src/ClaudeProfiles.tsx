import { useEffect, useRef, useState } from 'react'
import './claude-profiles.css'

type Profile = { name: string; review: string }
type Result = {
  helpers?: boolean
  shared?: boolean
  names?: string[]
  status?: string
  plan?: string
  version?: string
  review?: string
}
type Props = {
  initial?: string
  checkout?: { cwd: string; branch: string }
  onOpen?: (profile: Profile) => void
}

const explanation: Record<string, string> = {
  missing: 'Install the standalone Claude Code CLI, then check again.',
  'unsupported-version': 'Update Claude Code to 2.1.169 or later.',
  'signed-out': 'Sign in through Claude Code in your browser. Keep login codes out of Relay.',
  'unsupported-auth':
    'This profile uses another provider or credential. Choose a Claude subscription profile.',
  'config-mismatch': 'Claude Code reported a different profile folder. Check the installation.',
  'login-failed': 'Sign-in did not finish. Check again or use the command below in your system terminal.',
  busy: 'Sign-in is in progress elsewhere. Check again when it finishes.',
  changed: 'The installation or profile changed. Check again.',
  exists: 'That label already exists. Select it and check the sign-in.',
  invalid: 'Choose a different short label without personal information.',
  unavailable: 'Check the owner and permissions of the Claude profile. Use private folders outside Git.',
}

export function ClaudeProfiles({ initial, checkout, onOpen }: Props) {
  const [base, setBase] = useState('')
  const [names, setNames] = useState<string[]>([])
  const [name, setName] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('list')
  const [result, setResult] = useState<Result>({})
  const current = useRef<AbortController | null>(null)
  async function run(action: string, label?: string) {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    setBusy(action)
    setResult({})
    try {
      const response = await fetch('/api/claude-profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ action, name: label, review: action === 'login' ? result.review : undefined }),
      })
      if (!response.ok) throw new Error()
      const data: Result = await response.json()
      if (controller.signal.aborted) return
      if (data.names) {
        setNames(data.names)
        if (action === 'list') {
          setBase(data.shared ? '/Users/Shared/Relay-$(id -u)' : '$HOME/.relay')
          const selected = initial ?? data.names[0]
          if (selected && data.names.includes(selected)) {
            setName(selected)
            void run('check', selected)
          } else if (initial) setResult({ status: 'changed' })
          return
        }
        if (label && data.names.includes(label)) {
          setDraft('')
          setName(label)
        }
      }
      setResult(data)
    } catch {
      if (!controller.signal.aborted) setResult({ status: 'unknown' })
    } finally {
      if (current.current === controller) setBusy('')
    }
  }
  useEffect(() => {
    void run('list')
    return () => current.current?.abort()
  }, [initial])

  const { status, version, review, plan } = result
  const ready = status === 'signed-in' && !!review
  const adding = !name
  const valid = /^[a-z][a-z0-9_-]{0,31}$/.test(draft) && !draft.startsWith('sk-')
  return (
    <section className="claude-profiles" aria-label="Claude subscriptions">
      <strong>Claude Code · Interactive</strong>
      <small>
        Use a separate profile for each subscription. You submit prompts and approve tools in Terminal.
      </small>
      <div className="claude-choices">
        {names.length > 0 && (
          <select
            aria-label="Claude profile"
            value={name}
            disabled={!!busy}
            onChange={(event) => {
              const next = event.target.value
              setName(next)
              setResult({})
              if (next) void run('check', next)
            }}
          >
            {names.map((item) => (
              <option key={item}>{item}</option>
            ))}
            <option value="">+ Add profile</option>
          </select>
        )}
        {adding && busy !== 'list' && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (valid && !busy) void run('add', draft)
            }}
          >
            <input
              aria-label="New Claude profile label"
              placeholder="personal"
              value={draft}
              autoComplete="off"
              disabled={!!busy}
              maxLength={32}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="btn" disabled={!valid || !!busy}>
              Add profile
            </button>
          </form>
        )}
        {name && !busy && (
          <button className="btn" onClick={() => run('check', name)}>
            Check again
          </button>
        )}
        {status === 'signed-out' && review && (
          <button className="btn primary" onClick={() => run('login', name)}>
            Sign in with browser
          </button>
        )}
        {busy === 'login' && (
          <button
            className="btn"
            onClick={() => {
              current.current?.abort()
              setBusy('')
              setResult({ status: 'login-failed' })
            }}
          >
            Cancel sign-in
          </button>
        )}
      </div>
      {adding && !busy && (
        <small>
          Choose a label like personal or work. Use lowercase letters, digits, dashes or underscores and start
          with a letter.
        </small>
      )}
      <small role="status">
        {busy ? (
          busy === 'login' ? (
            'Finish signing in through Claude Code in your browser…'
          ) : (
            'Checking Claude Code…'
          )
        ) : ready ? (
          <>
            Signed in{plan && ' · ' + plan}. Check your account with <code>/status</code> before sending a
            prompt.
          </>
        ) : status ? (
          (explanation[status] ?? 'Could not confirm Claude Code status. Check the CLI and try again.')
        ) : (
          ''
        )}
        {version && ' · CLI ' + version}
      </small>
      {ready && result.helpers !== undefined && (
        <small>
          {result.helpers
            ? 'Models available in New task → Subagent models. Choose which ones your lead can use automatically.'
            : 'No text helpers available for this profile. Check the subscription and CLI, then choose Check again.'}
        </small>
      )}
      {status === 'missing' && (
        <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer">
          Claude Code installation guide
        </a>
      )}
      {base && name && (status === 'login-failed' || status === 'signed-out') && (
        <details open={status === 'login-failed'}>
          <summary>Sign in from your system terminal</summary>
          <code>{`CLAUDE_CONFIG_DIR="${base}/claude-interactive/${name}" claude auth login --claudeai`}</code>
          <small>When Claude Code finishes, choose Check again.</small>
        </details>
      )}
      {ready && checkout && (
        <small>
          <bdi>{checkout.branch}</bdi> · <bdi>{checkout.cwd}</bdi>
          <br />
          Claude Code can edit files and run commands with your local permissions. Open only trusted
          checkouts.
        </small>
      )}
      {ready &&
        (onOpen ? (
          <button className="btn primary" onClick={() => onOpen({ name, review })}>
            {checkout ? 'Start Claude Code' : 'Open in Terminal'} · {name}
          </button>
        ) : (
          <small>Open a local project to start a session.</small>
        ))}
    </section>
  )
}
