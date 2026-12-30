import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { isolated } from './helpers/codex-loopback.mjs'
import { poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { correction, fresh, offlineOutput } from './helpers/weekly-report.mjs'

const run = promisify(execFile)
test(
  'native WebKit approves a weekly report and finds the review and disabled schedule after restart',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, requests } = await isolated(t, () =>
      JSON.stringify({ title: 'Third report', output: offlineOutput }),
    )
    const relay = relayServer('mac-automations', { built: true })
    const binary = join(relay.home, 'weekly')
    t.after(() => relay.cleanup())
    relay.env.CODEX_BIN = 'codex'
    relay.env.CODEX_HOME = root
    for (const key of ['OPENAI_BASE_URL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'])
      relay.env[key] = process.env[key]
    await run('/usr/bin/swiftc', ['-parse-as-library', 'test/macos-automations.swift', '-o', binary], {
      timeout: 90000,
    })
    const origin = await relay.start()
    const space = 'custom-' + randomUUID()
    async function post(path, body) {
      const response = await fetch(origin + '/api/desks/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ ...body, space }),
      })
      assert.equal(response.status, 200)
      return (await response.json()).result
    }
    const fields = ['Client', 'Current figures', 'Decision', 'Next step']
    await post('routines', {
      action: 'create',
      routine: {
        name: 'Weekly review',
        instructions: 'Compare current figures to the previous week.',
        fields,
      },
    })
    await post('automations', { action: 'learning', enabled: true })
    for (const number of [1, 2]) {
      const id = randomUUID()
      await post('routines', {
        action: 'save',
        revision: 1,
        entry: {
          id,
          title: 'Week ' + number,
          inputs: ['Fern Studio', 'EXCLUDED ' + number, 'None', 'Friday'],
          output: 'Previous result ' + number,
        },
      })
      await post('automations', { action: 'correct', id, correction, expected: '' })
    }
    async function check(phase) {
      await poll(async () => {
        const state = await relay.state()
        return state.signedIn && state.online
      }, 'loopback client')
      const { stdout } = await run(binary, [origin, space, phase, JSON.stringify(fresh)], { timeout: 70000 })
      t.diagnostic(stdout.trim())
    }
    await check('schedule')
    await relay.stop()
    assert.equal(await relay.start(), origin)
    await check('read')
    assert.equal(requests.length, 1)
    const body = JSON.parse(requests[0].input.findLast((row) => row.role === 'user').content[0].text)
    assert.deepEqual(body.inputs, fresh)
    assert.ok(body.routine.instructions.endsWith(correction))
    assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
    const { jobs } = await post('automations', { action: 'inspect' })
    assert.equal(jobs[0].status, 'disabled')
    assert.equal(jobs[0].runs.length, 1)
    assert.equal(jobs[0].runs[0].output, offlineOutput)
  },
)
