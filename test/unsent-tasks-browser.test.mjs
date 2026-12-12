import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

async function fixture(t, browser, output, width = 1260) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  for (const name of ['Garden', 'Orchard']) {
    const p = makeProject(name, '/fixture/' + name, 'main')
    p.paused = true
    p.workers = ['June', 'Vega'].map((name, skin) => ({
      id: 'agent-' + skin,
      name,
      skin,
      role: 'Developer',
      lead: !skin,
      chat: [],
    }))
    p.tasks.push({
      id: 'prereq',
      worker: 'agent-1',
      title: 'Define schema',
      at: 1,
      status: 'queued',
      deps: [],
    })
    p.notes.push({ id: 'policy', text: 'Require JSON', decision: true, at: 2, revision: 3 })
    store.save(p)
  }
  const relay = new Coordinator(store, Object.assign(new EventEmitter(), { online: true, signedIn: true }))
  const page = await browser.newPage({
    offline: true,
    viewport: { width, height: width === 320 ? 568 : 780 },
  })
  page.setDefaultTimeout(6000)
  const control = {},
    actions = [],
    errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  t.after(async () => {
    control.hold?.resolve()
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && req.postDataJSON()
    if (action.type !== 'task' && action.type !== 'editTask') {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    try {
      const result = await relay.action(action)
      if (control.hold) await control.hold.promise
      if (control.drop) return route.abort()
      return route.fulfill({ json: { result } })
    } catch (err) {
      errors.push(err.message)
      return route.fulfill({ status: 400, json: { error: err.message } })
    }
  })
  const boot = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((initial) => {
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (s) => fn({ data: JSON.stringify(s) })
          window.publish(initial)
        }
        close() {}
      }
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text) => (window.copied = text) },
      })
    }, relay.snapshot())
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
  }
  await boot()
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const field = (name) => modal.locator('[name=' + name + ']')
  const open = async (shortcut = false) => {
    if (shortcut) await page.keyboard.press('ControlOrMeta+Shift+k')
    else await page.locator('header').getByTitle('New task').click()
    await field('title').waitFor()
  }
  const jump = async (name) => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(name)
    await page
      .getByRole('option', { name: new RegExp(name) })
      .first()
      .click()
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  const close = async () => {
    await button('Close').click()
    await modal.waitFor({ state: 'hidden' })
  }
  const summary = modal.locator('summary').filter({ hasText: 'Unsent tasks' })
  const save = async (title) => {
    await open()
    await field('title').fill(title)
    await close()
  }
  const publish = ({ legacy = false } = {}) =>
    page.evaluate(
      ([s, legacy]) => {
        if (legacy) for (const p of s.projects) for (const w of p.workers) delete w.missionVersion
        window.publish(s)
      },
      [relay.snapshot(), legacy],
    )
  return {
    page,
    modal,
    button,
    field,
    open,
    close,
    summary,
    actions,
    control,
    boot,
    jump,
    save,
    publish,
    project: relay.projects[0],
  }
}

