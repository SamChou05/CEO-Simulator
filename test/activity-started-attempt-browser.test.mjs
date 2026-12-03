import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

test('Activity follows the recorded start through two revisions and retires stale links', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Atlas', '/fixture', 'main')
  seed.workers = [{ id: 'dev', codex: 'thread', name: 'Dev', chat: [], skin: 1, role: 'Builder' }]
  db.save(seed)
  let starts = 0
  function boot() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method) {
        assert.equal(method, 'turn/start')
        return { turn: { id: 'turn-' + ++starts } }
      },
    })
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  let c = boot()
  const act = async (type, args) => {
    const result = await c.action({ project: seed.id, type, key: id(), ...args })
    await flush()
    return result
  }
  const title = 'Check API'
  await act('task', { title, worker: 'dev', review: true })
  const p = c.projects[0],
    w = p.workers[0]
  for (let n = 1; n <= 3; n++) {
    const turn = w.run.turn
    const emit = (item) =>
      c.route({ method: 'item/completed', params: { threadId: w.codex, turnId: turn, item } })
    emit({
      id: id(),
      type: 'commandExecution',
      status: 'completed',
      command: 'verify',
      exitCode: 0,
      aggregatedOutput: 'PROOF-' + n,
    })
    emit({ id: id(), type: 'agentMessage', phase: 'final_answer', text: 'OUTPUT-' + n })
    await c.finish(p, w, { id: turn, status: 'completed' })
    await flush()
    const issue = p.issues[0]
    assert.equal(issue.result, 'OUTPUT-' + n)
    await act('resolve', {
      id: issue.id,
      ...(n < 3 ? { revise: true, answer: 'Change ' + n } : { answer: 'Accept result' }),
    })
  }
  c = boot()
  await flush()
  const [project] = c.projects
  const events = db.history(project)
  const taskRow = project.tasks[0]
  assert.deepEqual(
    events
      .filter((e) => e.startedAttempt)
      .reverse()
      .map((e) => e.startedAttempt),
    taskRow.attempts.map((a) => a.id),
  )
  assert.equal(events.filter((e) => e.kind === 'task' && e.text.startsWith('Completed')).length, 0)
  assert.equal(taskRow.result, 'OUTPUT-3')
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  const app = await workspaceBundle({ production: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1250, height: 820 } })
  page.setDefaultTimeout(4000)
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/') return r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return r.fulfill({ status: 204 })
    if (path === '/api/action') {
      const a = r.request().postDataJSON()
      calls.push(a)
      return r.fulfill({ json: { result: await c.action(a) } })
    }
    errors.push(path)
    return r.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (snapshot) => fn({ data: JSON.stringify(snapshot) })
        window.publish(s)
      }
      close() {}
    }
  }, c.snapshot())
  await page.addStyleTag({ content: app('.css') })
  await page.addScriptTag({ content: app('.js') })
  await (await workspaceLink(page, 'Activity')).click()
  const dialog = page.getByRole('dialog')
  const startsForTask = page.locator('.records .event-row').filter({ hasText: 'Started “Check API”' })
  const row = (n) => startsForTask.filter({ hasText: 'Task run ' + n })
  const focus = dialog.locator('article[data-attempt]:focus')
  async function open(n) {
    await row(n).press('Enter')
    await focus.waitFor()
    assert.equal(await focus.getAttribute('data-attempt'), taskRow.attempts[n - 1].id)
    assert.match(await focus.innerText(), new RegExp('Linked from Activity · Run ' + n + ' · Dev'))
  }
  async function close() {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const publish = (snapshot) => page.evaluate((data) => window.publish(data), snapshot)
  for (const n of [1, 2, 3]) {
    await open(n)
    assert.match(await dialog.innerText(), /Current task result\s+OUTPUT-3/)
    await focus.getByRole('button', { name: 'View commands' }).press('Enter')
    const target = dialog.locator('[data-attempt="' + taskRow.attempts[n - 1].id + '"]')
    await target.locator('summary').filter({ hasText: 'verify' }).press('Enter')
    await target.getByText('PROOF-' + n, { exact: true }).waitFor()
    assert.equal(calls.at(-1).attempt, taskRow.attempts[n - 1].id)
    assert.equal(calls.at(-1).turn, 'turn-' + n)
    await close()
  }
  // A new profile must not inherit the evidence while the old run is open.
  await open(1)
  const changed = structuredClone(c.snapshot())
  const [copy] = changed.projects
  copy.workers[0].accountId = 'other'
  copy.tasks[0].attempts[0].accountId = 'other'
  await publish(changed)
  const unavailable = dialog.getByRole('alert').filter({ hasText: 'linked attempt is unavailable' })
  await unavailable.waitFor()
  assert.equal(await dialog.locator('[data-attempt]').count(), 0)
  await close()

  // A second claim on this native turn invalidates both starts.
  const ambiguous = structuredClone(c.snapshot())
  ambiguous.projects[0].tasks[0].attempts[1].turn = 'turn-1'
  await publish(ambiguous)
  await row(2).waitFor({ state: 'detached' })
  await row(1).waitFor({ state: 'detached' })
  await row(3).waitFor()
  await startsForTask.last().press('Enter')
  await unavailable.waitFor()
  assert.doesNotMatch(await dialog.innerText(), /OUTPUT-/)
  await close()
  assert.deepEqual(
    calls.map((a) => a.type),
    ['history', ...Array(3).fill('attemptCommands')],
  )
  assert.equal(starts, 3)
  assert.deepEqual(errors, [])
})
