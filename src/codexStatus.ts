import { loginChange } from './work/loginChange.mjs'
import type { Account, Snapshot, Worker } from './types'

// Relay's event stream, the local CLI process and its account are distinct.
type Status = { label: string; banner?: string; queue?: string; help: string }

const changed: Status = { ...loginChange, banner: loginChange.label + '. ' + loginChange.help }

const ready = (a: Account) => a.online && a.signedIn && a.accountChanged !== true

type Connection = Pick<Snapshot, 'accounts' | 'accountChanged' | 'online' | 'signedIn' | 'error'>
export function codexStatus(s: Connection, worker?: Pick<Worker, 'accountId'>): Status {
  if (worker && (s.accounts || (worker.accountId && worker.accountId !== 'default'))) {
    const account = s.accounts?.find((a) => a.id === (worker.accountId ?? 'default'))
    if (!account)
      return {
        label: 'Account unavailable',
        banner: 'This agent’s Codex account is unavailable. Assignments will queue.',
        queue: 'Waiting for this agent’s Codex account to be restored.',
        help: 'Restore the original account configuration and restart Relay.',
      }
    if (account.accountChanged === true) return changed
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

  // The top-level flags are aggregate when multiple profiles are present.
  const roster = s.accounts
  if (roster?.length) {
    if (roster.some((a) => a.accountChanged === true) && !roster.some(ready)) return changed
  } else if (s.accountChanged === true) return changed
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
    const count = s.accounts.filter(ready).length
    return {
      label: count + ' of ' + s.accounts.length + ' accounts',
      help: count + ' Codex accounts connected',
    }
  }
  return { label: 'Codex connected', help: 'Connected and signed in' }
}
