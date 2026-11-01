import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Minimal standalone stream fixture. Keep real stdin, process signals and
// native UUID selection observable without reading any installed CLI state.
async function fake() {
  const fs = await import('node:fs')
  const home = process.env.HOME
  const args = process.argv.slice(2)
  const mode = fs.readFileSync(home + '/mode', 'utf8')
  const log = (row) => console.log(JSON.stringify(row))
  const bare = mode.startsWith('bare')
  const version = bare ? '2.1.286' : '2.1.251'
  if (args[0] === '--version') {
    if (process.env.ANTHROPIC_API_KEY) process.exit(3)
    return console.log(version + ' (Claude Code)')
  }
  if (
    bare &&
    (!args.includes('--bare') ||
      args.includes('--safe-mode') ||
      process.env.ANTHROPIC_API_KEY !== 'sk-ant-api-fixture' ||
      process.env.CODEX_HOME ||
      process.env.RELAY_CLAUDE_ACCOUNTS ||
      process.env.RELAY_DB)
  )
    process.exit(4)
  if (args.join(' ') === 'auth status') {
    if (mode === 'out') process.exitCode = 1
    return log({
      loggedIn: mode !== 'out',
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      configDirectory: home + '/.claude',
    })
  }
  let text = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk
  const session_id = args.at(-1)
  const cwd = process.cwd()
  if (mode === 'hang') {
    process.on('SIGINT', () => fs.writeFileSync(home + '/signal', 'interrupted'))
    setInterval(() => {}, 1000)
  }
  fs.appendFileSync(home + '/calls', JSON.stringify({ args, cwd, text, pid: process.pid }) + '\n')
  log({
    type: 'system',
    subtype: 'init',
    cwd,
    session_id,
    claude_code_version: version,
    ...(bare && { apiKeySource: mode === 'bare-wrong' ? 'other' : 'ANTHROPIC_API_KEY' }),
    permissionMode: 'default',
    tools: [],
    mcp_servers: [],
  })
  if (mode === 'hang') return
  if (mode === 'permission') return log({ type: 'control_request', request: { subtype: 'can_use_tool' } })
  log({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }] } })
  log({
    type: 'result',
    subtype: 'success',
    session_id,
    is_error: false,
    num_turns: 1,
    stop_reason: 'end_turn',
    ...(mode === 'bare-code' && {
      usage: {
        input_tokens: 21,
        output_tokens: 7,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 2,
      },
    }),
    result:
      mode === 'bare-key'
        ? process.env.ANTHROPIC_API_KEY
        : mode === 'bare-code'
          ? fs.readFileSync(home + '/proposal', 'utf8')
          : 'Answer to ' + text,
    permission_denials: [],
  })
}

export function claudeFixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-client-')))
  const cwd = join(root, 'source')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(cwd, { mode: 0o700 })
  const executable = join(root, 'synthetic.mjs')
  writeFileSync(executable, '#!' + process.execPath + '\nawait (' + fake.toString() + ')()\n', {
    mode: 0o700,
  })
  const home = join(root, 'private')
  mkdirSync(home, { mode: 0o700 })
  const mode = (name) => writeFileSync(join(home, 'mode'), name)
  mode('ok')
  const trace = join(home, 'calls')
  const calls = () =>
    existsSync(trace) ? readFileSync(trace, 'utf8').split('\n').slice(0, -1).map(JSON.parse) : []
  return { executable, home, cwd, mode, calls }
}
