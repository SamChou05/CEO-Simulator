import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { localClaude as trustedBinary, privateFolder } from '../claude/local.mjs'

// Native sign-in owns credential storage. Issuing a fresh browser login
// invalidates prior grants even if the CLI uses the same OS keyring entry.
const rules = '[permission]\nrules = [{ action = "deny", tool = "any" }]\n'
const commands = {
  copilot: {
    login: ['login', '--web-flow'],
    // Copilot restricts the model to ask_user, which is itself disabled.
    args: [
      '--acp',
      '--stdio',
      '--available-tools=ask_user',
      '--no-ask-user',
      '--disable-builtin-mcps',
      '--disable-mcp-server=computer-use',
      '--no-custom-instructions',
      '--no-auto-update',
      '--sync-session=off',
      '--disable-client-telemetry',
    ],
  },
  grok: {
    login: ['login', '--oauth'],
    // Limit built-ins to a known tool, then remove and deny that tool.
    // Unknown tool names would leave the default Grok tool set available.
    args: [
      '--no-auto-update',
      '--no-memory',
      '--no-subagents',
      '--disable-web-search',
      '--tools',
      'read_file',
      '--disallowed-tools',
      'read_file',
      '--deny',
      'Read',
      'agent',
      'stdio',
    ],
  },
}

const stat = (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false })

function stamp(path) {
  const entry = stat(path)
  if (!entry) return ''
  if (!entry.isFile() || entry.uid !== BigInt(process.getuid()) || entry.mode & 0o022n || entry.nlink !== 1n)
    throw new Error()
  return [entry.dev, entry.ino, entry.ctimeNs].join(':')
}

function folder(path) {
  const entry = stat(path)
  return [entry.dev, entry.ino].join(':')
}

function installation(base, provider, env) {
  const explicit = env['RELAY_' + provider.toUpperCase() + '_BIN']
  const paths =
    explicit !== undefined
      ? [explicit]
      : [join(base, '.local/bin', provider), '/opt/homebrew/bin/' + provider, '/usr/local/bin/' + provider]
  for (const path of paths) {
    if (!isAbsolute(path)) throw new Error()
    if (!stat(path)) continue
    const binary = trustedBinary(base, path)
    if (!binary) throw new Error()
    return binary
  }
  throw Object.assign(new Error(), { code: 'missing' })
}

// Nothing from the user's normal CLI profile, checkout or shell is inherited.
// Use the same private parent as Claude and Gemini on macOS dotfile checkouts.
export function localProfile(provider, name, env) {
  const base = realpathSync.native(env.HOME || homedir())
  const binary = installation(base, provider, env)
  const parent =
    process.platform === 'darwin' && base === userInfo().homedir
      ? privateFolder('/Users/Shared', 'Relay-' + process.getuid())
      : privateFolder(base, '.relay')
  const root = privateFolder(privateFolder(parent, 'acp'), provider)
  const home = privateFolder(root, name)
  const dir = privateFolder(home, '.' + provider)
  const marker = join(home, 'relay-login')
  const forbidden =
    provider === 'copilot'
      ? ['providers.json', 'providers.jsonc', 'mcp-config.json', 'hooks.json', 'settings.json']
      : ['hooks.json', 'mcp.json']
  if (forbidden.some((file) => stat(join(dir, file)))) throw new Error()
  for (const file of ['hooks', 'plugins', 'skills', 'extensions']) {
    const path = join(dir, file)
    if (stat(path) && (!stat(path).isDirectory() || readdirSync(path).length)) throw new Error()
  }
  if (provider === 'grok') {
    const path = join(dir, 'config.toml')
    if (!stat(path)) writeFileSync(path, rules, { flag: 'wx', mode: 0o600 })
    if (!stamp(path) || stat(path).size > 1024n || readFileSync(path, 'utf8') !== rules) throw new Error()
  }
  const native =
    provider === 'copilot'
      ? { COPILOT_HOME: dir }
      : { GROK_HOME: dir, GROK_DISABLE_AUTOUPDATER: '1', GROK_SANDBOX: 'strict', GROK_WORKFLOWS: '0' }
  const local = {
    ...commands[provider],
    executable: binary.executable,
    env: {
      ...native,
      HOME: home,
      LANG: 'en_US.UTF-8',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    },
    installation: [binary.executable, binary.identity, home, folder(home), folder(dir)].join(':'),
    marker,
  }
  // ACP v1 has no account lookup. Bind to observed native sign-in and
  // local file metadata without reading any CLI credentials.
  const signed = stamp(marker)
  const files = provider === 'copilot' ? ['config.json'] : ['auth.json', 'credentials.json', 'auth.toml']
  if (signed)
    local.binding = [local.installation, signed, ...files.map((file) => stamp(join(dir, file)))].join(':')
  return local
}

export async function browserLogin(getProfile, cwd, signal, host) {
  const local = getProfile()
  if (signal.aborted) throw new Error()
  if (local.binding) unlinkSync(local.marker)
  const env = { ...local.env }
  if (process.platform === 'linux') {
    for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'])
      if (host[key]) env[key] = host[key]
  }
  await new Promise((resolve, reject) => {
    const child = spawn(local.executable, local.login, {
      cwd,
      env,
      signal,
      stdio: 'ignore',
      timeout: 180000,
      killSignal: 'SIGKILL',
    })
    child.once('error', reject)
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error())))
  })
  if (signal.aborted || local.installation !== getProfile().installation) throw new Error()
  writeFileSync(local.marker, randomUUID(), { flag: 'wx', mode: 0o600 })
}
