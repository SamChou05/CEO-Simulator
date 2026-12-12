import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runCheck } from '../server/checks/runner.mjs'
import { actionCatalog } from '../server/terminal/actions.mjs'

const node = "'" + process.execPath.replaceAll("'", "'\\''") + "'"

async function fixture(t, launch) {
  const cwd = mkdtempSync(join(tmpdir(), 'relay-check-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { check: launch } }))
  const {
    actions: [action],
  } = await actionCatalog(cwd)
  assert.equal(action.launch, launch)
  return { cwd, action }
}

function receipt(data = '') {
  return { bytes: Buffer.byteLength(data), digest: createHash('sha256').update(data).digest('hex') }
}

test('checks get closed stdin, no terminal or inherited startup files and a disposable home', async (t) => {
  const input = await fixture(
    t,
    `
    if [ -t 0 ] || [ -t 1 ] || [ -t 2 ] || read line; then exit 11; fi
    if [ -n "$RELAY_TEST_SECRET$BASH_ENV$ENV$NODE_V8_COVERAGE$NODE_OPTIONS" ]; then exit 12; fi
    test -d "$HOME" && test -w "$HOME" || exit 13
    printf '%s' "$HOME" > home
  `,
  )
  const startup = join(input.cwd, 'startup')
  writeFileSync(startup, 'exit 14\n')
  for (const key of ['RELAY_TEST_SECRET', 'BASH_ENV', 'ENV', 'NODE_V8_COVERAGE', 'NODE_OPTIONS']) {
    const previous = process.env[key]
    process.env[key] = startup
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  const { signal } = new AbortController()
  const { status, code } = await runCheck({ ...input, signal, timeoutMs: 3000 })
  assert.equal(status, 'passed')
  assert.equal(code, 0)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  const home = readFileSync(join(input.cwd, 'home'), 'utf8')
  assert.ok(home && !existsSync(home))
})

test('the catalog npm launch runs its reviewed pre, main and post steps in the checkout', async (t) => {
  const { cwd } = await fixture(t, 'exit 1')
  const scripts = {
    precheck: 'printf pre > trace',
    check: "node -e \"require('node:fs').appendFileSync('trace', 'check')\"",
    postcheck: 'printf post >> trace',
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'fixture', private: true, scripts }))
  const { actions } = await actionCatalog(cwd)
  const action = actions.find((a) => a.source === 'package.json' && a.name === 'check')
  const result = await runCheck({ cwd, action, timeoutMs: 5000 })
  assert.equal(result.status, 'passed')
  assert.equal(readFileSync(join(cwd, 'trace'), 'utf8'), 'precheckpost')
})

test('both output streams are hashed as raw bytes even beyond normal buffer limits', async (t) => {
  const input = await fixture(t, `${node} emit.cjs`)
  const size = 2 * 1024 * 1024 + 9
  writeFileSync(
    join(input.cwd, 'emit.cjs'),
    `
    process.stdout.write(Buffer.alloc(${size}, 0xff))
    process.stderr.write(Buffer.alloc(${size + 1}, 0))
  `,
  )
  const result = await runCheck(input)
  assert.equal(result.status, 'passed')
  assert.deepEqual(result.stdout, receipt(Buffer.alloc(size, 0xff)))
  assert.deepEqual(result.stderr, receipt(Buffer.alloc(size + 1, 0)))
})

test('a nonzero exit or signal fails without returning command output', async (t) => {
  const input = await fixture(
    t,
    'printf %s "$HOME" > home; printf private-out; printf private-error >&2; exit 17',
  )
  const result = await runCheck(input)
  assert.equal(result.status, 'failed')
  assert.equal(result.code, 17)
  assert.equal(existsSync(readFileSync(join(input.cwd, 'home'), 'utf8')), false)
  assert.deepEqual(result.stdout, receipt('private-out'))
  assert.deepEqual(result.stderr, receipt('private-error'))
  assert.doesNotMatch(JSON.stringify(result), /private-/)
  const killed = await runCheck(await fixture(t, 'kill -TERM $$'))
  assert.equal(killed.status, 'failed')
  assert.equal(killed.signal, 'SIGTERM')
})

test('a pre-cancelled check never starts', async (t) => {
  const input = await fixture(t, ': > started')
  const result = await runCheck({ ...input, signal: AbortSignal.abort() })
  assert.equal(result.status, 'cancelled')
  assert.deepEqual(result.stdout, receipt())
  assert.deepEqual(result.stderr, receipt())
  assert.equal(existsSync(join(input.cwd, 'started')), false)
})

test('the final review runs after setup and fails closed without leaking errors or launching', async (t) => {
  const input = await fixture(t, ': > started')
  const temp = mkdtempSync(join(input.cwd, 'homes-'))
  const previous = process.env.TMPDIR
  process.env.TMPDIR = temp
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
  })
  for (const review of [
    async () => false,
    async () => undefined,
    () => {
      throw new Error('private review detail')
    },
    async () => {
      throw new Error('private checkout detail')
    },
  ]) {
    let homes
    const result = await runCheck({
      ...input,
      beforeLaunch: () => {
        homes = readdirSync(temp)
        return review()
      },
    })
    assert.equal(homes.length, 1)
    assert.deepEqual(readdirSync(temp), [])
    assert.deepEqual(result, {
      status: 'stale',
      reason: 'The task or checkout changed before the check started. Review it again.',
      stdout: receipt(),
      stderr: receipt(),
    })
    assert.equal(existsSync(join(input.cwd, 'started')), false)
  }
})

