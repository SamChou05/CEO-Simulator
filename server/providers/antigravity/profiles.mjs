import { execFile } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { configuredAntigravity } from './review.mjs'
import { connectAntigravity } from './index.mjs'

export function readGeminiList(file) {
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      stat.size > 65536
    )
      throw new Error()
    return readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Use a private Gemini account file with mode 0600.')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function configuredGemini(accounts, env = process.env) {
  let raw = env.RELAY_GEMINI_ACCOUNTS
  if (raw === undefined && !env.RELAY_DB)
    raw = readGeminiList(join(homedir(), '.relay', 'gemini-accounts.json'))
  if (raw === undefined) return []
  try {
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows) || rows.length > 20) throw new Error()
    const used = [...accounts]
    return rows.map((row) => {
      const profile = configuredAntigravity(JSON.stringify(row), used)
      used.push({ name: profile.accountId, home: profile.home })
      return profile
    })
  } catch {
    throw new Error('Check the Gemini account list, private homes, CLI and deny rules.')
  }
}

// Native status is a local observation. Never put the Google address, raw
// diagnostic or provider credentials in a snapshot, prompt or database.
export function googleIdentity(profile) {
  verify(profile)
  const { executable, home } = profile
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ['login', '--status'],
      {
        cwd: home,
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
        timeout: 10000,
        maxBuffer: 16384,
      },
      (error, out, err) => {
        const match = !error && /^Signed in as ([^\s@]+@[^\s@]+) \(Google OAuth\)\.?$/m.exec(out + '\n' + err)
        if (!match)
          reject(Object.assign(new Error('Verify Google sign-in.'), { code: 'authentication_required' }))
        else resolve(match[1].toLowerCase())
      },
    )
  })
}

export function googleLogin(profile, signal) {
  if (signal?.aborted) return Promise.reject(new Error('Google sign-in cancelled.'))
  verify(profile)
  const { executable, home } = profile
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ['login'],
      {
        cwd: home,
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
        signal,
        killSignal: 'SIGKILL',
        timeout: 180000,
        maxBuffer: 65536,
      },
      (error) => {
        if (signal?.aborted) reject(new Error('Google sign-in cancelled.'))
        else if (error) reject(new Error('Sign-in did not complete. Check your browser and try again.'))
        else resolve()
      },
    )
  })
}

function verify({ home, executable, accountId, binding }) {
  if (configuredAntigravity(JSON.stringify({ home, executable, accountId })).binding !== binding)
    throw new Error('The Google profile changed. Restart Relay.')
}

// No inherited repository, native session, MCP servers or shell environment.
export async function inEmptyDirectory(projects, run) {
  const root = realpathSync(tmpdir())
  for (let dir = root; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, '.git'))) throw new Error('Choose a temporary directory outside Git.')
  for (const p of projects)
    for (const path of [p.cwd, ...p.workers.map((w) => w.cwd)])
      if (path && (root === path || root.startsWith(path + sep)))
        throw new Error('Temporary folder inside project.')
  const cwd = await mkdtemp(join(root, 'relay-subagent-'))
  try {
    return await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export function geminiSession(profile, projects, run) {
  const { executable, home, accountId } = profile
  return inEmptyDirectory(projects, async (cwd) => {
    verify(profile)
    if (cwd.startsWith(home + sep)) throw new Error('Choose a separate temporary directory.')
    const client = await connectAntigravity({
      executable,
      home,
      accountId,
      cwd,
      textOnly: true,
      timeoutMs: 20000,
    })
    try {
      await client.newSession()
      return await run(client, () => verify(profile))
    } finally {
      await client.close()
    }
  })
}
