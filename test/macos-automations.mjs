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
  'native WebKit windows schedule one report and review the original separately from its saved draft',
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
      const { stdout } = await run(binary, [origin, space, phase, JSON.stringify(fresh), offlineOutput], {
        timeout: 70000,
      }).catch((error) => {
        if (error.stdout) t.diagnostic(error.stdout.trim())
        throw error
      })
      const lines = stdout.trim().split('\n')
      const prefix = 'Approvals '
      t.diagnostic(lines.filter((line) => !line.startsWith(prefix)).join('\n'))
      return lines
        .filter((line) => line.startsWith(prefix))
        .map((line) => JSON.parse(line.slice(prefix.length)))
    }
    assert.deepEqual(await check('recover'), [])
    assert.equal(requests.length, 0)
    assert.deepEqual((await post('automations', { action: 'inspect' })).jobs, [])
    const approvals = await check('schedule')
    assert.deepEqual(
      approvals.map((window) => window.length),
      [1, 1],
    )
    const [[loser], [winner]] = approvals
    assert.deepEqual([loser.status, winner.status], [409, 200])
    assert.notEqual(loser.id, winner.id)
    assert.ok(winner.reviewId)
    assert.ok(Number.isSafeInteger(winner.dueAt))
    assert.equal(winner.action, 'schedule')
    assert.equal(winner.revision, 1)
    assert.deepEqual(loser, { ...winner, status: 409, id: loser.id })
    const before = await post('automations', { action: 'inspect' })
    assert.equal(before.jobs.length, 1)
    const [job] = before.jobs
    assert.equal(job.id, winner.id)
    assert.equal(job.reviewId, winner.reviewId)
    assert.equal(job.revision, winner.revision)
    assert.equal(job.status, 'disabled')
    assert.deepEqual(job.plan.inputs, [])
    assert.equal(job.runs.length, 1)
    assert.equal(job.runs[0].status, 'complete')
    assert.ok(job.runs[0].at >= winner.dueAt)
    assert.equal(job.runs[0].output, offlineOutput)
    assert.doesNotMatch(JSON.stringify(before), /EXCLUDED/)
    assert.equal(job.runs[0].review, undefined)
    const saved = await post('routines', { action: 'inspect' })
    assert.equal(saved.entries.length, 3)
    assert.equal(saved.entries[0].runId, job.runs[0].id)
    assert.equal(saved.entries[0].output, offlineOutput + ' Reviewed on Mac.')

    const expected = structuredClone(before)
    async function unchangedExceptReview() {
      assert.deepEqual(await post('automations', { action: 'inspect' }), expected)
      assert.deepEqual(await post('routines', { action: 'inspect' }), saved)
      assert.equal(requests.length, 1)
    }
    for (const [phase, decision, version] of [
      ['decline', 'declined', 1],
      ['undo', 'pending', 2],
      ['accept', 'accepted', 3],
    ]) {
      await check(phase)
      expected.jobs[0].runs[0].review = { decision, version }
      await unchangedExceptReview()
      if (decision !== 'pending') {
        await relay.stop()
        assert.equal(await relay.start(), origin)
      }
    }
    await check('read')
    await unchangedExceptReview()
    const body = JSON.parse(requests[0].input.findLast((row) => row.role === 'user').content[0].text)
    assert.deepEqual(body.inputs, fresh)
    assert.ok(body.routine.instructions.endsWith(correction))
    assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
  },
)
