import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

// Each open form has its own draft. Both tabs edit the same persisted agent.
async function tab(t, relay) {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  t.after(() => assert.deepEqual(errors, []))
  const project = relay.projects[0].id
  await page.exposeFunction('dispatch', ({ type, data }) =>
    relay.action({ ...data, type, project, key: id() }),
  )
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-worker'
    window.calls = []
    window.events = {
      push(event) {
        window.calls.push(event)
        if (event.type) return window.dispatch(event)
      },
    }
  })
  const show = () =>
    page.evaluate((args) => window.show(args), [relay.snapshot().projects[0], { kind: 'worker', id: 'dev' }])
  await show()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const save = button('Save changes')
  const calls = () => page.evaluate(() => window.calls)
  async function submit(revision) {
    await save.click()
    await page.waitForFunction(() => window.calls.some((v) => v.kind === 'thread'))
    const [request, opened] = await calls()
    assert.equal(request.type, 'editWorker')
    assert.equal(request.data.expectedProfileRevision, revision)
    assert.equal(opened.id, 'dev')
  }
  return {
    page,
    show,
    submit,
    save,
    button,
    calls,
    name: page.getByLabel('Agent name'),
    role: page.getByRole('textbox', { name: 'Role or purpose' }),
    instructions: page.getByLabel('Custom instructions', { exact: true }),
  }
}

function fixture(t, profile = {}, demo = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Docs', '/fixture', 'main')
  seed.workers.push({
    id: 'dev',
    name: 'Uma',
    role: 'Developer',
    skin: 1,
    instructions: 'Check links',
    chat: [],
    ...profile,
  })
  seed.demo = demo
  db.save(seed)
  const relay = new Coordinator(db, new EventEmitter())
  const saved = () => db.load()[0].workers[0]
  const act = (type, data) => relay.action({ project: seed.id, type, key: id(), ...data })
  return { relay, saved, act }
}

