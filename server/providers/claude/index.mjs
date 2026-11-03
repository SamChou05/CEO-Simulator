import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { checkClaudeStatus } from './probe.mjs'
import { ClaudeError, isClaudeModel, resultStream } from './stream.mjs'

export { ClaudeError }

function options(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ClaudeError('INVALID_INPUT')
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new ClaudeError('UNSUPPORTED')
}

function directory(path) {
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) return realpathSync.native(path)
  } catch {
    // Do not include host paths in diagnostics.
  }
  throw new ClaudeError('INVALID_INPUT')
}

// Adapted from T3 Code's ClaudeAdapterV2 (see NOTICE.md). Bind the
// requested selection to this conversation, including each native resume.
function selectionArgs(selection) {
  if (selection === undefined) return []
  options(selection, ['model', 'effort'])
  const { model, effort } = selection
  if (!isClaudeModel(model)) throw new ClaudeError('INVALID_INPUT')
  if (effort !== undefined && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))
    throw new ClaudeError('UNSUPPORTED')
  return ['--model', model, ...(effort === undefined ? [] : ['--effort', effort])]
}

function args(id, resume, selection, bare) {
  return [
    '--print',
    bare ? '--bare' : '--safe-mode',
    '--setting-sources',
    'user',
    '--permission-mode',
    'default',
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-chrome',
    '--max-turns',
    '1',
    '--input-format',
    'text',
    '--output-format',
    'stream-json',
    '--verbose',
    ...selection,
    resume ? '--resume' : '--session-id',
    id,
  ]
}

// One trusted executable and private home per conversation. No auth flow,
// inherited credentials, provider discovery, or concurrent account routing.
export function createClaudeAdapter(config, apiKey) {
  options(config, ['executable', 'home', 'timeoutMs', 'selection'])
  const { executable, timeoutMs = 120_000 } = config
  const home = directory(config.home)
  if (
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.includes('\0') ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 600_000
  )
    throw new ClaudeError('INVALID_INPUT')

  const selection = selectionArgs(config.selection)
  const env = {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    PATH: '/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
  }
  let session
  let active = false
  function startTurn(request) {
    options(request, ['cwd', 'prompt', 'sessionId'])
    const { prompt, sessionId } = request
    const cwd = directory(request.cwd)
    const local = relative(cwd, home)
    if (
      (!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) ||
      typeof prompt !== 'string' ||
      prompt.length > 65_536 ||
      !prompt.trim() ||
      !prompt.isWellFormed() ||
      prompt.includes('\0') ||
      Buffer.byteLength(prompt) > 65_536
    )
      throw new ClaudeError('INVALID_INPUT')
    if (active) throw new ClaudeError('BUSY')
    // --resume can search outside cwd and accepts names and transcript paths.
    // Only replay an exact UUID confirmed on this adapter in the same checkout.
    if (sessionId !== session?.id || (session && cwd !== session.cwd))
      throw new ClaudeError('SESSION_MISMATCH')
    const id = sessionId ?? randomUUID()
    const key = apiKey?.()
    let child
    try {
      child = spawn(executable, args(id, !!session, selection, !!apiKey), {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: apiKey ? { ...env, ANTHROPIC_API_KEY: key } : env,
      })
    } catch {
      throw new ClaudeError('UNAVAILABLE')
    }
    active = true
    const turn = run(child, prompt, id, cwd, timeoutMs, !!apiKey)
    const result = turn.result
      .then((reply) => {
        if (key && reply.text.includes(key)) throw new ClaudeError('INVALID_STREAM')
        session = { id, cwd }
        return reply
      })
      .finally(() => {
        active = false
      })
    return { result, interrupt: turn.interrupt }
  }
  // Explicit diagnostic only. It neither signs in nor authorizes routing.
  return {
    startTurn,
    checkStatus: () => {
      apiKey?.()
      return checkClaudeStatus(executable, env, timeoutMs, !!apiKey)
    },
  }
}

function run(child, prompt, id, cwd, timeoutMs, bare) {
  const stream = resultStream(id, cwd, bare)
  const { promise, resolve, reject } = Promise.withResolvers()
  let failure
  let done = false
  let force
  let stderr = 0
  const timeout = setTimeout(() => stop('TIMEOUT'), timeoutMs)

  function stop(code) {
    if (done || failure) return false
    failure = new ClaudeError(code)
    clearTimeout(timeout)
    // SIGINT asks the CLI to interrupt. A hung local process must not hold
    // the adapter indefinitely, even if an inherited pipe is still open.
    force = setTimeout(() => {
      child.kill('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
    }, 1000)
    child.kill('SIGINT')
    return true
  }
  child.on('error', () => stop('UNAVAILABLE'))
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.on('error', () => stop('CLI_ERROR'))
  child.stderr.on('data', (chunk) => {
    stderr += chunk.length
    if (stderr > 65_536) stop('OUTPUT_LIMIT')
  })
  child.stdout.on('data', (chunk) => {
    if (failure) return
    try {
      stream.push(chunk)
    } catch (error) {
      stop(error instanceof ClaudeError ? error.code : 'INVALID_STREAM')
    }
  })
  child.once('close', (code) => {
    done = true
    clearTimeout(timeout)
    clearTimeout(force)
    if (failure) return reject(failure)
    if (code !== 0) return reject(new ClaudeError('CLI_ERROR'))
    try {
      resolve(stream.finish())
    } catch (error) {
      reject(error instanceof ClaudeError ? error : new ClaudeError('INVALID_STREAM'))
    }
  })
  // Send one UTF-8 prompt, never command-line data or a control reply.
  child.once('spawn', () => {
    if (!failure) child.stdin.end(prompt)
  })
  return { result: promise, interrupt: () => stop('INTERRUPTED') }
}
