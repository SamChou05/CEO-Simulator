// Exercise real coordinator recovery and SQLite WAL on a temporary Git root.
// Only the provider is scripted. The supervising process owns all cleanup.
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { cycles: { type: 'string', default: '20' }, 'interval-ms': { type: 'string', default: '0' } },
})
const cycles = Number(values.cycles)
const interval = Number(values['interval-ms'])
assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 1000, 'Use --cycles 1 to 1000.')
assert.ok(
  Number.isInteger(interval) && interval >= 0 && interval <= 3600000,
  'Use --interval-ms 0 to 3600000.',
)

const home = realpathSync(mkdtempSync(join(tmpdir(), 'relay-soak-')))
const env = {
  HOME: home,
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  NODE_NO_WARNINGS: '1',
}
const attempts = new Set()
const start = performance.now()

async function boot(index) {
  const child = fork(new URL('./soak-worker.mjs', import.meta.url), [String(index), String(cycles)], {
    cwd: home,
    env,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  let report
  child.on('message', (message) => {
    report = message
    if (index < cycles) child.kill('SIGKILL')
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 60000)
  let result
  try {
    result = await once(child, 'exit')
  } finally {
    clearTimeout(timer)
  }
  assert.deepEqual(result, index < cycles ? [null, 'SIGKILL'] : [0, null])
  assert.equal(report?.index, index, 'worker failed to reach the verified checkpoint')
  for (const id of report.starts) {
    assert.ok(id && !attempts.has(id), 'provider observed duplicate dispatch')
    attempts.add(id)
  }
  assert.equal(attempts.size, index * 2 + (index < cycles ? 1 : 0))
  if (index === cycles) {
    assert.equal(report.attempts.length, attempts.size)
    assert.deepEqual(new Set(report.attempts), attempts)
  }
  return report
}

try {
  execFileSync('git', ['init', '--quiet', '--template=', '-b', 'main'], { cwd: home, env })
  for (let index = 0; index < cycles; index++) {
    await boot(index)
    if (interval) await delay(interval)
  }
  const { tasks, tokens, history } = await boot(cycles)
  console.log(
    JSON.stringify({
      provider: 'simulated',
      crashes: cycles,
      restarts: cycles,
      tasks,
      starts: attempts.size,
      tokens,
      history,
      elapsedMs: Math.round(performance.now() - start),
    }),
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
