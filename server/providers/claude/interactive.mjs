import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { requestDigest } from '../../request-digest.mjs'
import { localClaude, privateFolder } from './local.mjs'
import { checkClaudeStatus } from './probe.mjs'

// Interactive terminals never receive automatic assignments. A personal
// launcher may request a separate, verified SDK session for a named profile.
// Only the native client handles credentials. Labels live in directory names.
const nonce = randomUUID()
const signingIn = new Set()
const valid = (name) =>
  typeof name === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(name) && !name.startsWith('sk-')

function profiles() {
  const home = realpathSync.native(homedir())
  // Keep native credentials outside macOS dotfile repositories. An isolated
  // HOME (including tests) must never point at the real user's profiles.
  const shared = process.platform === 'darwin' && home === userInfo().homedir
  const base = shared
    ? privateFolder('/Users/Shared', 'Relay-' + process.getuid())
    : privateFolder(home, '.relay')
  const root = privateFolder(base, 'claude-interactive')
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && valid(entry.name))
    .map((entry) => entry.name)
    .sort()
  return { home, root, names, shared }
}

function profile(name) {
  const { home, root, names } = profiles()
  if (!names.includes(name)) throw new Error()
  const binary = localClaude(home, process.env.RELAY_CLAUDE_BIN)
  if (!binary) return
  const dir = privateFolder(root, name)
  const stat = statSync(dir, { bigint: true })
  return {
    executable: binary.executable,
    binding: [binary.identity, dir, stat.dev, stat.ino].join(':'),
    env: {
      HOME: home,
      CLAUDE_CONFIG_DIR: dir,
      CLAUDE_CODE_SAFE_MODE: '1',
      LANG: 'en_US.UTF-8',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    },
  }
}

async function check(name, local = profile(name), onEmail) {
  if (signingIn.has(name)) return { status: 'busy' }
  if (!local) return { status: 'missing' }
  const { executable, env, binding } = local
  let identity, plan
  const result = await checkClaudeStatus(executable, env, 10000, false, (email, org, tier) => {
    identity = requestDigest([nonce, email, org, tier])
    if (typeof email === 'string' && email.trim()) onEmail?.(email)
    if (['pro', 'max', 'team', 'enterprise', 'ultra', 'free'].includes(tier)) plan = tier
  })
  if (signingIn.has(name) || profile(name)?.binding !== binding) return { status: 'changed' }
  const review = requestDigest([nonce, binding, result, identity])
  return { ...result, plan, review }
}

// Host only. Never serialize a launch descriptor or the login identity.
export async function personalClaudeProfile(name) {
  const local = profile(name)
  let email
  const current = await check(name, local, (value) => {
    email = value
  })
  if (current.status !== 'signed-in' || !email || !current.plan || current.plan === 'free')
    throw new Error('Check your Claude Code subscription.')
  return {
    executable: local.executable,
    env: local.env,
    review: current.review,
    matches: (account) =>
      account?.email === email &&
      (!account.subscriptionType || account.subscriptionType === current.plan) &&
      (!account.apiProvider || account.apiProvider === 'firstParty') &&
      (!account.apiKeySource || account.apiKeySource === 'none') &&
      account.tokenSource !== 'none',
  }
}

async function login(name, { executable, env }, signal) {
  if (signingIn.has(name)) return { status: 'busy' }
  signingIn.add(name)
  try {
    // Claude opens the system browser and receives the callback directly.
    // Discard even the fallback authorization URL, codes and diagnostics.
    const ok = await new Promise((resolve) => {
      const child = spawn(executable, ['auth', 'login', '--claudeai'], {
        cwd: env.CLAUDE_CONFIG_DIR,
        env,
        signal,
        stdio: 'ignore',
        timeout: 180000,
        killSignal: 'SIGKILL',
      })
      child.once('error', () => resolve(false))
      child.once('close', (code) => resolve(code === 0))
    })
    if (!ok) return { status: 'login-failed' }
  } finally {
    signingIn.delete(name)
  }
  return check(name)
}

export async function claudeProfiles(body, signal) {
  try {
    const { action, name, review } = body
    if (Object.keys(body).some((key) => !['action', 'name', 'review'].includes(key)))
      return { status: 'invalid' }
    const { root, names, shared } = profiles()
    if (action === 'list') return { names, shared }
    if (!valid(name)) return { status: 'invalid' }
    if (action === 'add') {
      if (names.includes(name)) return { names, status: 'exists' }
      privateFolder(root, name)
      return { names: profiles().names, ...(await check(name)) }
    }
    if (action === 'check') return await check(name)
    if (action === 'login') {
      const local = profile(name)
      const current = await check(name, local)
      if (signal?.aborted || current.status !== 'signed-out' || current.review !== review)
        return { status: 'changed' }
      return await login(name, local, signal)
    }
    return { status: 'invalid' }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function interactiveLaunch({ name, review }) {
  try {
    const local = profile(name)
    const current = await check(name, local)
    if (current.status === 'signed-in' && current.review === review && !signingIn.has(name)) {
      const { executable, env } = local
      return {
        executable,
        env,
        args: ['--safe-mode', '--setting-sources', 'user', '--permission-mode', 'default', '--no-chrome'],
      }
    }
  } catch {
    // Do not expose local paths.
  }
  throw new Error('Check the Claude Code installation and sign-in again.')
}
