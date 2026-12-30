import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { primaryDirectory } from '../../accounts/config.mjs'
import { privateText } from '../../files/private.mjs'
import { configuredGemini, readGeminiList } from './profiles.mjs'

const deny = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map((s) => s + '(*)')
const privateSettings = JSON.stringify({ agentMode: '', permissions: { deny } }) + '\n'
const inside = (base, path) => path === base || path.startsWith(base + sep)
const exists = (path) => lstatSync(path, { throwIfNoEntry: false })

class SetupError extends Error {}

function directory(path) {
  if (!exists(path)) {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    realpathSync.native(path) !== path
  )
    throw new SetupError('Use private Google profile directories with mode 0700.')
  return path
}

function inRepository(path, stop) {
  for (let dir = path; dir !== dirname(dir) && dir !== stop; dir = dirname(dir))
    if (exists(join(dir, '.git'))) return true
  return false
}

function installedCLI(base, home, search) {
  // The desktop host never searches the project or an npm-modified PATH.
  const candidates = [
    join(base, 'bin', 'agy'),
    join(home, '.local/bin/agy'),
    join(home, '.agy/bin/agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
    ...search.filter(isAbsolute).map((dir) => join(dir, 'agy')),
  ]
  for (const candidate of candidates) {
    if (!exists(candidate)) continue
    const path = realpathSync.native(candidate)
    if (!path.split(sep).includes('node_modules') && !inRepository(dirname(path), home)) return path
  }
  throw new SetupError('Install the standalone Antigravity CLI (agy) and try again.')
}

function create(accountId, reserved, search) {
  const user = realpathSync.native(homedir())
  const root = directory(join(user, '.relay'))
  const file = join(root, 'gemini-accounts.json')
  const lock = file + '.lock'
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code === 'EEXIST') throw new SetupError('Google profiles are being updated. Try again shortly.')
    throw e
  }
  try {
    const original = readGeminiList(file)
    const profiles = configuredGemini(reserved, { RELAY_GEMINI_ACCOUNTS: original ?? '[]' })
    const existing = profiles.find((row) => row.accountId === accountId)
    if (existing) return existing
    if (profiles.length >= 20) throw new SetupError('Up to 20 Google profiles are supported.')
    // Never use the real user's shared directory under a custom HOME.
    const shared = process.platform === 'darwin' && user === userInfo().homedir
    const base = shared ? directory('/Users/Shared/Relay-' + process.getuid()) : root
    const executable = installedCLI(base, user, search)
    const home = join(base, 'gemini', accountId)
    const used = [primaryDirectory(), ...reserved, ...profiles]
    if (inRepository(home) || used.some((row) => row && (inside(row.home, home) || inside(home, row.home))))
      throw new SetupError('Choose a separate Google profile outside Git and other account folders.')
    directory(dirname(home))
    directory(home)
    const folder = directory(join(directory(join(home, '.gemini')), 'antigravity-cli'))
    const settings = join(folder, 'settings.json')
    if (!exists(settings)) writeFileSync(settings, privateSettings, { flag: 'wx', mode: 0o600 })
    const rows = JSON.parse(original ?? '[]')
    rows.push({ accountId, home, executable })
    const raw = JSON.stringify(rows, null, 2) + '\n'
    if (Buffer.byteLength(raw) > 65536) throw new SetupError('The Google account list is full.')
    const profile = configuredGemini(reserved, { RELAY_GEMINI_ACCOUNTS: raw }).at(-1)
    writeFileSync(temp, raw, { flag: 'wx', mode: 0o600 })
    if (readGeminiList(file) !== original) throw new SetupError('Google profiles changed. Try again.')
    renameSync(temp, file)
    return profile
  } finally {
    try {
      if (exists(temp)) unlinkSync(temp)
    } finally {
      unlinkSync(lock)
    }
  }
}

// Capture host policy before Relay clears its startup variables. Registration
// completes before the native login so a cancelled sign-in can be retried.
export function geminiOnboarding(reserved, env = process.env, search = []) {
  if (env.RELAY_DB || env.RELAY_GEMINI_ACCOUNTS !== undefined || !process.getuid) return
  return (accountId, extraReserved = []) => {
    if (
      typeof accountId !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,39}$/.test(accountId) ||
      /^(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|default$)/.test(accountId) ||
      privateText(accountId)
    )
      throw new SetupError('Choose a short lowercase Google label such as personal or studio.')
    try {
      const all = [...reserved, ...extraReserved]
      if (all.some((row) => row.name?.toLowerCase() === accountId))
        throw new SetupError('Choose a label that another account is not using.')
      return create(
        accountId,
        all
          .filter((row) => row.home)
          .map(({ name, home }) => ({
            name,
            home: realpathSync.native(home),
          })),
        search,
      )
    } catch (e) {
      if (e instanceof SetupError) throw e
      throw new SetupError('Check the Google account list, private folders, Antigravity CLI and deny rules.')
    }
  }
}
