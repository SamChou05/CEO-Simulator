import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function environment(home) {
  return {
    PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    HOME: home,
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    CI: '1',
    TERM: 'dumb',
    GIT_TERMINAL_PROMPT: '0',
    // Node otherwise copies its coverage directory into an explicit env.
    NODE_V8_COVERAGE: undefined,
    npm_config_cache: join(home, '.npm'),
    npm_config_logs_max: '0',
    npm_config_update_notifier: 'false',
  }
}

function meter() {
  const hash = createHash('sha256')
  let bytes = 0
  return {
    write(chunk) {
      bytes += chunk.length
      hash.update(chunk)
    },
    finish: () => ({ bytes, digest: hash.digest('hex') }),
  }
}

// The detached shell leads its own process group. Even after it exits, children
// can hold the pipes open or keep working with both descriptors redirected.
async function stopGroup(pid) {
  if (!(pid > 1)) return false
  function send(signal) {
    try {
      return process.kill(-pid, signal)
    } catch (error) {
      // Only ESRCH confirms that the group is gone.
      return error.code !== 'ESRCH'
    }
  }
  if (!send('SIGTERM')) return false
  for (let i = 0; i < 10; i++) {
    await delay(25)
    if (!send(0)) return true
  }
  send('SIGKILL')
  return true
}

const failed = (reason) => ({ status: 'failed', reason })
const cancelled = { status: 'cancelled', reason: 'Check cancelled.' }
const timedOut = { status: 'timedOut', reason: 'Check timed out.' }
const stale = {
  status: 'stale',
  reason: 'The task or checkout changed before the check started. Review it again.',
}

async function execute({ cwd, launch, home, signal, deadline, stdout, stderr }) {
  const child = spawn('/bin/sh', ['-c', '--', launch], {
    cwd,
    env: environment(home),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const ended = Promise.withResolvers()
  const closed = Promise.withResolvers()
  let outcome
  function stop(result) {
    // A shell can handle TERM by exiting zero. Keep the first stop reason.
    outcome ??= result
    ended.resolve()
  }
  child.once('error', () => stop(failed('Could not start the check.')))
  child.once('exit', ended.resolve)
  child.once('close', () => closed.resolve(true))
  for (const [stream, output] of [
    [child.stdout, stdout],
    [child.stderr, stderr],
  ]) {
    stream?.on('data', output.write)
    stream?.on('error', () => stop(failed('Could not read check output.')))
  }
  const abort = signal && addAbortListener(signal, () => stop(cancelled))
  const timeout = setTimeout(() => stop(timedOut), Math.ceil(deadline - performance.now()))
  let drain
  try {
    await ended.promise
    if (performance.now() >= deadline) stop(timedOut)
    if (await stopGroup(child.pid)) outcome ??= failed('The check left background processes running.')

    // A process that starts a separate session can retain a copy of a pipe.
    // Bound the wait and never accept truncated evidence as a successful check.
    drain = setTimeout(() => closed.resolve(false), 750)
    if (!(await closed.promise)) {
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.unref()
      outcome ??= failed('Could not confirm the check finished and closed its output.')
    }
  } finally {
    clearTimeout(drain)
    clearTimeout(timeout)
    abort?.[Symbol.dispose]()
  }
  const code = child.exitCode
  const signalName = child.signalCode
  if (signalName) return { ...(outcome || failed('Check stopped by a signal.')), signal: signalName }
  if (code === null || code < 0) return outcome || failed('Could not start the check.')
  return { ...(outcome || { status: code === 0 ? 'passed' : 'failed' }), code }
}

// Internal only. The caller authorizes the checkout and revalidates the reviewed
// catalog fingerprint. These local commands have the user's filesystem access.
export async function runCheck({ cwd, action, signal, beforeLaunch, timeoutMs = 120000 }) {
  const stdout = meter()
  const stderr = meter()
  let result, home
  try {
    const launch = action?.launch
    if (signal != null && !(signal instanceof AbortSignal)) result = failed('Invalid cancellation signal.')
    else if (signal?.aborted) result = cancelled
    else if (!['darwin', 'linux'].includes(process.platform))
      result = failed('Checks require macOS or Linux.')
    else if (!isAbsolute(cwd) || typeof launch !== 'string' || !launch.trim() || launch.includes('\0'))
      result = failed('Invalid check or checkout.')
    else if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)
      result = failed('Invalid check timeout.')
    else {
      const deadline = performance.now() + timeoutMs
      home = await mkdtemp(join(tmpdir(), 'relay-check-home-'))
      if (beforeLaunch !== undefined && !signal?.aborted && performance.now() < deadline) {
        try {
          if ((await beforeLaunch()) !== true) result = stale
        } catch {
          result = stale
        }
      }
      // Approval can yield. Recheck stop conditions without another await before spawn.
      if (signal?.aborted) result = cancelled
      else if (performance.now() >= deadline) result = timedOut
      else if (!result) result = await execute({ cwd, launch, home, signal, deadline, stdout, stderr })
    }
  } catch {
    // Spawn errors can contain command arguments and local paths.
    result = failed('Could not start the check.')
  } finally {
    if (home) {
      try {
        await rm(home, { recursive: true, force: true, maxRetries: 2 })
      } catch {
        result = {
          ...result,
          status: result.status === 'passed' ? 'failed' : result.status,
          reason: 'Could not remove the temporary check home.',
        }
      }
    }
  }
  if (signal?.aborted && result.status === 'passed') result = { ...result, ...cancelled }
  return { ...result, stdout: stdout.finish(), stderr: stderr.finish() }
}
