import type { Snapshot, Worker } from './types'

// Relay's event stream, the local CLI process and its account are distinct.
type Status = { label: string; banner?: string; queue?: string; help: string }

export function codexStatus(s: Snapshot, worker?: Pick<Worker, 'accountId'>): Status {
  if (worker && (s.accounts || (worker.accountId && worker.accountId !== 'default'))) {
    const account = s.accounts?.find((a) => a.id === (worker.accountId ?? 'default'))
    if (!account)
      return {
        label: 'Account unavailable',
        banner: 'This agent’s Codex account is unavailable. Assignments will queue.',
        queue: 'Waiting for this agent’s Codex account to be restored.',
        help: 'Restore the original account configuration and restart Relay.',
      }
    const state = !account.online ? 'offline' : !account.signedIn ? 'signed out' : undefined
    if (state)
      return {
        label: account.name + ' · ' + state,
        banner: account.name + ' is ' + state + '. Assignments for this account will queue.',
        queue: 'Waiting for ' + account.name + ' to ' + (account.online ? 'sign in.' : 'connect.'),
        help: 'Check the selected account in connection settings.',
      }
    return { label: account.name + ' connected', help: 'Connected and signed in' }
  }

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
  if (s.accounts && s.accounts.length > 1) {
    const ready = s.accounts.filter((a) => a.online && a.signedIn).length
    return {
      label: ready + ' of ' + s.accounts.length + ' accounts',
      help: ready + ' Codex accounts connected',
    }
  }
  return { label: 'Codex connected', help: 'Connected and signed in' }
}
