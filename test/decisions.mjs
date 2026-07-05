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
const revised = title + ' Allow a seven-day grace period.'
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
const betaState = async () => (await state()).find((p) => p.name === 'Beta')
const click = (name, scope = page.getByRole('dialog')) =>
  scope.getByRole('button', { name, exact: true }).click()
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
async function restart() {
  await page.goto('about:blank')
  await stop()
  await start()
  return state()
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
      assert.deepEqual(task.decisionRefs, [{ id: decision.id, revision: 1 }])
      assert.ok(!task.continuation.includes(answer))
      const source = decision.sources.find((s) => s.issue === issue.id)
      assert.equal(source.worker, worker.id)
      assert.equal(source.source, worker.chat[0].id)
      assert.equal(worker.chat[0].text, answer)
    }
  }
}

function verifyRevision(project, original, pipAccepted) {
  assert.equal(project.notes.length, 1)
  const [note] = project.notes
  assert.equal(note.id, original.id)
  assert.equal(note.text, revised)
  assert.equal(note.revision, 2)
  assert.deepEqual(note.sources, original.sources)
  assert.deepEqual(note.history, [{ revision: 1, text: original.text, at: original.at }])
  const changes = project.issues.filter((i) => i.kind === 'decision change')
  assert.equal(changes.length, pipAccepted ? 1 : 2)
  for (const worker of ['Pip', 'Nova']) {
    const task = project.tasks.find((t) => t.id === worker + '-task')
    const accepted = pipAccepted && worker === 'Pip'
    assert.equal(task.status, accepted ? 'queued' : 'waiting')
    assert.deepEqual(task.decisionRefs, [{ id: original.id, revision: accepted ? 2 : 1 }])
    assert.equal(
      changes.some((i) => i.task === task.id),
      !accepted,
    )
  }
}

async function reviseDecision(original, errors) {
  const modal = page.getByRole('dialog')
  const other = await browser.newPage()
  other.setDefaultTimeout(5000)
  other.on('pageerror', (error) => errors.push(error.message))
  await other.goto(url)
  await other.locator('.project-name').filter({ hasText: 'Beta' }).click()
  await click('Project brief', other)
  const staleEditor = other.getByRole('dialog')
  await click('Edit note', staleEditor)
  const draft = 'Discard expired links.'
  await staleEditor.getByLabel('Edit decision').fill(draft)

  await click('Back')
  await modal.getByText('Decision · v1', { exact: true }).waitFor()
  await click('Edit note')
  const editor = modal.getByLabel('Edit decision')
  assert.equal(await editor.inputValue(), original.text)
  await editor.fill(revised)
  await click('Save')
  await modal.getByText('Decision · v2', { exact: true }).waitFor()
  await staleEditor
    .getByRole('alert')
    .filter({ hasText: /changed while you were editing/ })
    .waitFor()
  assert.equal(await staleEditor.getByLabel('Edit decision').inputValue(), draft)
  assert.ok(await staleEditor.getByRole('button', { name: 'Save', exact: true }).isDisabled())
  // A late save could also have been sent before the second tab received the update.
  const late = await other.request.post(url + '/api/action', {
    data: {
      type: 'note',
      project: (await betaState()).id,
      key: 'stale-note-save',
      id: original.id,
      expectedRevision: 1,
      text: draft,
    },
  })
  assert.equal(late.status(), 400)
  assert.match((await late.json()).error, /decision changed/i)
  await other.close()

  await modal.getByText('2 affected tasks').click()
  await modal.getByText(original.text, { exact: true }).waitFor()
  verifyRevision(await betaState(), original, false)
  await click('Close')
}

async function reviewOneTask(original) {
  const modal = page.getByRole('dialog')
  const inbox = page.locator('nav').getByRole('button', { name: /^Inbox/ })
  const changes = page.locator('.decision-row').filter({ hasText: 'decision change' })
  await inbox.click()
  await changes.filter({ hasText: 'Update Pip links' }).click()
  await modal.getByText('Update Pip links', { exact: true }).waitFor()
  await modal.getByText('Pinned v1').waitFor()
  await modal.getByText(original.text, { exact: true }).waitFor()
  await modal.getByText('Current v2').waitFor()
  await modal.getByText(revised, { exact: true }).waitFor()
  await click('Use v2')
  await modal.getByText('Pinned v2').waitFor()
  await click('Close')
  verifyRevision(await betaState(), original, true)
  await page.reload()
  await inbox.click()
  await changes.filter({ hasText: 'Update Nova links' }).click()
  await modal.getByText('Pinned v1').waitFor()
  verifyRevision(await betaState(), original, true)
  await click('Open decision')
  await modal.getByText('1 affected task').click()
  await modal.getByText(original.text, { exact: true }).waitFor()
  await click('Nova · View source')
  await modal.getByText(answer, { exact: true }).waitFor()
  await click('Close')
}

async function ordinaryAssignment(original) {
  const modal = page.getByRole('dialog')
  const goal = 'Document the grace period'
  const pin = modal.getByRole('checkbox', { name: /seven-day grace period/ })
  const refs = [{ id: original.id, revision: 2 }]
  const checkPins = async (expected) => {
    await modal.waitFor({ state: 'hidden' })
    const project = await betaState()
    const assignment = project.tasks.find((t) => t.title === goal)
    assert.equal(assignment.status, 'queued')
    assert.deepEqual(assignment.decisionRefs, expected)
    verifyRevision(project, original, true)
  }
  await page.locator('.project-name').filter({ hasText: 'Beta' }).click()
  await click('New task', page)
  await modal.locator('[name=title]').fill(goal)
  await modal.getByText('Require decisions', { exact: true }).click()
  await pin.check()
  await click('Assign task')
  await checkPins(refs)

  await click('Tasks', page)
  const assignment = page.locator('.task-item').filter({ hasText: goal })
  await assignment.click()
  await modal.getByText('Pinned v2').waitFor()
  await click('Edit')
  assert.ok(await pin.isChecked())
  await pin.uncheck()
  await click('Save changes')
  await checkPins([])
  await assignment.click()
  await click('Edit')
  await modal.getByText('Require decisions', { exact: true }).click()
  await pin.check()
  await click('Save changes')
  await checkPins(refs)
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

  const persisted = await restart()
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
  const original = persisted.find((p) => p.name === 'Beta').notes[0]
  await reviseDecision(original, errors)
  await reviewOneTask(original)
  await ordinaryAssignment(original)
  const edited = await state()
  assert.deepEqual(await restart(), edited, 'Restart preserves decision history, task pins and open alerts')
  assert.deepEqual(errors, [])
  console.log(
    'Passed shared decisions, permission separation, stale edits, task pins, individual review, history, sources, restart and read-only recovery.',
  )
} finally {
  await browser?.close()
  await stop()
  rmSync(home, { recursive: true, force: true })
}
