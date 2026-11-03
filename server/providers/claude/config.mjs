import { randomBytes } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { primaryDirectory } from '../../accounts/config.mjs'
import { createClaudeAdapter } from './index.mjs'
import { ClaudeClient } from './client.mjs'
import { ClaudeError, isClaudeModel } from './stream.mjs'

function invalid() {
  // Filesystem and JSON errors can contain private paths or key material.
  throw new Error(
    'Invalid RELAY_CLAUDE_ACCOUNTS. Check the private directories, api-key file, executable and fixed settings.',
  )
}

function privateDir(path, used) {
  if (!isAbsolute(path)) invalid()
  const dir = realpathSync.native(path)
  const stat = statSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) invalid()
  const prefix = join(dir, sep)
  if (used.some((other) => other.startsWith(prefix) || prefix.startsWith(other))) invalid()
  for (let parent = dir; ; parent = dirname(parent)) {
    if (lstatSync(join(parent, '.git'), { throwIfNoEntry: false })) invalid()
    if (parent === dirname(parent)) break
  }
  used.push(prefix)
  return dir
}

function readKey(home) {
  const config = join(home, '.claude')
  const dir = lstatSync(config, { throwIfNoEntry: false })
  if (dir && (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o022)) invalid()
  // Bare mode ignores OAuth logins, but can still load settings such as a custom endpoint.
  if (lstatSync(join(config, 'settings.json'), { throwIfNoEntry: false })) invalid()
  const fd = openSync(join(home, 'api-key'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (
      !stat.isFile() ||
      stat.size > 1024 ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077
    )
      invalid()
    const key = readFileSync(fd, 'utf8').trim()
    if (!/^sk-ant-api[\x21-\x7e]+$/.test(key)) invalid()
    return key
  } finally {
    closeSync(fd)
  }
}

// Host-only configuration. A restart creates a new connection, never a new
// owner of a saved conversation. No key, home or native session goes to a client snapshot.
export function configuredClaudeAccounts(codex, env = process.env) {
  if (env.RELAY_CLAUDE_ACCOUNTS === undefined) return []
  try {
    const entries = JSON.parse(env.RELAY_CLAUDE_ACCOUNTS)
    if (!Array.isArray(entries)) invalid()
    if (!entries.length) return []
    const primary = primaryDirectory(env)
    const used = [...codex, ...(primary ? [primary] : [])].map(({ home }) => join(home, sep))
    const names = new Set(['default', ...codex.map(({ name }) => name.toLowerCase())])
    const keys = new Set()
    return entries.map((row) => {
      const { model, effort, subagentModels = [] } = row
      if (
        Object.keys(row).some(
          (key) =>
            !['name', 'executable', 'home', 'workspace', 'model', 'effort', 'subagentModels'].includes(key),
        ) ||
        !Array.isArray(subagentModels) ||
        subagentModels.length > 32 ||
        !subagentModels.every(isClaudeModel) ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        row.name.length > 80 ||
        /[\\/@:=\u202a-\u202e\u2066-\u2069]|\b(?:www\.|sk-|gh[pousr]_|bearer\s)/i.test(row.name) ||
        /[\x00-\x1f\x7f]/.test(row.name) ||
        names.has(row.name.trim().toLowerCase()) ||
        !isClaudeModel(model) ||
        !['medium', 'high'].includes(effort) ||
        !isAbsolute(row.executable)
      )
        invalid()
      const name = row.name.trim()
      names.add(name.toLowerCase())
      const executable = realpathSync.native(row.executable)
      const binary = statSync(executable, { bigint: true })
      if (!binary.isFile() || binary.mode & 0o022n) invalid()
      accessSync(executable, constants.X_OK)
      const home = privateDir(row.home, used)
      const workspace = privateDir(row.workspace, used)
      const original = readKey(home)
      if (keys.has(original)) invalid()
      keys.add(original)
      // Check the binary and the credential again immediately before every
      // spawn. A rotated key needs a restart and a fresh worker.
      function apiKey() {
        try {
          const next = statSync(executable, { bigint: true })
          if (
            next.dev === binary.dev &&
            next.ino === binary.ino &&
            next.ctimeNs === binary.ctimeNs &&
            readKey(home) === original
          )
            return original
        } catch {
          // Never forward a raw file error to the coordinator.
        }
        throw new ClaudeError('SESSION_MISMATCH')
      }
      const id = 'claude_' + randomBytes(12).toString('hex')
      const client = new ClaudeClient({ executable, home, workspace, selection: { model, effort } }, apiKey)
      // A delegated question must never inherit the native conversation of
      // a profile's persistent worker. Revalidate the pinned key on every spawn.
      const helperModels = [...new Set([model, ...subagentModels])]
      const helper = (selected) => {
        if (!helperModels.includes(selected)) throw new ClaudeError('UNSUPPORTED')
        return createClaudeAdapter({ executable, home, selection: { model: selected, effort } }, apiKey)
      }
      return { id, name, client, helper, helperModels }
    })
  } catch {
    invalid()
  }
}
