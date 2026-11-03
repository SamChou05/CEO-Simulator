import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { configuredAccounts } from '../server/accounts/config.mjs'
import { configuredGemini, googleLogin, geminiSession } from '../server/providers/antigravity/profiles.mjs'

process.umask(0o077)
const accountId = process.argv[2] ?? 'personal'
if (!/^[a-z][a-z0-9_-]{0,39}$/.test(accountId) || accountId === 'default')
  throw new Error('Choose a short lowercase label such as personal or studio.')
if (process.env.RELAY_GEMINI_ACCOUNTS !== undefined || process.env.RELAY_DB)
  throw new Error(
    'Custom hosts use RELAY_GEMINI_ACCOUNTS. Run the login command in the default environment or use Settings for an existing profile.',
  )
const root = join(homedir(), '.relay')
const file = join(root, 'gemini-accounts.json')
const accounts = configuredAccounts()
const profiles = configuredGemini(accounts)
let profile = profiles.find((p) => p.accountId === accountId)
const fresh = !profile
const original = existsSync(file) ? readFileSync(file, 'utf8') : undefined
let rows = JSON.parse(original ?? '[]')
function directory(path) {
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const info = lstatSync(path)
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    realpathSync(path) !== path
  )
    throw new Error('Use an owner-only directory outside Git for the Gemini profile.')
  return path
}
if (fresh) {
  const base = directory(
    process.platform === 'darwin' ? '/Users/Shared/Relay-' + process.getuid() : directory(root),
  )
  const candidates = [
    join(base, 'bin', 'agy'),
    ...(process.env.PATH ?? '')
      .split(':')
      .filter(Boolean)
      .map((d) => resolve(d, 'agy')),
  ]
  const executable = candidates.find((f) => {
    try {
      accessSync(f, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
  if (!executable)
    throw new Error(
      'Install the official Antigravity CLI from https://antigravity.google/download/ and run again.',
    )
  const home = directory(join(directory(join(base, 'gemini')), accountId))
  const dir = directory(join(directory(join(home, '.gemini')), 'antigravity-cli'))
  const settings = join(dir, 'settings.json')
  const deny = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map(
    (name) => name + '(*)',
  )
  if (!existsSync(settings))
    writeFileSync(settings, JSON.stringify({ agentMode: '', permissions: { deny } }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
  rows.push({ home, accountId, executable: realpathSync(executable) })
  profile = configuredGemini(accounts, { RELAY_GEMINI_ACCOUNTS: JSON.stringify(rows) }).at(-1)
}
console.log('Complete Google sign-in in your browser. Keep codes and credentials there.')
await googleLogin(profile)
if (fresh) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID()
  if ((existsSync(file) ? readFileSync(file, 'utf8') : undefined) !== original)
    throw new Error('Profiles changed. Run again.')
  writeFileSync(temp, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(temp, file)
}
const models = await geminiSession(profile, [], (client) => client.models())
console.log(
  'Google · ' +
    accountId +
    ' · ' +
    models.map((m) => m.name).join(', ') +
    '. Restart Relay to load the profile.',
)
