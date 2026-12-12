import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

async function availablePort() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  return port
}

// One suite owns one HOME. Its database and origin survive restarts so that
// SQLite recovery and the browser's local storage can be checked together.
export function relayServer(
  name,
  {
    database = 'test.sqlite',
    provider = 'intentionally-offline',
    built = process.argv.includes('--built'),
  } = {},
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'relay-' + name + '-')))
  const db = database === ':memory:' ? database : join(home, database)
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    SHELL: '/bin/sh',
    GIT_CONFIG_NOSYSTEM: '1',
    CODEX_BIN: join(home, provider),
    RELAY_DB: db,
  }
  let port,
    url,
    child,
    exited,
    log = ''

  async function start() {
    if (child) throw new Error('Stop the current Relay test server before starting it again.')
    if (built && !existsSync(join(root, 'dist/index.html')))
      throw new Error('Missing Relay build. Use --dev or build dist before running this test.')
    port ??= await availablePort()
    url = 'http://127.0.0.1:' + port
    log = ''
    const args = ['server/index.mjs', ...(built ? [] : ['--dev'])]
    child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const ready = Promise.withResolvers()
    const timer = setTimeout(() => ready.reject(new Error('startup timed out after 15s')), 15000).unref()
    child.on('error', ready.reject)
    exited = new Promise((resolve) => {
      child.once('close', (code, signal) => {
        ready.reject(new Error('process exited with ' + (signal || 'code ' + code)))
        resolve()
      })
    })
    child.stderr.on('data', (data) => {
      log = (log + data).slice(-4000)
    })
    child.stdout.on('data', (data) => {
      log = (log + data).slice(-4000)
      if (log.includes('Relay available at ' + url)) ready.resolve()
    })
    try {
      await ready.promise
    } catch (cause) {
      throw new Error(
        'Failed to start ' + args.join(' ') + ' at ' + url + ' (' + cause.message + ')\n' + log,
        { cause },
      )
    } finally {
      clearTimeout(timer)
    }
    return url
  }

  async function stop() {
    if (!child) return
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exited
      child = undefined
    } finally {
      clearTimeout(timer)
    }
  }

  async function restart(page) {
    await page.goto('about:blank')
    await stop()
    await page.goto(await start())
  }

  async function state() {
    const response = await fetch(url + '/api/state')
    if (!response.ok) throw new Error('Relay state request failed (' + response.status + ')\n' + log)
    return response.json()
  }

  async function cleanup(...resources) {
    const failures = []
    const remove = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    for (const dispose of [...resources.map((item) => () => item?.close()), stop, remove]) {
      try {
        await dispose()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Failed to clean up ' + name + ' fixtures')
  }

  return {
    home,
    db,
    env,
    start,
    stop,
    restart,
    state,
    cleanup,
    get log() {
      return log
    },
  }
}