test('unsent tasks in the workspace', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (err) {
    if (!err.message.includes("Executable doesn't exist")) throw err
    return t.skip('Install Playwright Chromium for unsent tasks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const setup = (t, width) => fixture(t, browser, output, width)

  await t.test(
    'project switching, keyboard restore, policy and pins survive without automatic submission',
    async (t) => {
      const { open, field, summary, modal, jump, actions, button, close, project } = await setup(t, 320)
      await open(true)
      assert.equal(await summary.count(), 0)
      await field('title').fill('Implement API')
      await field('context').fill('Use the agreed schema')
      await field('expected').fill('Passing contract tests')
      await field('files').fill('client.ts')
      await field('review').check()
      await field('requireCheck').check()
      await modal.locator('summary').filter({ hasText: 'Automatic delegation' }).click()
      await modal.getByLabel('Delegation rules').selectOption('shortlist')
      await modal.getByRole('checkbox', { name: /Vega/ }).check()
      await modal.getByLabel('Subtask limit').fill('3')
      await field('delegate').check()
      await modal.getByText('Require decisions', { exact: true }).click()
      await modal.getByRole('checkbox', { name: /Require JSON/ }).check()
      await modal.getByText('Start after…', { exact: true }).click()
      await field('deps').check()
      await modal.getByRole('radio', { name: 'Code present' }).check()
      await jump('Orchard')
      await open()
      assert.equal(await summary.count(), 0)
      await close()
      await jump('Garden')
      await open()
      assert.equal(await field('title').inputValue(), '')
      await summary.waitFor()
      assert.ok(await button('Resume draft').isHidden())
      await summary.press('Enter')
      await modal.getByText('June', { exact: true }).waitFor()
      await modal.getByText('1 dependency · 1 decision').waitFor()
      await modal.getByText('Implement API', { exact: true }).waitFor()
      assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
      await button('Resume draft').press('Enter')
      assert.deepEqual(actions, [])
      assert.equal(await field('title').inputValue(), 'Implement API')
      assert.equal(await field('context').inputValue(), 'Use the agreed schema')
      assert.equal(await field('files').inputValue(), 'client.ts')
      assert.equal(await field('expected').inputValue(), 'Passing contract tests')
      assert.ok(await field('title').evaluate((el) => el === document.activeElement))
      for (const name of ['review', 'requireCheck', 'delegate', 'deps'])
        assert.ok(await field(name).isChecked())
      await button('Assign task').click()
      await modal.waitFor({ state: 'hidden' })
      assert.equal(actions.length, 1)
      const [action] = actions
      assert.equal(action.project, project.id)
      assert.equal(action.worker, 'agent-0')
      assert.deepEqual(action.codeDeps, ['prereq'])
      assert.deepEqual(action.decisionRefs, [{ id: 'policy', revision: 3 }])
      assert.deepEqual(action.delegation, { mode: 'shortlist', recipients: ['agent-1'], limit: 3 })
      assert.equal(action.expectedDelegates.length, 1)
      await open()
      assert.equal(await summary.count(), 0)
    },
  )

  await t.test(
    'changed agents and decisions offer read-only copy, while confirmed discard affects one draft',
    async (t) => {
      const { open, modal, summary, button, field, close, save, actions, project, publish, page } =
        await setup(t, 390)
      await save('Separate draft')
      await open()
      await modal.getByRole('combobox', { name: /Assign to/ }).selectOption('agent-1')
      await field('title').fill('Secret goal')
      await field('context').fill('Local guidance')
      await field('files').fill('web.ts')
      await field('expected').fill('Documentation')
      assert.equal(await summary.count(), 0)
      await modal.getByText('Require decisions', { exact: true }).click()
      await modal.getByRole('checkbox', { name: /Require JSON/ }).check()
      await close()
      await open()
      await summary.click()
      const item = modal.getByRole('article').filter({ hasText: 'Secret goal' })
      await item.getByText('Vega', { exact: true }).waitFor()
      await item.getByRole('button', { name: 'Resume draft' }).focus()
      await page.keyboard.down('Space')
      project.notes[0].revision++
      await publish()
      const copy = item.getByLabel('Saved draft text')
      await copy.waitFor()
      await page.keyboard.up('Space')
      assert.ok(await copy.evaluate((el) => el.readOnly))
      assert.equal(await item.getByRole('button', { name: 'Resume draft' }).count(), 0)
      await item.getByRole('button', { name: 'Copy draft text' }).click()
      await item.getByText('Copied', { exact: true }).waitFor()
      assert.match(
        await page.evaluate(() => window.copied),
        /Secret goal[\s\S]*Local guidance[\s\S]*Documentation[\s\S]*web.ts/,
      )
      assert.equal(await field('title').inputValue(), '')
      await item.getByRole('button', { name: 'Discard draft' }).click()
      await button('Keep draft').click()
      await item.getByRole('button', { name: 'Discard draft' }).click()
      await button('Confirm discard').click()
      assert.equal(await item.count(), 0)
      project.workers[0].role = 'Changed developer'
      await publish()
      await modal.getByLabel('Saved draft text').waitFor()
      assert.equal(await button('Resume draft').count(), 0)
      assert.deepEqual(actions, [])
    },
  )

  await t.test(
    'a saved draft cannot follow the same worker ID to another account without a profile version',
    async (t) => {
      const { save, open, summary, modal, project, publish, button, field, actions } = await setup(t, 320)
      await publish({ legacy: true })
      await save('Private release notes')
      project.workers[0].accountId = 'default'
      await publish({ legacy: true })
      await open()
      await summary.click()
      await button('Resume draft').waitFor()
      project.workers[0].accountId = 'studio'
      await publish({ legacy: true })
      const copy = modal.getByLabel('Saved draft text')
      await copy.waitFor()
      assert.match(await copy.inputValue(), /Private release notes/)
      assert.equal(await button('Resume draft').count(), 0)
      assert.equal(await field('title').inputValue(), '')
      assert.deepEqual(actions, [])
    },
  )

  await t.test(
    'thread drafts restore the selected recipient, and Escape leaves the right control',
    async (t) => {
      const { page, button, summary, field, open, modal, actions } = await setup(t)
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByRole('combobox', { name: 'Search workspace' }).fill('Vega Garden')
      await page.getByRole('option', { name: /Vega/ }).first().click()
      await button('New task').click()
      await field('title').fill('Assigned to Vega')
      await button('Back').click()
      await button('Close').click()
      await open()
      const owner = modal.getByRole('combobox', { name: /Assign to/ })
      assert.equal(await owner.inputValue(), 'agent-0')
      await summary.click()
      await button('Discard draft').press('Enter')
      await page.keyboard.press('Escape')
      await button('Resume draft').waitFor()
      await page.keyboard.press('Escape')
      await button('Resume draft').waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'hidden' })
      await open()
      await summary.click()
      await button('Resume draft').click()
      assert.equal(await owner.inputValue(), 'agent-1')
      assert.deepEqual(actions, [])
    },
  )

  await t.test('a lost response reuses the request key and never schedules a second copy', async (t) => {
    const { open, close, button, field, summary, modal, control, actions, page, project } = await setup(t)
    await open()
    await field('title').fill('One assignment')
    control.drop = true
    await button('Assign task').click()
    await page.getByText('Failed to fetch', { exact: true }).waitFor()
    control.drop = false
    await close()
    await open()
    await summary.click()
    await modal.getByText(/Submission unconfirmed/).waitFor()
    await button('Resume draft').click()
    assert.equal(actions.length, 1)
    await button('Assign task').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(actions[1], actions[0])
    assert.equal(project.tasks.filter((task) => task.title === 'One assignment').length, 1)
    await open()
    assert.equal(await summary.count(), 0)
  })

  await t.test(
    'a late receipt retires only the submitted version after the draft was reopened and edited',
    async (t) => {
      const { page, open, close, button, field, summary, control, actions, modal } = await setup(t)
      await open()
      await field('title').fill('First submission')
      control.hold = Promise.withResolvers()
      await button('Assign task').click()
      await modal.getByText('Saving…', { exact: true }).waitFor()
      await close()
      await open()
      await summary.click()
      await button('Resume draft').click()
      await field('title').fill('New edit')
      await close()
      const refreshed = page.waitForResponse('**/api/state')
      control.hold.resolve()
      await refreshed
      await open()
      await summary.click()
      await modal.getByText('New edit', { exact: true }).waitFor()
      await button('Resume draft').click()
      await button('Assign task').click()
      await modal.waitFor({ state: 'hidden' })
      assert.equal(actions.length, 2)
      assert.notEqual(actions[0].key, actions[1].key)
      assert.equal(actions[1].title, 'New edit')
    },
  )

  await t.test('identical assignees stay distinguishable through resume, creation and editing', async (t) => {
    const { open, field, summary, modal, actions, button, close, project, publish, page } = await setup(
      t,
      320,
    )
    for (const worker of project.workers)
      Object.assign(worker, { name: 'Ari', branch: 'main', role: 'Engineer', lead: false })
    await publish()
    await open()
    const owner = modal.getByRole('combobox', { name: /Assign to/ })
    const labels = ['Ari · Engineer · agent-0 · main', 'Ari · Engineer · agent-1 · main']
    assert.deepEqual(await owner.locator('option').allTextContents(), labels)
    await owner.selectOption({ label: labels[1] })
    await field('title').fill('Check duplicate names')
    await close()
    await open()
    await summary.click()
    await modal.getByText('Ari · agent-1', { exact: true }).waitFor()
    await button('Resume draft').click()
    assert.equal(await owner.locator('option:checked').textContent(), labels[1])
    await button('Assign task').click()
    await modal.waitFor({ state: 'hidden' })
    const assigned = () => project.tasks.find((t) => t.title === 'Check duplicate names')
    assert.equal(assigned().worker, 'agent-1')
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill('Check duplicate names')
    await page
      .getByRole('option', { name: /Check duplicate names/ })
      .first()
      .click()
    await button('Edit').click()
    assert.equal(await owner.locator('option:checked').textContent(), labels[1])
    await owner.selectOption({ label: labels[0] })
    await button('Save changes').click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(assigned().worker, 'agent-0')
    assert.deepEqual(
      actions.map(({ type, worker }) => [type, worker]),
      [
        ['task', 'agent-1'],
        ['editTask', 'agent-0'],
      ],
    )
  })

  await t.test('the eight most recent drafts stay in memory and clear on reload', async (t) => {
    const { save, open, summary, modal, boot } = await setup(t)
    for (let i = 1; i <= 9; i++) await save('Prompt ' + i)
    await open()
    await summary.click()
    const goals = await modal.getByRole('article').locator('p').allTextContents()
    assert.deepEqual(
      goals,
      Array.from({ length: 8 }, (_, i) => 'Prompt ' + (9 - i)),
    )
    await boot()
    await open()
    assert.equal(await summary.count(), 0)
  })
})
