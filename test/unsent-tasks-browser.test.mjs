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
      if (!control.expectedError?.test(err.message)) errors.push(err.message)
      return route.fulfill({ status: 400, json: { error: err.message } })
    }
  })
  const boot = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((initial) => {
      window.EventSource = class {
        set onerror(fn) {
          window.disconnect = fn
        }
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
  const publish = ({ legacy = false, held = false } = {}) =>
    page.evaluate(
      ([s, legacy, held]) => {
        if (legacy) for (const p of s.projects) for (const w of p.workers) delete w.missionVersion
        if (held) s.projects[0].storageHold = { id: 'hold', since: 1 }
        window.publish(s)
      },
      [relay.snapshot(), legacy, held],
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
    other: relay.projects[1],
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

  async function fromDecision({ page, button, field, summary }) {
    await page.getByTitle('Project brief', { exact: true }).first().click()
    await button('Create task with decision').click()
    await field('title').waitFor()
    assert.equal(await field('title').inputValue(), '')
    assert.equal(await summary.count(), 0)
  }

  async function reopenDraft({ close, open, summary, button }) {
    await close()
    await open()
    await summary.click()
    await button('Resume draft').click()
  }

  for (const resumed of [false, true]) {
    const when = resumed ? 'after resume and account change' : 'before the first goal edit'
    await t.test('losing lead authority keeps the draft read-only ' + when, async (t) => {
      const ui = await setup(t)
      const { modal, field, button, open, close, summary, actions, publish, project } = ui
      await open()
      await modal.locator('summary').filter({ hasText: 'Automatic delegation' }).click()
      const check = field('checkAfterDelegation')
      await check.check()
      if (resumed) {
        await field('title').fill('Initial draft')
        await reopenDraft(ui)
        assert.ok(await check.isChecked())
        project.workers[0].accountId = 'studio'
      }
      project.workers[0].lead = false
      await publish()
      await check.waitFor({ state: 'detached' })
      await field('title').fill('Keep this goal')
      assert.ok(await button('Assign task').isDisabled())
      await close()
      await open()
      await summary.click()
      const copy = modal.getByLabel('Saved draft text')
      assert.equal(await copy.inputValue(), 'Goal\nKeep this goal')
      assert.ok(await copy.evaluate((el) => el.readOnly))
      assert.equal(await button('Resume draft').count(), 0)
      assert.deepEqual(actions, [])
      assert.deepEqual(
        project.tasks.map((task) => task.id),
        ['prereq'],
      )
    })
  }

  await t.test('resumed pins require fresh decision and owner choices after changes', async (t) => {
    const ui = await setup(t)
    const { page, modal, field, button, actions, publish, project } = ui
    await fromDecision(ui)
    await field('title').fill('Implement the format')
    const decisions = modal.locator('summary').filter({ hasText: 'Require decisions' })
    await reopenDraft(ui)
    const assign = button('Assign task')
    assert.ok(await assign.isEnabled())
    Object.assign(project.notes[0], { text: 'Require YAML', revision: 4, history: [{ ...project.notes[0] }] })
    await publish()
    const revised = modal.getByRole('checkbox', { name: /Require YAML/ })
    await decisions.getByText('Needs review').waitFor()
    assert.ok(await assign.isDisabled())
    if (!(await revised.isVisible())) await decisions.click()
    await modal.getByRole('checkbox', { name: /Require JSON/ }).uncheck()
    await revised.check()
    assert.ok(await assign.isEnabled())
    project.workers[0].role = 'Reviewer'
    await publish()
    const owner = modal.getByRole('combobox', { name: /Assign to/ })
    await owner.locator('option').filter({ hasText: 'Reviewer' }).waitFor({ state: 'attached' })
    assert.ok(await assign.isDisabled())
    assert.deepEqual(actions, [])
    await owner.selectOption('agent-0')
    const snapshot = await page.evaluate(async () => (await fetch('/api/state')).json())
    const version = snapshot.projects[0].workers[0].missionVersion
    assert.ok(version)
    await assign.click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(actions.length, 1)
    assert.equal(actions[0].worker, 'agent-0')
    assert.equal(actions[0].expectedTaskOwner, version)
    assert.deepEqual(actions[0].decisionRefs, [{ id: 'policy', revision: 4 }])
    assert.doesNotMatch(JSON.stringify(actions[0]), /Require YAML|Require JSON|decisionPin/)
  })

  await t.test('pin recovery survives explicit reselection of a revised requirement', async (t) => {
    const ui = await setup(t)
    const { modal, field, button, open, close, summary, actions, publish, project } = ui
    await fromDecision(ui)
    await field('title').fill('Do not lose this goal')
    Object.assign(project.notes[0], { text: 'Require YAML', revision: 4, history: [{ ...project.notes[0] }] })
    await publish()
    await modal.getByRole('checkbox', { name: /Require JSON/ }).uncheck()
    await modal.getByRole('checkbox', { name: /Require YAML/ }).check()
    await close()
    await open()
    assert.equal(await summary.count(), 1)
    await summary.click()
    await button('Resume draft').click()
    assert.equal(await field('title').inputValue(), 'Do not lose this goal')
    assert.deepEqual(actions, [])
    await button('Assign task').click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(actions.length, 1)
    assert.deepEqual(actions[0].decisionRefs, [{ id: 'policy', revision: 4 }])
    assert.doesNotMatch(JSON.stringify(actions[0]), /Require YAML|Require JSON|decisionPin/)
  })

  await t.test(
    'closing a pinned draft offline preserves edits until the same project is current',
    async (t) => {
      const ui = await setup(t)
      const { page, field, button, open, close, summary, actions, publish, jump } = ui
      await fromDecision(ui)
      await field('title').fill('Pinned goal')
      await page.evaluate(() => window.disconnect())
      await page.getByText(/Lost connection to Relay/).waitFor()
      await field('context').fill('Written offline')
      await close()
      await open()
      assert.equal(await summary.count(), 0)
      await publish({ held: true })
      await page.getByText(/Lost connection to Relay/).waitFor({ state: 'hidden' })
      assert.equal(await summary.count(), 0)
      await publish()
      await close()
      await jump('Orchard')
      await open()
      assert.equal(await summary.count(), 0)
      await close()
      await jump('Garden')
      await open()
      await summary.click()
      await button('Resume draft').click()
      assert.equal(await field('title').inputValue(), 'Pinned goal')
      assert.equal(await field('context').inputValue(), 'Written offline')
      assert.deepEqual(actions, [])
      await button('Assign task').click()
      await ui.modal.waitFor({ state: 'hidden' })
      assert.deepEqual(actions[0].decisionRefs, [{ id: 'policy', revision: 3 }])
    },
  )

  await t.test('a hold cannot rebind ordinary or pinned drafts to a different owner policy', async (t) => {
    const ui = await setup(t)
    const { modal, field, button, open, close, summary, actions, publish, project } = ui
    await fromDecision(ui)
    await field('title').fill('Before hold')
    await publish({ held: true })
    await modal.getByText(/Wait for a current project snapshot/).waitFor()
    project.workers[0].lead = false
    await publish()
    await modal.getByText(/Wait for a current project snapshot/).waitFor({ state: 'hidden' })
    await close()
    await open()
    await summary.click()
    assert.equal(await button('Resume draft').count(), 0)
    await field('title').fill('Ordinary goal')
    project.workers[0].accountId = 'studio'
    await publish({ held: true })
    await ui.page.locator('[aria-label="Retry save for Garden"]').waitFor({ state: 'attached' })
    await field('context').fill('During hold')
    await close()
    await publish()
    await open()
    await summary.click()
    const texts = await modal.getByLabel('Saved draft text').evaluateAll((nodes) => nodes.map((n) => n.value))
    assert.deepEqual(texts, ['Goal\nOrdinary goal\n\nContext\nDuring hold', 'Goal\nBefore hold'])
    assert.equal(await button('Resume draft').count(), 0)
    assert.deepEqual(actions, [])
  })

  await t.test('brief pins save into ordinary New task without accepting another draft', async (t) => {
    const ui = await setup(t)
    const { modal, field, button, open, close, save, jump, summary, actions } = ui
    await save('Other draft')
    await fromDecision(ui)
    await field('title').fill('Build the formatter')
    await modal.getByRole('combobox', { name: /Assign to/ }).selectOption('agent-1')
    await field('requireCheck').check()
    await modal.getByText('Start after…', { exact: true }).click()
    await field('deps').check()
    await close()
    await fromDecision(ui)
    await close()
    await jump('Orchard')
    await open()
    assert.equal(await summary.count(), 0)
    await close()
    await jump('Garden')
    await open()
    await summary.press('Enter')
    const item = modal.getByRole('article').filter({ hasText: 'Build the formatter' })
    assert.equal(await item.count(), 1)
    assert.doesNotMatch(await item.innerText(), /Require JSON/)
    await item.getByRole('button', { name: 'Resume draft' }).press('Enter')
    assert.ok(await field('requireCheck').isChecked())
    assert.equal(await field('title').inputValue(), 'Build the formatter')
    assert.deepEqual(actions, [])
    await button('Assign task').click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(actions.length, 1)
    assert.deepEqual(actions[0].decisionRefs, [{ id: 'policy', revision: 3 }])
    assert.deepEqual(actions[0].deps, ['prereq'])
    assert.equal(actions[0].requireCheck, true)
    assert.equal(actions[0].worker, 'agent-1')
    assert.doesNotMatch(JSON.stringify(actions[0]), /Require JSON|decisionPin/)
    await open()
    await summary.click()
    assert.deepEqual(await modal.getByRole('article').locator('p').allTextContents(), ['Other draft'])
  })

  await t.test(
    'brief pin recovery excludes removed pins and blocks stale authority or versions',
    async (t) => {
      const ui = await setup(t)
      const { modal, field, button, open, close, summary, actions, publish, project } = ui
      await fromDecision(ui)
      await field('title').fill('Dropped requirement')
      await modal.getByRole('checkbox', { name: /Require JSON/ }).uncheck()
      await close()
      project.notes.push({ id: 'finding', text: 'Local evidence', at: 3 })
      await publish()
      await fromDecision(ui)
      await field('title').fill('Mixed draft')
      await button('Attach saved finding').click()
      await modal.getByRole('combobox', { name: 'Saved finding' }).selectOption('finding')
      await button('Attach full finding').click()
      await button('Remove reference').waitFor()
      await close()
      await fromDecision(ui)
      await field('title').fill('Review this goal')
      await close()
      await open()
      await summary.click()
      assert.equal(await modal.getByRole('article').count(), 1)
      await button('Resume draft').waitFor()
      const copy = modal.getByLabel('Saved draft text')
      project.workers[0].lead = false
      await publish()
      await copy.waitFor()
      assert.equal(await button('Resume draft').count(), 0)
      project.workers[0].lead = true
      await publish()
      await button('Resume draft').waitFor()
      project.notes[0].revision++
      await publish()
      await copy.waitFor()
      assert.equal(await button('Resume draft').count(), 0)
      assert.equal(await copy.inputValue(), 'Goal\nReview this goal')
      assert.equal(await field('title').inputValue(), '')
      assert.deepEqual(actions, [])
    },
  )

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

  await t.test(
    'a matching request opens the exact task and preserves newer text, even for copy-only drafts',
    async (t) => {
      const {
        open,
        close,
        button,
        field,
        summary,
        modal,
        control,
        actions,
        page,
        project,
        other,
        publish,
        jump,
      } = await setup(t, 320)
      const match = button('Open matching task')
      await open()
      await field('title').fill('Define schema') // Same title as an existing task in both projects.
      control.drop = true
      await button('Assign task').click()
      await page.getByText('Failed to fetch', { exact: true }).waitFor()
      control.drop = false
      await close()
      const [task] = project.tasks.splice(
        project.tasks.findIndex((task) => task.id === actions[0].key),
        1,
      )
      assert.equal(task.id, actions[0].key)
      other.tasks.push({ ...task, title: 'Wrong project' })
      await publish()
      await open()
      await summary.click()
      await modal.getByText(/Submission unconfirmed/).waitFor()
      assert.equal(await match.count(), 0)
      task.title = 'Updated on the server'
      project.tasks.push(task)
      await publish()
      await match.press('Enter')
      await modal.getByRole('heading', { name: task.title }).waitFor()
      await button('Back').click()
      await button('Resume draft').click()
      await field('title').fill('My later edit')
      await match.click()
      await modal.getByRole('heading', { name: task.title }).waitFor()
      await button('Back').click()
      assert.equal(await field('title').inputValue(), 'My later edit')
      await close()
      await jump('Orchard')
      await open()
      assert.equal(await summary.count(), 0)
      await close()
      await jump('Garden')
      project.workers[0].role = 'Reviewer'
      await publish()
      await open()
      await summary.click()
      const saved = modal.getByLabel('Saved draft text')
      assert.equal(await saved.inputValue(), 'Goal\nMy later edit')
      assert.equal(await button('Resume draft').count(), 0)
      await match.click()
      await modal.getByRole('heading', { name: task.title }).waitFor()
      await button('Back').click()
      assert.equal(await saved.inputValue(), 'Goal\nMy later edit')
      assert.equal(actions.length, 1)
      assert.equal(project.tasks.length, 2)
    },
  )

  await t.test('a stale or ambiguous snapshot cannot redirect a pending task link', async (t) => {
    const { open, close, button, field, summary, modal, control, actions, page, project, publish } =
      await setup(t)
    await open()
    control.drop = true
    await field('title').fill('Original request')
    await button('Assign task').click()
    await page.getByText('Failed to fetch', { exact: true }).waitFor()
    await close()
    await publish()
    await open()
    await summary.click()
    const match = button('Open matching task')
    await match.focus()
    await page.keyboard.down('Space')
    project.tasks.push({ ...project.tasks.find((task) => task.id === actions[0].key) })
    await publish()
    await match.waitFor({ state: 'detached' })
    await page.keyboard.up('Space')
    await button('Resume draft').waitFor()
    project.tasks.pop()
    await publish()
    await match.waitFor()
    await publish({ held: true })
    await summary.waitFor({ state: 'detached' })
    assert.equal(await match.count(), 0)
    await publish()
    await summary.click()
    await button('Resume draft').click()
    await field('title').fill('A distinct request')
    const failed = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/action'))
    await button('Assign task').click()
    await failed
    await close()
    await publish()
    await open()
    await summary.click()
    await modal.getByText(/Submission unconfirmed/).waitFor()
    assert.equal(actions.length, 2)
    assert.notEqual(actions[0].key, actions[1].key)
    assert.equal(project.tasks.length, 3)
    assert.equal(await match.count(), 0)
  })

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

  for (const changed of ['profile', 'lead', 'recipient']) {
    await t.test(
      'a lost response followed by a changed ' + changed + ' cannot duplicate the same work',
      async (t) => {
        const ui = await setup(t)
        const { open, button, field, modal, control, actions, page, project, publish } = ui
        const assign = button('Assign task')
        if (changed === 'profile') await fromDecision(ui)
        else await open()
        await field('title').fill('One assignment')
        if (changed !== 'profile') {
          await modal.locator('summary').filter({ hasText: 'Automatic delegation' }).click()
          await field('checkAfterDelegation').check()
          await field('delegate').check()
        }
        control.drop = true
        await assign.click()
        await page.getByText('Failed to fetch', { exact: true }).waitFor()
        control.drop = false
        const [first] = actions
        assert.equal(project.tasks.filter((task) => task.id === first.key).length, 1)
        const original = project.workers.find((w) => w.id === first.worker)
        original.role = 'Reviewer'
        if (changed === 'lead') original.lead = false
        await publish()
        const owner = modal.getByRole('combobox', { name: /Assign to/ })
        await owner.locator('option').filter({ hasText: 'Reviewer' }).waitFor({ state: 'attached' })
        assert.ok(await assign.isDisabled())
        await button('Open matching task').click()
        await modal.getByRole('heading', { name: first.title }).waitFor()
        await button('Back').click()
        assert.equal(await field('title').inputValue(), first.title)
        assert.equal(actions.length, 1)
        await owner.selectOption(changed === 'recipient' ? 'agent-1' : first.worker)
        control.expectedError = /Check Tasks/
        const response = page.waitForResponse('**/api/action')
        await assign.click()
        const reply = await response
        assert.match(actions[1].expectedTaskOwner, /^[a-f0-9]{64}$/)
        assert.notEqual(actions[1].expectedTaskOwner, first.expectedTaskOwner)
        assert.equal(actions[1].key, first.key)
        if (changed === 'profile') {
          assert.deepEqual(actions[1], { ...first, expectedTaskOwner: actions[1].expectedTaskOwner })
        } else {
          assert.equal(first.checkAfterDelegation, true)
          assert.match(first.context, /relay_delegate/)
          assert.equal(actions[1].checkAfterDelegation, undefined)
          assert.equal(actions[1].context, '')
          assert.ok(project.tasks.find((task) => task.id === first.key).checkAfterDelegation)
        }
        assert.equal(project.tasks.filter((task) => task.title === first.title).length, 1)
        assert.equal(reply.status(), 400)
        const { error } = await reply.json()
        assert.match(error, control.expectedError)
        await page.getByText(error, { exact: true }).waitFor()
      },
    )
  }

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
