import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { Codex } from '../codex.mjs'
import { privateText } from '../files/private.mjs'
import { privateFolder } from '../providers/claude/local.mjs'
import {
  accountDirectory,
  configuredAccounts,
  homeId,
  primaryDirectory,
  subscriptionCommand,
} from './config.mjs'

const storage = 'Check the private Codex profile directories and restart Relay.'
const failed = 'Could not verify this ChatGPT sign-in. Check Codex and retry with the same label.'
const valid = (s) =>
  typeof s === 'string' &&
  /^[a-z][a-z0-9_-]{0,31}$/.test(s) &&
  !/^(?:default$|sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-)/.test(s) &&
  !privateText(s)
const nested = (a, b) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)

function root(create) {
  const user = realpathSync.native(process.env.HOME || homedir())
  const shared = process.platform === 'darwin' && user === userInfo().homedir
  const parent = shared ? '/Users/Shared' : user
  const base = shared ? 'Relay-' + process.getuid() : '.relay'
  if (!create && !lstatSync(join(parent, base, 'codex-profiles'), { throwIfNoEntry: false })) return
  return privateFolder(privateFolder(parent, base), 'codex-profiles')
}

function readProfile(dir, name) {
  // A fresh home for each creation prevents old workers from automatically
  // binding to a different login after a profile is removed and recreated.
  const folder = privateFolder(dir, name)
  const ids = readdirSync(folder).filter((s) => /^[0-9a-f-]{36}$/.test(s))
  if (ids.length !== 1) throw new Error(storage)
  const home = privateFolder(folder, ids[0])
  return { name, home, id: homeId(home) }
}

function checkProfile(dir, profile, key) {
  const { home } = readProfile(dir, profile.name)
  if (profile.home !== home || accountDirectory(home).key !== key) throw new Error(storage)
}

// Let the same CLI that runs Relay own browser sign-in and its callback.
// Discard all output including authorization URLs, codes and diagnostics.
async function loginCLI(home, signal) {
  const executable = subscriptionCommand()
  const env = { CODEX_HOME: home }
  for (const key of [
    'HOME',
    'TMPDIR',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TZ',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  env.PATH = (process.env.PATH ?? '/usr/bin:/bin').split(':').filter(isAbsolute).join(':')
  const ok = await new Promise((resolve) => {
    const child = spawn(executable, ['login'], {
      cwd: home,
      env,
      signal,
      stdio: 'ignore',
      timeout: 180000,
      killSignal: 'SIGKILL',
    })
    child.once('error', () => resolve(false))
    child.once('close', (status) => resolve(status === 0))
  })
  if (!ok) throw new Error(failed)
}

export function codexOnboarding() {
  // Explicit host configuration is authoritative. A test database or a
  // second installation must not silently load a different host's profiles.
  const enabled =
    !process.env.RELAY_DB && process.env.RELAY_CODEX_ACCOUNTS === undefined && process.platform !== 'win32'
  const accounts = configuredAccounts()
  const keys = new Map()
  let signingIn = false
  if (enabled) {
    try {
      const dir = root(false)
      if (dir) {
        const primary = primaryDirectory()
        if (primary && nested(primary.home, dir)) throw new Error(storage)
        for (const name of readdirSync(dir).filter(valid).sort()) {
          const profile = readProfile(dir, name)
          keys.set(profile.id, accountDirectory(profile.home).key)
          accounts.push(profile)
        }
      }
    } catch {
      throw new Error(storage)
    }
  }

  async function login(pool, name, signal, reserved = []) {
    if (!enabled) throw new Error('This host manages Codex accounts at startup.')
    if (!valid(name)) throw new Error('Choose a short lowercase Codex label other than default.')
    if (signingIn) throw new Error('Wait for Codex sign-in to finish.')
    if (signal?.aborted) throw new Error(failed)
    if (reserved.some((row) => row.name?.toLowerCase() === name))
      throw new Error('This label is already in use by another provider.')
    subscriptionCommand()
    let profile = accounts.find((row) => row.name === name)
    const fresh = !profile
    let dir
    try {
      dir = root(true)
      if ([primaryDirectory(), ...reserved].some((row) => row?.home && nested(row.home, dir)))
        throw new Error(storage)
      if (!profile) {
        if (accounts.length >= 20) throw new Error(storage)
        const slot = join(dir, name)
        mkdirSync(slot, { mode: 0o700 })
        mkdirSync(join(slot, randomUUID()), { mode: 0o700 })
        profile = readProfile(dir, name)
        const { id, home } = profile
        const client = new Codex({ home, subscriptionOnly: true })
        keys.set(id, accountDirectory(home).key)
        pool.addSubscription({ id, name, client })
        accounts.push(profile)
      }
      checkProfile(dir, profile, keys.get(profile.id))
    } catch {
      throw new Error(storage)
    }
    const { id, home } = profile
    const current = pool.forAccount(id)
    if (current.accountChanged) throw new Error('Review the original Codex login before reconnecting.')
    if (current.signedIn) throw new Error('Already signed in. Choose a different label to add an account.')
    signingIn = true
    try {
      // A new home has no client yet. On retry, check for a successful
      // earlier login before prompting the user to replace anything.
      if (!fresh && (await pool.refreshSubscription(id))) return { id, name, signedIn: true }
      checkProfile(dir, profile, keys.get(id))
      if (signal?.aborted || current.accountChanged || current.signedIn) throw new Error(failed)
      await loginCLI(home, signal)
      checkProfile(dir, profile, keys.get(id))
      if (!(await pool.refreshSubscription(id))) throw new Error(failed)
      return { id, name, signedIn: true }
    } catch {
      throw new Error(failed)
    } finally {
      signingIn = false
    }
  }
  return { enabled, accounts, login }
}
