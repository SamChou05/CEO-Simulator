// Real production UI with a paused, in-memory coordinator. No live provider.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.paused = true
  p.workers = ['Ari', 'Bea', 'Zed'].map((name, skin) => ({
    id: 'worker-' + skin,
    name,
    role: 'Developer',
    skin,
    chat: [],
  }))
  p.tasks.push({
    id: 'task-123',
    title: name + ' schema',
    worker: 'worker-0',
    deps: [],
    at: Date.now(),
    status: 'completed',
    result: 'Private report from /fixture/' + name,
    files: name + '.ts',
  })
  return p
}

test('reusable peer drafts keep addresses and review choices, excluding task reports and file references', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true, fonts: true })
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(project('Garden'))
  db.save(project('Stock'))
  const relay = new Coordinator(db, new EventEmitter())
  const [p, other] = relay.projects
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1360, height: 842 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const errors = []
  const actions = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (path === '/api/action') {
      const action = request.postDataJSON()
      actions.push(action)
      try {
        const result = await relay.action(action)
        return route.fulfill({ json: { result } })
      } catch (error) {
        errors.push(error.message)
        return route.fulfill({ status: 400, json: { error: error.message } })
      }
    }
    return route.fulfill({ status: 204 })
  })
  async function load() {
    await page.goto('https://relay.invalid/')
    await page.evaluate((snapshot) => {
      localStorage.setItem('relay:view', 'map')
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (next) => handler({ data: JSON.stringify(next) })
          window.publish(snapshot)
        }
        close() {}
      }
    }, relay.snapshot())
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const select = (name) => page.getByRole('combobox', { name, exact: true })
  const templates = button('Templates')
  const timing = page.getByRole('checkbox', { name: /Deliver with next assignment/ })
  const editor = field('Message Ari')
  async function handoff(project, { discard = false } = {}) {
    await page.keyboard.press('ControlOrMeta+k')
    await select('Search workspace').fill(project.name + ' schema')
    await page.getByRole('option', { name: new RegExp(project.name + ' schema') }).click()
    if (discard) {
      await page.getByText(/discard your unsaved handoff/).waitFor()
      await button('Discard and continue').click()
    }
    await button('Hand off result').click()
    await field('Result').waitFor()
  }
  async function fits() {
    assert.ok(
      await page.locator('.message-templates').evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          box.x >= 0 &&
          box.right <= innerWidth &&
          box.y >= 0 &&
          box.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
    )
  }
  const saved = (kind) =>
    page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)),
      'relay:message-templates:' + kind + ':' + p.id,
    )

  await load()
  await button('Open Ari conversation').click()
  const command = '/tell Bea: Watch the API boundary.'
  await editor.fill(command)
  await editor.press('Enter')
  await timing.check()
  await field('Relevant files').fill('secret.ts')
  await templates.press('Enter')
  await select('Message template').selectOption({ label: 'Review changes' })
  await fits()
  await button('Replace…').click()
  assert.equal(await field('Message').inputValue(), 'Watch the API boundary.')
  await button('Replace text').press('Escape')
  assert.equal(await templates.getAttribute('aria-expanded'), 'false')
  assert.ok(await templates.evaluate((e) => e === document.activeElement))
  await templates.press('Enter')
  await select('Message template').selectOption({ label: 'Review changes' })
  await button('Append').press('Enter')
  const custom = await field('Message').inputValue()
  assert.match(custom, /^Watch the API boundary\.\n\nReview the diff/)
  await templates.click()
  await button('Save draft').click()
  await field('Template name').fill('review changes')
  await field('Template name').press('Enter')
  assert.ok(await button('Save template').isDisabled())
  await field('Template name').fill('Boundary check')
  await field('Template name').dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await saved('message'), null)
  await field('Template name').press('Enter')
  await page.getByText('Template saved.').waitFor()
  assert.deepEqual(await saved('message'), [{ name: 'Boundary check', text: custom }])
  assert.deepEqual(actions, [])
  await button('Rule').click()
  await button('Message').click()
  assert.equal(await field('Message').inputValue(), custom)
  assert.equal(await field('Relevant files').inputValue(), 'secret.ts')
  assert.ok(await timing.isChecked())
  await button('Cancel').click()
  assert.equal(await editor.inputValue(), command)

  await load()
  await button('Open Ari conversation').click()
  await editor.fill('/ask Zed: One question.')
  await editor.press('Enter')
  await templates.click()
  assert.equal(await page.getByRole('option', { name: 'Boundary check' }).count(), 0)
  await select('Question template').selectOption({ label: 'QA coverage' })
  await page.evaluate((snapshot) => {
    snapshot.projects[0].workers[0].run = { key: 'another-run', turn: 'different-turn' }
    window.publish(snapshot)
  }, relay.snapshot())
  await button('Use current source').waitFor()
  await button('Replace…').click()
  await button('Replace text').click()
  assert.match(await field('Question').inputValue(), /^Which edge case/)
  assert.ok(await button('Send question').isDisabled())
  await page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  await templates.click()
  await button('Save draft').click()
  await field('Template name').fill('Coverage')
  await button('Save template').click()
  assert.deepEqual(await saved('question'), [
    { name: 'Coverage', text: await field('Question').inputValue() },
  ])
  await button('Message').click()
  await select('Message template').selectOption({ label: 'Boundary check' })
  await button('Replace…').click()
  await button('Replace text').click()
  assert.equal(await field('Message').inputValue(), custom)
  assert.equal(await select('To').inputValue(), 'worker-2')
  assert.equal(await select('From').inputValue(), 'worker-0')
  assert.ok(!(await timing.isChecked()))
  assert.equal(await field('Relevant files').inputValue(), '')
  await templates.click()
  await select('Message template').selectOption({ label: 'Boundary check' })
  await button('Delete template').click()
  await button('Confirm delete').click()
  assert.deepEqual(await saved('message'), [])
  assert.equal(await field('Message').inputValue(), custom)
  await button('Cancel').click()
  assert.deepEqual(actions, [])

  await page.setViewportSize({ width: 320, height: 568 })
  await handoff(p)
  await select('To').selectOption('worker-2')
  await timing.check()
  await templates.click()
  assert.ok(await button('Save draft').isDisabled())
  await select('Handoff template').selectOption({ label: 'Verify the fix' })
  await fits()
  await button('Use template').click()
  const remaining = await field('Remaining work').inputValue()
  assert.match(remaining, /^Repeat the original/)
  await templates.click()
  await button('Save draft').click()
  await field('Template name').fill('Check a fix')
  await fits()
  await button('Save template').click()
  assert.deepEqual(await saved('handoff'), [{ name: 'Check a fix', text: '', remaining }])
  // The template excludes the current recipient, timing and assignment.
  await handoff(other, { discard: true })
  await templates.click()
  assert.equal(await page.getByRole('option', { name: 'Check a fix' }).count(), 0)
  await handoff(p)
  await select('To').selectOption('worker-2')
  await timing.check()
  await templates.click()
  await select('Handoff template').selectOption({ label: 'Check a fix' })
  await button('Use template').click()
  assert.equal(await field('Result').inputValue(), p.tasks[0].result)
  assert.equal(await field('Relevant files').inputValue(), p.tasks[0].files)
  assert.equal(await field('Remaining work').inputValue(), remaining)
  assert.ok(await timing.isChecked())
  assert.deepEqual(actions, [])
  await button('Send handoff').click()
  await button('Dismiss delivery').waitFor()
  assert.deepEqual(
    actions.map(({ project, kind, from, to, task, defer, exactAddress }) => ({
      project,
      kind,
      from,
      to,
      task,
      defer,
      exactAddress,
    })),
    [
      {
        project: p.id,
        kind: 'handoff',
        from: 'worker-0',
        to: 'worker-2',
        task: 'task-123',
        defer: true,
        exactAddress: true,
      },
    ],
  )
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].remaining, remaining)
  assert.equal(p.messages[0].text, p.tasks[0].result)
  assert.equal(p.messages[0].createdByUser, true)
  assert.deepEqual(errors, [])
})