test('a successful final review cannot override cancellation or an expired deadline', async (t) => {
  const input = await fixture(t, ': > started')
  const controller = new AbortController()
  const cancelled = await runCheck({
    ...input,
    signal: controller.signal,
    beforeLaunch: async () => {
      await delay(0)
      controller.abort()
      return true
    },
  })
  assert.equal(cancelled.status, 'cancelled')
  const expired = await runCheck({
    ...input,
    timeoutMs: 30,
    beforeLaunch: async () => {
      await delay(50)
      return true
    },
  })
  assert.equal(expired.status, 'timedOut')
  assert.equal(existsSync(join(input.cwd, 'started')), false)
  const current = await runCheck({ ...input, beforeLaunch: async () => true })
  assert.equal(current.status, 'passed')
  assert.ok(existsSync(join(input.cwd, 'started')))
})

test('invalid cancellation or timeout options cannot launch a check', async (t) => {
  const input = await fixture(t, ': > started')
  for (const options of [{ signal: new AbortController() }, { timeoutMs: -1 }, { timeoutMs: Infinity }]) {
    assert.equal((await runCheck({ ...input, ...options })).status, 'failed')
  }
  assert.equal((await runCheck({ ...input, timeoutMs: 0 })).status, 'timedOut')
  assert.equal(existsSync(join(input.cwd, 'started')), false)
})

test('a missing checkout returns empty receipts and no raw launch error', async (t) => {
  const { cwd, action } = await fixture(t, 'printf private-action')
  const result = await runCheck({ cwd: join(cwd, 'private-missing'), action })
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.stdout, receipt())
  assert.deepEqual(result.stderr, receipt())
  assert.doesNotMatch(JSON.stringify(result), /private-|spawn |ENOENT|\/bin\/sh/)
})

test('a timeout wins even if the shell exits successfully in its TERM handler', async (t) => {
  const input = await fixture(t, "trap 'exit 0' TERM; sleep 6 & wait")
  const result = await runCheck({ ...input, timeoutMs: 150 })
  assert.equal(result.status, 'timedOut')
})

test('a successful shell cannot leave a background process with redirected streams', async (t) => {
  const input = await fixture(t, 'sleep 6 > /dev/null 2>&1 & exit 0')
  const result = await runCheck(input)
  assert.equal(result.status, 'failed')
  assert.equal(result.code, 0)
})

test('cancellation stops a TERM-resistant child after its shell closes the pipes', async (t) => {
  const input = await fixture(
    t,
    `
    trap 'exit 0' TERM
    ${node} child.cjs > /dev/null 2>&1 &
    wait
  `,
  )
  // A heartbeat avoids assuming how quickly the OS reaps orphaned children.
  writeFileSync(
    join(input.cwd, 'child.cjs'),
    `
    const fs = require('node:fs')
    process.on('SIGTERM', () => {})
    setInterval(() => fs.appendFileSync('heartbeat', '.'), 20)
    setTimeout(() => { fs.writeFileSync('survived', ''); process.exit() }, 6000)
  `,
  )
  const heartbeat = join(input.cwd, 'heartbeat')
  const controller = new AbortController()
  // Other consumers of the same signal cannot suppress the group stop.
  controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation())
  const timer = setInterval(() => {
    if (existsSync(heartbeat)) controller.abort()
  }, 15)
  t.after(() => clearInterval(timer))
  const result = await runCheck({ ...input, signal: controller.signal, timeoutMs: 5000 })
  assert.equal(result.status, 'cancelled')
  const ticks = statSync(heartbeat).size
  await delay(160)
  assert.equal(statSync(heartbeat).size, ticks)
  assert.equal(existsSync(join(input.cwd, 'survived')), false)
})
