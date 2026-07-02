// Real server and SQLite, synthetic threads, no provider. Pass --built to use dist.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { makeProject, Store } from '../server/store.mjs'

const home = mkdtempSync(join(tmpdir(), 'relay-decisions-'))
const db = join(home, 'workspace.sqlite')
const title = 'Keep existing links valid?'
const answer = 'Preserve their original expiry.'
const at = Date.now()

function seed(store, name, agents) {
  const p = makeProject(name, join(home, name), 'main')
  for (const [agent, kind] of Object.entries(agents)) {
    const worker = { id: agent, name: agent, skin: p.workers.length, role: 'Engineer', chat: [] }
    const task = {
      id: agent + '-task',
      worker: agent,
      title: 'Update ' + agent + ' links',
      status: 'blocked',
      deps: [],
      at,
    }
    if (kind === 'running') {
      // Recovery must detect an unfinished run on startup and never auto-retry it.
      worker.codex = 'thread'
      worker.run = { key: 'attempt', turn: 'turn', task: task.id }
      task.status = 'working'
      task.attempts = [
        { id: 'attempt', worker: agent, cwd: p.cwd, turn: 'turn', startedAt: at, status: 'working' },
      ]
    } else {
      p.issues.push({
        id: agent + '-issue',
        worker: agent,
        task: task.id,
        kind,
        title,
        at,
        reason: agent + ' needs a decision.',
      })
    }
    p.workers.push(worker)
    p.tasks.push(task)
  }
  store.save(p)
}

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const url = 'http://127.0.0.1:' + port
const state = async () => (await fetch(url + '/api/state').then((r) => r.json())).projects
let child, browser, page
async function start() {
  const args = ['server/index.mjs']
  if (!process.argv.includes('--built')) args.push('--dev')
  child = spawn(process.execPath, args, {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      PORT: String(port),
      RELAY_DB: db,
      CODEX_BIN: join(home, 'offline'),
    },
  })
  await Promise.race([
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Relay startup timed out')), 15000).unref()
      child.stdout.on('data', (data) => {
        if (data.toString().includes('Relay available')) {
          clearTimeout(timer)
          resolve()
        }
      })
    }),
    once(child, 'exit').then(() => {
      throw new Error('Relay exited before startup')
    }),
  ])
  await page.goto(url)
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  child.kill()
  await once(child, 'exit')
}

function verify(projects) {
  const alpha = projects.find((p) => p.name === 'Alpha')
  const beta = projects.find((p) => p.name === 'Beta')
  assert.equal(alpha.notes.length, 0)
  assert.equal(alpha.tasks[0].status, 'blocked')
  assert.equal(alpha.tasks[1].status, 'interrupted')
  assert.equal(alpha.tasks[1].attempts.length, 1)
  assert.ok(alpha.issues.every((i) => !i.closed))
  assert.equal(beta.notes.length, 1)
  const [decision] = beta.notes
  assert.equal(decision.decision, true)
  assert.equal(decision.text, title + ' ' + answer)
  assert.equal(decision.sources.length, 2)
  for (const task of beta.tasks) {
    const selected = ['Pip', 'Nova'].includes(task.worker)
    const issue = beta.issues.find((i) => i.task === task.id)
    assert.equal(task.status, selected ? 'queued' : 'blocked')
    assert.equal(issue.closed, selected ? answer : undefined)
    const worker = beta.workers.find((w) => w.id === task.worker)
    assert.equal(worker.chat.length, selected ? 1 : 0)
    if (selected) {
      assert.ok(task.continuation.includes(answer))
      const source = decision.sources.find((s) => s.issue === issue.id)
      assert.equal(source.worker, worker.id)
      assert.equal(source.source, worker.chat[0].id)
      assert.equal(worker.chat[0].text, answer)
    }
  }
}

try {
  const store = new Store(db)
  seed(store, 'Alpha', { Ash: 'question', Maple: 'running' })
  seed(store, 'Beta', { Pip: 'question', Nova: 'question', Fern: 'question', Guard: 'permission' })
  store.close()
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1366, height: 850 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const modal = page.getByRole('dialog')
  const click = (name, scope = modal) => scope.getByRole('button', { name, exact: true }).click()
  await start()
  await page.getByRole('heading', { name: 'Alpha' }).waitFor()
  await click('Project tools', page)
  await click('Attention center')
  const groups = modal.locator('.ac-preview').filter({ hasText: title })
  await groups.filter({ hasText: 'Permission' }).waitFor()
  assert.equal(await groups.count(), 3)
  await groups.filter({ hasText: 'Beta' }).filter({ hasText: '3 requests' }).click()
  await click('Answer together')
  await modal.getByLabel('Include Fern').uncheck()
  await modal.getByLabel('Shared answer').fill(answer)
  await click('Review answer')
  await modal.getByText(answer, { exact: true }).waitFor()
  assert.ok((await state()).every((p) => p.issues.every((i) => !i.closed)))
  await click('Send to 2 questions')
  await modal.getByText(/2 of 2 questions answered/).waitFor()
  await click('Done')
  await click('Close')
  const resolved = await state()
  verify(resolved)

  await page.goto('about:blank')
  await stop()
  await start()
  const persisted = await state()
  assert.deepEqual(persisted, resolved, 'Restart preserves the decision and both source IDs')
  await page.locator('.agent-main').filter({ hasText: 'Maple' }).click()
  await modal.getByText('Turn interrupted', { exact: true }).click()
  await click('Check turn')
  await modal.getByText('Reconnect Codex to check this turn.').waitFor()
  assert.deepEqual(await state(), persisted, 'Inspecting an interrupted turn is read-only')
  await click('Close')
  await page.locator('.project-name').filter({ hasText: 'Beta' }).click()
  await click('Project brief', page)
  await click('Nova · View source')
  await modal.getByText('Nova needs a decision.').waitFor()
  await modal.getByText(answer, { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed project-scoped decisions, permission separation, source links, restart and read-only recovery.',
  )
} finally {
  await browser?.close()
  await stop()
  rmSync(home, { recursive: true, force: true })
}