test('two agent editors must review newer saved fields without losing an unrelated local edit', async (t) => {
  const { relay, saved } = fixture(t)
  const a = await tab(t, relay)
  if (!a) return
  const b = await tab(t, relay)
  await b.page.setViewportSize({ width: 320, height: 568 })
  await b.page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await b.role.fill('Writer')
  await a.name.fill('Sam')
  await a.page
    .locator('summary')
    .filter({ hasText: /Model, reasoning/ })
    .click()
  await a.instructions.fill('Check links and examples')
  await a.submit(0)
  const first = saved()
  assert.equal(first.name, 'Sam')
  assert.equal(first.instructions, 'Check links and examples')

  await b.show()
  const alert = b.page.getByRole('alert').filter({ hasText: /Agent profile changed/ })
  await alert.waitFor()
  assert.ok(await b.save.isDisabled())
  assert.equal(await b.role.inputValue(), 'Writer')
  assert.ok(
    await b.role.evaluate(
      (el) =>
        document.activeElement === el &&
        el.getBoundingClientRect().bottom <= document.querySelector('.rd-foot').getBoundingClientRect().top,
    ),
  )
  for (const area of ['.rd-body', '.rd-foot']) {
    assert.ok(await b.page.locator(area).evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await b.role.press('Enter')
  // Also exercise the submit handler independently of the disabled button.
  await b.role.evaluate((field) => field.form.requestSubmit())
  assert.deepEqual(await b.calls(), [])

  const focused = (el) => document.activeElement !== document.body && document.activeElement.contains(el)
  await b.button('Review changes').press('Enter')
  assert.ok(await alert.evaluate(focused))
  await b.button('Use saved changes').press('Enter')
  await alert.waitFor({ state: 'hidden' })
  const notice = b.page.getByRole('status').filter({ hasText: /Draft updated/ })
  assert.ok(await notice.evaluate(focused))
  assert.equal(await b.name.inputValue(), first.name)
  assert.equal(await b.instructions.inputValue(), first.instructions)
  assert.equal(await b.role.inputValue(), 'Writer')
  assert.ok(await b.save.isEnabled())
  assert.deepEqual(await b.calls(), [])
  assert.deepEqual(saved(), first)

  await b.role.fill('Technical writer')
  await b.submit(1)
  assert.deepEqual(saved(), { ...first, role: 'Technical writer', profileRevision: 2 })
})

test('overlapping edits need fresh field choices and cannot silently transfer leadership', async (t) => {
  const { relay, saved, act } = fixture(t, { model: 'First', effort: 'low' })
  relay.client.models = [{ id: 'Second', efforts: ['high'] }]
  const f = await tab(t, relay)
  if (!f) return
  const { page, button, role, save } = f
  await role.fill('Editor')
  await page.getByLabel('Team lead').check()
  await page.locator('.rd-agent-options summary').click()
  await f.instructions.fill('Check my notes')
  await page.getByLabel('Model', { exact: true }).selectOption('')
  const update = async (instructions) => {
    await act('editWorker', {
      id: 'dev',
      name: 'Uma',
      role: 'Reviewer',
      model: 'Second',
      effort: 'high',
      instructions,
      skin: 2,
      receiveDelegation: false,
    })
    await f.show()
  }
  await update('Check links carefully')
  const choice = (field, option) =>
    page.getByRole('radiogroup', { name: field }).getByRole('radio', { name: option })
  const mine = choice('Role or purpose', 'Keep mine')
  const theirs = choice('Custom instructions', 'Use saved')
  const model = choice('Model and reasoning effort', 'Use saved')
  const apply = button('Apply choices')
  await mine.check()
  await theirs.check()
  assert.ok(await apply.isDisabled())
  await model.check()
  assert.ok(await apply.isEnabled())
  await role.fill('Editor in chief')
  assert.ok(await apply.isDisabled())
  assert.ok(await theirs.isChecked())
  await mine.press('Space')

  const replacement = await act('worker', { name: 'Eve', role: 'Owner', lead: true })
  await update('Check links and redirects')
  assert.ok(!(await mine.isChecked()) && !(await theirs.isChecked()))
  assert.ok(await apply.isDisabled())
  await mine.check()
  await theirs.check()
  await model.check()
  await apply.click()
  assert.equal(await role.inputValue(), 'Editor in chief')
  assert.equal(await f.instructions.inputValue(), 'Check links and redirects')
  assert.equal(await button('Appearance 3').getAttribute('aria-pressed'), 'true')
  assert.ok(!(await page.getByLabel('Receive assignments from lead').isChecked()))
  assert.ok(await save.isDisabled())
  await button('Confirm lead selection').click()
  assert.deepEqual(await f.calls(), [])
  await f.submit(2)
  const [request] = await f.calls()
  assert.equal(request.data.expectedLeadId, replacement)
  assert.equal(saved().lead, true)
  assert.equal(saved().receiveDelegation, false)
  assert.equal(saved().model, 'Second')
  assert.equal(saved().effort, 'high')
  assert.equal(saved().role, 'Editor in chief')
  assert.equal(saved().instructions, 'Check links and redirects')
})

test('a stale submission before the snapshot fails safely and an archive cancels pending confirmation', async (t) => {
  const { relay, saved, act } = fixture(t)
  const f = await tab(t, relay)
  if (!f) return
  await f.role.fill('Writer')
  await act('editWorker', { id: 'dev', name: 'New', role: 'Developer', expectedProfileRevision: 0 })
  const prior = saved()
  await f.save.click()
  await f.page.waitForFunction(
    () => window.calls.length && !document.querySelector('button[type=submit]').disabled,
  )
  const calls = await f.calls()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].data.expectedProfileRevision, 0)
  assert.deepEqual(saved(), prior)
  await f.show()
  await f.button('Use saved changes').click()
  assert.equal(await f.role.inputValue(), 'Writer')
  await f.button('Archive thread').click()
  await f.button('Archive').waitFor()
  await act('archive', { id: 'dev' })
  await f.show()
  assert.ok(await f.save.isDisabled())
  await act('restore', { id: 'dev' })
  await f.show()
  assert.ok(await f.button('Archive').isHidden())
  assert.ok(await f.button('Archive thread').isVisible())
  assert.equal(await f.role.inputValue(), 'Writer')
  assert.deepEqual(await f.calls(), calls)
})

test('editing a name preserves unavailable settings and a multiline role from the saved profile', async (t) => {
  const profile = { role: 'Documentation\nRelease notes', model: 'Earlier model', effort: 'low' }
  const { relay, saved } = fixture(t, profile, true)
  const f = await tab(t, relay)
  if (!f) return
  await f.name.fill('Uma B')
  await f.submit(0)
  const row = saved()
  for (const [key, expected] of Object.entries(profile)) assert.equal(row[key], expected)
})
