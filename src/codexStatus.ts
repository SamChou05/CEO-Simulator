import type { Snapshot } from './types'

// Relay's event stream, the local CLI process and its account are distinct.
type Status = { label: string; banner?: string; queue?: string; help: string }

export function codexStatus(s: Snapshot): Status {
  if (!s.online) {
    const missing = /^spawn .+ ENOENT$/.test(s.error || '')
    return {
      label: 'Codex offline',
      banner: missing
        ? 'Codex CLI not found. Assignments will queue.'
        : 'Codex is offline. Assignments will queue.',
      queue: 'Waiting for Codex to connect.',
      help: missing
        ? 'Relay couldn’t find the Codex CLI. Install it or set CODEX_BIN to its path, then restart Relay.'
        : 'Check that the Codex CLI is installed and available to Relay, then reconnect.',
    }
  }
  if (s.signedIn === false)
    return {
      label: 'Codex signed out',
      banner: 'Codex is signed out. Assignments will queue.',
      queue: 'Sign in to Codex to run queued work.',
      help: 'Run codex login in a terminal on this computer, then reconnect.',
    }
  if (!s.signedIn)
    return {
      label: 'Checking Codex',
      banner: 'Checking the Codex account. Assignments will queue.',
      queue: 'Waiting for Codex to confirm your account.',
      help: 'Waiting for Codex to confirm your account.',
    }
  return { label: 'Codex connected', help: 'Connected and signed in' }
}
