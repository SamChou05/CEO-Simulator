import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { rmSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush, setTimeout as wait } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { recipientKey } from '../server/delegation-target.mjs'
import { observe } from '../server/handoffs.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Only QA reads a real checkout. Import a tiny local history with the API
// change on a separate branch, leaving the destination at its empty base.
function destination(t) {
  const cwd = temporaryRepository(t)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { ...env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git(
    ['fast-import', '--quiet'],
    `commit refs/heads/main
mark :1
committer Fixture <fixture@example.invalid> 1000000000 +0000
data 4
base

commit refs/heads/api
committer Fixture <fixture@example.invalid> 1000000001 +0000
data 3
api
from :1
M 100644 inline api.txt
data 8
released

done
`,
  )
  return {
    cwd,
    base: git(['rev-parse', 'main']),
    revision: git(['rev-parse', 'api']),
    integrate: () => git(['switch', '--quiet', 'api']),
  }
}

async function fixture(t, repo) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Release', repo?.cwd || '/fixture', 'main')
  project.workers = ['Lead', 'API', 'UI', 'QA', 'Other'].map((name) => ({
    id: name,
    name,
    role: name,
    lead: name === 'Lead',
    codex: name,
    chat: [],
    ...(name !== 'QA' && { cwd: '/fixture/' + name, branch: name }),
  }))
  db.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    assert.equal(method, 'turn/start')
    starts.push(params)
    return { turn: { id: id() } }
  }
  let revision = repo?.base
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: (cwd) =>
      cwd === repo?.cwd
        ? observe(cwd)
        : { branch: 'main', dirty: false, revision: cwd === '/fixture/API' ? revision : repo?.base },
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, api, ui, qa] = p.workers
  const act = (type, data) => c.action({ project: p.id, type, key: id(), ...data })
  const selected = [api, ui, qa]
  await act('task', {
    worker: lead.id,
    title: 'Ship',
    delegation: { mode: 'shortlist', recipients: selected.map((w) => w.id), limit: 3 },
    expectedDelegates: selected.map((w) => recipientKey(p, w)),
  })
  await flush()
  async function delegate(to, fields = {}, callId = id()) {
    let reply
    client.answer = (_, response) => {
      reply = response
    }
    await c.onRequest({
      method: 'item/tool/call',
      id: id(),
      params: {
        tool: 'relay_delegate',
        threadId: lead.codex,
        turnId: lead.run.turn,
        callId,
        arguments: { to, goal: 'Check ' + to, context: 'Release', expected: 'Report', ...fields },
      },
    })
    await flush()
    return reply
  }
  async function finish(w) {
    assert.ok(w.run?.turn)
    if (w === api) revision = repo?.revision
    w.run.output = w.name + ' report'
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const deps = []
  for (const w of [api, ui]) {
    const reply = await delegate(w.name)
    assert.equal(reply.success, true)
    deps.push(JSON.parse(reply.contentItems[0].text).task)
  }
  return { db, c, p, act, delegate, deps, finish, starts, lead, api, ui, qa }
}

function reports(turn) {
  return JSON.parse(groupText(turn.additionalContext, 'relayResults')).map((row) => row.text)
}

test('QA waits for both reports in reverse completion order and the lead reviews each child once', async (t) => {
  const { p, db, delegate, deps, finish, starts, lead, api, ui, qa } = await fixture(t)
  const args = { deps }
  const denied = await delegate('Other', args)
  assert.equal(denied.success, false)
  assert.match(denied.contentItems[0].text, /shortlist/i)
  const key = id()
  const receipt = await delegate('QA', args, key)
  assert.equal(receipt.success, true)
  assert.deepEqual(await delegate('QA', args, key), receipt)
  const changed = await delegate('QA', { ...args, codeDeps: [deps[0]] }, key)
  assert.equal(changed.success, false)
  assert.match(changed.contentItems[0].text, /different work/)
  const [parent, , , child] = p.tasks
  const persisted = db.load()[0].tasks.filter((row) => row.worker === qa.id)
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].id, child.id)
  assert.deepEqual(persisted[0].deps, deps)
  assert.deepEqual(persisted[0].codeDeps, [])
  await finish(lead)
  assert.deepEqual(parent.deps, [...deps, child.id])
  await finish(ui)
  assert.equal(child.status, 'waiting')
  assert.equal(starts.length, 3)
  await finish(api)
  assert.equal(qa.run.task, child.id)
  assert.equal(parent.status, 'waiting')
  assert.deepEqual(reports(starts.at(-1)), ['API report', 'UI report'])
  await finish(qa)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Lead', 'API', 'UI', 'QA', 'Lead'],
  )
  assert.deepEqual(reports(starts.at(-1)), ['API report', 'UI report', 'QA report'])
  const review = await delegate('QA', args)
  assert.equal(review.success, false)
  assert.match(review.contentItems[0].text, /reviewing/)
  await finish(lead)
  assert.equal(parent.status, 'completed')
  assert.equal(p.tasks.length, 4)
})

test('only API needs verified code, and a late dirty destination still blocks QA until rechecked', async (t) => {
  const repo = destination(t)
  const { p, c, act, delegate, deps, finish, starts, lead, api, ui, qa } = await fixture(t, repo)
  const codeDeps = [deps[0]]
  assert.equal((await delegate('QA', { deps, codeDeps })).success, true)
  const [parent, , , child] = p.tasks
  assert.deepEqual(child.codeDeps, codeDeps)
  await finish(lead)
  await finish(api)
  assert.equal(child.status, 'waiting')
  assert.equal(child.waitReason, undefined)
  await finish(ui)
  async function until(condition) {
    for (let i = 0; i < 500; ++i) {
      if (condition()) return
      await wait(10)
    }
    assert.fail('Timed out waiting for ' + condition)
  }
  await until(() => child.waitReason?.includes(repo.revision.slice(0, 12)))
  assert.equal(starts.length, 3)
  repo.integrate()
  const local = join(repo.cwd, 'uncommitted')
  c.bind = async (_, w) => {
    if (w === qa) writeFileSync(local, 'edit during bind')
  }
  await act('recheck', { task: child.id })
  await until(() => child.waitReason?.includes('uncommitted'))
  assert.equal(child.attempts, undefined)
  assert.equal(starts.length, 3)
  assert.equal(parent.status, 'waiting')
  c.bind = async () => {}
  rmSync(local)
  await act('recheck', { task: child.id })
  await until(() => qa.run?.turn)
  assert.equal(starts.length, 4)
  const verified = [{ task: deps[0], revision: repo.revision }]
  assert.deepEqual(child.attempts[0].verified, verified)
  assert.ok(groupText(starts.at(-1).additionalContext).includes(JSON.stringify(verified)))
  assert.deepEqual(reports(starts.at(-1)), ['API report', 'UI report'])
  await finish(qa)
  await finish(lead)
  assert.equal(parent.status, 'completed')
})
