import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function thread(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade drawer panel-thread'
    // The workspace closes the current drawer on an unhandled Escape.
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) window.events.push('close')
    })
  })
  const project = makeProject('Garden', '/fixture/garden', 'main')
  const goal = { text: 'Keep the API compatible', revision: 3, at: 1 }
  const run = { key: 'attempt', turn: 'turn', task: 'current', settings: {}, goal }
  const worker = { id: 'a', name: 'Ari', role: 'Engineer', skin: 1, chat: [], goal, run }
  project.workers.push(worker, { id: 'b', name: 'June', role: 'QA', skin: 2, chat: [] })
  project.tasks.push(
    { id: 'current', worker: 'a', title: 'Build API', status: 'working', deps: [], at: 1 },
    { id: 'next', worker: 'a', title: 'Write documentation', status: 'queued', deps: [], at: 2 },
  )
  project.events.push({ id: 'log', worker: 'a', text: 'Running unit tests', kind: 'command', at: 3 })
  const publish = () => page.evaluate((p) => window.show([p, { kind: 'thread', id: 'a' }]), project)
  await publish()
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const menu = page.getByRole('listbox', { name: 'Thread commands' })
  const input = page.getByLabel('Message Ari')
  const enter = async (text) => {
    await input.fill(text)
    await input.press('Enter')
  }
  return { page, button, menu, input, enter, events, worker, publish }
}

test('thread commands navigate locally by keyboard and pointer in a narrow drawer', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, button, menu, input, enter, events } = ui
  await button('Thread commands').click()
  await menu.waitFor()
  assert.equal(await input.inputValue(), '/')
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  const option = (cmd) => menu.getByRole('option').filter({ hasText: cmd })
  for (const cmd of ['/goal', '/task', '/message', '/queue', '/activity', '/brief', '/usage', '/profile'])
    assert.equal(await option(cmd).count(), 1, cmd)
  assert.ok(
    await menu.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
  const open = button('Open command')
  assert.match(await open.getAttribute('title'), /Open command/)
  assert.match(await open.getAttribute('aria-description'), /without sending/)
  const selected = menu.getByRole('option', { selected: true })
  const first = await selected.innerText()
  await page.keyboard.press('ArrowDown')
  assert.notEqual(await selected.innerText(), first)
  await page.keyboard.press('ArrowUp')
  assert.equal(await selected.innerText(), first)
  await page.keyboard.press('ArrowUp')
  assert.match(await selected.innerText(), /\/profile/)
  assert.ok(
    await selected.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }),
  )
  assert.deepEqual(await events(), [])
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'worker', id: 'a' }])
  await page.keyboard.type('/task')
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', worker: 'a' }])
  for (const [cmd, panel] of [
    ['/message', { kind: 'message', worker: 'a' }],
    ['/brief', { kind: 'brief' }],
    ['/usage', { kind: 'usage' }],
  ]) {
    await input.fill('/')
    await option(cmd).click()
    assert.deepEqual(await events(), [panel])
    assert.equal(await input.inputValue(), '')
  }
  await enter('/queue')
  assert.equal(await button('Tasks').getAttribute('aria-pressed'), 'true')
  await button('Write documentation').waitFor()
  await enter('/activity')
  assert.equal(await button('Activity').getAttribute('aria-pressed'), 'true')
  await page.getByText('Running unit tests', { exact: true }).waitFor()
  assert.deepEqual(await events(), [])
})

test('a goal command protects existing edits and saves only on explicit confirmation', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, button, input, enter, events, worker } = ui
  const editor = page.getByLabel('Agent goal', { exact: true })
  await enter('/goal')
  assert.equal(await editor.inputValue(), worker.goal.text)
  await editor.fill('Unsaved edits')
  await enter('/goal Other')
  assert.equal(await editor.inputValue(), 'Unsaved edits')
  assert.ok(await editor.evaluate((el) => el === document.activeElement))
  assert.equal(await input.inputValue(), '/goal Other')
  await editor.press('Escape')
  const oversized = 'x'.repeat(2001)
  await enter('/goal ' + oversized)
  assert.equal(await editor.inputValue(), oversized)
  assert.ok(await button('Save goal').isDisabled())
  await page.getByRole('alert').filter({ hasText: /2000/ }).waitFor()
  await editor.press('Escape')
  const text = 'Write tests\nCover retries'
  await enter('/goal ' + text)
  assert.equal(await editor.inputValue(), text)
  assert.equal(await input.inputValue(), '')
  assert.deepEqual(await events(), [])
  await button('Save goal').click()
  assert.deepEqual(await events(), [{ type: 'workerGoal', data: { worker: 'a', text, expectedRevision: 3 } }])
})

test('Escape preserves a literal command and a stale turn can only use local commands', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { input, menu, button, events, worker, publish } = ui
  const literal = '/goal Write tests'
  await input.fill(literal)
  await menu.waitFor()
  await input.press('Escape')
  assert.equal(await menu.count(), 0)
  assert.equal(await input.inputValue(), literal)
  assert.deepEqual(await events(), [])
  await input.press('Enter')
  const [sent, ...extra] = await events()
  assert.deepEqual(extra, [])
  assert.equal(sent.type, 'chat')
  assert.equal(sent.data.expectedTurnId, 'turn')
  assert.equal(sent.data.text, literal)
  await input.fill('/queue')
  worker.run = { ...worker.run, key: 'attempt-2', turn: 'turn-2' }
  await publish()
  await input.press('Enter')
  assert.equal(await button('Tasks').getAttribute('aria-pressed'), 'true')
  await input.fill(literal)
  worker.run = { ...worker.run, key: 'attempt-3', turn: 'turn-3' }
  await publish()
  await input.press('Escape')
  await input.press('Enter')
  assert.equal(await input.inputValue(), literal)
  assert.deepEqual(await events(), [])
  await button('Queue last').click()
  for (const text of ['/task/cache/file.ts', '/unknown check this path', 'Explain /goal']) {
    await input.fill(text)
    assert.equal(await menu.count(), 0)
    await input.press('Enter')
    const actions = await events()
    assert.deepEqual(
      actions.map(({ type, data }) => [type, data.worker, data.title, data.next]),
      [['task', 'a', text, undefined]],
    )
  }
})
