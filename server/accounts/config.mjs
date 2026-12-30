import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

function invalid(reason) {
  throw new Error('Invalid RELAY_CODEX_ACCOUNTS. ' + reason)
}

// A file identity also catches aliases on case-insensitive volumes. Only the
// canonical path contributes to the durable ID, including its original case.
function directory(path, optional = false) {
  try {
    const home = realpathSync.native(path)
    const stat = statSync(home, { bigint: true })
    if (stat.isDirectory()) return { home, key: stat.dev + ':' + stat.ino }
  } catch (error) {
    if (optional && error.code === 'ENOENT') return
    // Neither filesystem errors nor JSON errors may echo private settings.
  }
  invalid('Each account home must be an existing, accessible directory.')
}

export function accountDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) invalid('Each home must be an absolute path.')
  return directory(path)
}

export function primaryDirectory(env = process.env) {
  return directory(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'), true)
}

// A canonical folder has the same identity whether configured as Default
// or as a named profile. Keep the actual path inside the transport.
export function homeId(home) {
  return 'codex_' + createHash('sha256').update(home).digest('hex').slice(0, 24)
}

export function configuredAccounts(env = process.env) {
  const raw = env.RELAY_CODEX_ACCOUNTS
  if (raw === undefined) return []
  let accounts
  try {
    accounts = JSON.parse(raw)
  } catch {
    invalid('Expected a JSON array of accounts.')
  }
  if (!Array.isArray(accounts)) invalid('Expected a JSON array of accounts.')
  if (!accounts.length) return []

  const primary = primaryDirectory(env)
  const homes = new Set(primary ? [primary.key] : [])
  const names = new Set(['default'])
  return accounts.map((entry) => {
    if (
      !entry ||
      typeof entry.name !== 'string' ||
      Object.keys(entry).length !== 2 ||
      !entry.name.trim() ||
      /[\x00-\x1f\x7f]/.test(entry.name)
    )
      invalid('Each account requires only a display name and an absolute home path.')

    const name = entry.name.trim()
    const { home, key } = accountDirectory(entry.home)
    if (names.has(name.toLowerCase()) || homes.has(key))
      invalid('Each name and home must be unique, including the default account.')
    names.add(name.toLowerCase())
    homes.add(key)
    const id = homeId(home)
    return { id, name, home }
  })
}

// Login and app-server must use the same trusted Codex installation. npm
// can prepend a checkout's node_modules/.bin to PATH, so check the resolved
// file and its parents, without rejecting a user who versions dotfiles.
export function subscriptionCommand() {
  const command = process.env.CODEX_BIN || 'codex'
  const candidates = isAbsolute(command)
    ? [command]
    : command.includes('/')
      ? []
      : (process.env.PATH ?? '/usr/bin:/bin')
          .split(':')
          .filter(isAbsolute)
          .map((dir) => join(dir, command))
  for (const candidate of candidates) {
    try {
      const path = realpathSync.native(candidate)
      const stat = statSync(path)
      if (!stat.isFile() || stat.mode & 0o022 || ![0, process.getuid()].includes(stat.uid)) break
      accessSync(path, constants.X_OK)
      for (let dir = dirname(path); dir !== dirname(dir) && dir !== process.env.HOME; dir = dirname(dir)) {
        if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) throw new Error()
      }
      return path
    } catch (error) {
      if (error.code !== 'ENOENT') break
    }
  }
  throw new Error('Choose an installed Codex executable outside Git before signing in.')
}
