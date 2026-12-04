// Production bundle and an in-memory project. The coordinator stays paused.
import assert from 'node:assert/strict'
import test from 'node:test'
import { completionEndpoints } from '../server/completion-address.mjs'
import { id } from '../server/store.mjs'
import { chatProject } from './helpers/chat-project.mjs'
import { start } from './helpers/team-project.mjs'

const settings = {
  titleContains: 'Checkout',
  note: 'Check the keyboard flow.\nReport any blocking issue.',
  defer: false,
  includeResult: true,
}

test('/connect filters a large list safely, rejects ambiguous sources and keeps the exact command address', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    const extra = Array.from({ length: 8 }, (_, i) => ({ ...ari, id: id(), name: 'Crew ' + i }))
    p.workers.push(...extra)
    const rule = (from, to, patch) => ({
      id: id(),
      from: from.id,
      to: to.id,
      fromAccount: 'default',
      toAccount: 'default',
      ...settings,
      ...patch,
    })
    p.completionRules = [
      ...extra.flatMap((a) => extra.filter((b) => b !== a).map((b) => rule(a, b))),
      rule(first, ari, { id: 'one', note: 'Private original' }),
      rule(second, ari, { id: 'two', note: 'Private replacement' }),
      rule(first, scout, { paused: true }),
      rule(first, scout),
      rule(second, scout, { fromAccount: 'wrong' }),
      rule(first, second, { titleContains: '  ' }),
      rule(second, first, { origin: null }),
      rule(first, extra[0], { id: 'shared' }),
      rule(second, extra[0], { origin: 'shared' }),
      rule(first, { id: 'old' }),
      rule(first, { id: 'text' }),
    ]
  })
  if (!app) return
  const { button, page, actions, errors, ari, scout } = app
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await input.fill('/connect Scout Park')
  await input.press('Enter')
  await button('Copy settings from…').click()
  const search = page.getByRole('searchbox', { name: 'Filter saved rules' })
  const picker = page.getByRole('combobox', { name: 'Saved direction' })
  await search.waitFor()
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  assert.equal(await picker.locator('option').count(), 51)
  await button('Next saved directions').click()
  assert.equal(await picker.locator('option').count(), 9)
  await picker.selectOption('two')
  await button('Previous saved directions').click()
  assert.equal(await picker.inputValue(), '')
  await search.fill('Morgan Ari')
  await search.press('Enter')
  assert.deepEqual(await picker.locator('option').allInnerTexts(), [
    'Choose a saved rule…',
    'Morgan · 111111 → Ari',
    'Morgan · 222222 → Ari',
  ])
  await search.fill('Morgan')
  assert.equal(await picker.locator('option').count(), 3)
  await picker.selectOption('one')
  await button('Cancel copy').click()
  const note = page.getByLabel(/Note to recipient/)
  assert.equal(await note.inputValue(), '')
  await button('Copy settings from…').click()
  await search.fill('Morgan')
  await picker.selectOption('two')
  await note.fill('Manual change')
  await page.getByText(/The rule or draft changed/).waitFor()
  assert.ok(await button('Replace edited settings').isDisabled())
  await picker.selectOption('two')
  await button('Replace edited settings').click()
  assert.equal(await note.inputValue(), 'Private replacement')
  assert.ok(
    !(await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage]).includes('Private replacement'),
    )),
  )
  assert.equal(await page.getByText('Add recipients', { exact: true }).count(), 0)
  assert.deepEqual(actions, [])
  await button('Save rule').click()
  await input.waitFor()
  assert.equal(actions.length, 1)
  const [action] = actions
  assert.equal(action.type, 'completionRule')
  assert.equal(action.expectedRule, null)
  assert.equal(action.from, ari.id)
  assert.equal(action.to, scout.id)
  assert.deepEqual(action.endpoints, completionEndpoints(ari, scout))
  assert.equal(action.note, 'Private replacement')
  assert.equal(await input.inputValue(), '')
  assert.deepEqual(errors, [])
})

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { button, click, dialog, form, map, p, page, relay } = app
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle('Feature squad', { exact: true }).click()
  await click('Preview')
  await click('Create 4 agents')
  await click('Open Map')
  await map.waitFor()
  const byName = (name) => p.workers.find((w) => w.name === name)
  const rio = byName('Rio'),
    scout = byName('Scout'),
    echo = byName('Echo')
  const publish = (s = relay.snapshot()) => page.evaluate((snapshot) => window.publish(snapshot), s)
  const note = dialog.getByLabel(/Note to recipient/)
  const report = dialog.getByLabel(/Include the final report/)
  const filter = dialog.getByLabel('Only matching task titles')
  const phrase = dialog.getByLabel('Title contains')
  const delivery = dialog.getByRole('combobox', { name: 'Delivery', exact: true })
  const copy = button('Copy settings from…', dialog)
  const undo = button('Undo', dialog)
  const picker = dialog.getByRole('combobox', { name: 'Saved direction' })
  const preview = dialog.getByRole('region', { name: 'Settings preview' })
  const marker = dialog.locator('.completion-rule[data-workspace-draft="rule"]')
  const save = (from, to, overrides = {}) =>
    relay.action({
      type: 'completionRule',
      project: p.id,
      key: id(),
      from: from.id,
      to: to.id,
      endpoints: completionEndpoints(from, to),
      expectedRule: null,
      ...settings,
      ...overrides,
    })
  async function connect() {
    await button('Connect from Rio', map).dragTo(button('Focus Scout', map))
    await click('Rule')
    await note.waitFor()
  }
  async function choose(key) {
    await copy.press('Enter')
    await picker.selectOption(key)
    await preview.waitFor()
  }
  return {
    ...app,
    save,
    publish,
    connect,
    choose,
    marker,
    note,
    filter,
    phrase,
    report,
    delivery,
    copy,
    undo,
    picker,
    preview,
    rio,
    scout,
    echo,
  }
}

test('reviewing a paused reverse direction preserves edits and applies only the four fields to a new group', async (t) => {
  const app = await setup(t)
  if (!app) return
  const {
    copy,
    connect,
    choose,
    dialog,
    picker,
    preview,
    note,
    phrase,
    report,
    delivery,
    undo,
    filter,
    scout,
    rio,
    echo,
    p,
    publish,
    save,
    page,
    button,
    click,
    actions,
    errors,
    requests,
  } = app
  await connect()
  assert.equal(await copy.count(), 0)
  await click('Cancel')
  const source = await save(scout, rio, { paused: true })
  const original = structuredClone(p.completionRules[0])
  await publish()
  await connect()
  await dialog.getByText('Add recipients', { exact: true }).click()
  await dialog.getByLabel('Also notify Echo').check()
  await note.fill('Keep this draft.')
  await filter.check()
  await phrase.fill('API')
  const submit = button('Save 2 rules', dialog)
  await choose(source)
  const summary = await preview.innerText()
  assert.match(await picker.locator('option:checked').innerText(), /Scout → Rio · Paused/)
  assert.match(summary, /Checkout/)
  assert.match(summary, /Includes the final report/)
  assert.match(summary, /As soon as possible/)
  assert.match(summary, /Check the keyboard flow/)
  assert.ok(await submit.isDisabled())
  assert.equal(await note.inputValue(), 'Keep this draft.')
  assert.equal(await phrase.inputValue(), 'API')
  assert.ok(!(await report.isChecked()))
  assert.equal(await delivery.inputValue(), 'next')
  await picker.press('Escape')
  assert.ok(await copy.evaluate((el) => el === document.activeElement))
  assert.equal(await note.inputValue(), 'Keep this draft.')
  await choose(source)
  await button('Replace edited settings', dialog).press('Enter')
  assert.equal(await note.inputValue(), settings.note)
  assert.equal(await phrase.inputValue(), 'Checkout')
  assert.ok(await report.isChecked())
  assert.equal(await delivery.inputValue(), 'now')
  await undo.press('Space')
  assert.equal(await note.inputValue(), 'Keep this draft.')
  assert.equal(await phrase.inputValue(), 'API')
  assert.ok(!(await report.isChecked()))
  assert.equal(await delivery.inputValue(), 'next')
  await page.setViewportSize({ width: 320, height: 568 })
  await choose(source)
  assert.ok(await dialog.locator('.copy-rule').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Replace edited settings', dialog).tap()
  await click('Message')
  await click('Rule')
  assert.equal(await note.inputValue(), settings.note)
  assert.match(await dialog.innerText(), /Shares final reports · May start 2 turns/)
  assert.deepEqual(actions, Array(4).fill('worker'))
  await submit.tap()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions.slice(4), ['createCompletionRules'])
  assert.deepEqual(p.completionRules[0], original)
  assert.deepEqual(
    requests[0].rules,
    [scout, echo].map((to) => ({
      expectedRule: null,
      from: rio.id,
      to: to.id,
      endpoints: completionEndpoints(rio, to),
      ...settings,
    })),
  )
  assert.ok(p.completionRules.slice(1).every((r) => !r.paused && !r.origin && r.id !== source))
  assert.equal(p.messages.length, 0)
  assert.deepEqual(errors, [])
})

test('existing settings can be restored, stale previews cannot be applied and the target owns its pause and history', async (t) => {
  const app = await setup(t)
  if (!app) return
  const {
    connect,
    choose,
    dialog,
    picker,
    preview,
    note,
    report,
    delivery,
    undo,
    filter,
    marker,
    scout,
    rio,
    echo,
    p,
    publish,
    save,
    button,
    click,
    actions,
    errors,
    relay,
  } = app
  const target = await save(rio, scout, { paused: true })
  const plain = { titleContains: null, includeResult: false, defer: true, note: '' }
  const source = await save(echo, scout, plain)
  await publish()
  await connect()
  const pause = dialog.getByLabel('Pause future updates')
  assert.equal(await marker.count(), 0)
  await choose(source)
  assert.equal(await picker.locator('option').count(), 2)
  assert.match(await preview.innerText(), /All task titles/)
  assert.match(await preview.innerText(), /No final report/)
  assert.match(await preview.innerText(), /No note/)
  const next = await save(echo, scout, { ...plain, expectedRule: source, note: 'Follow up.' })
  await publish()
  await dialog.getByText(/The rule or draft changed/).waitFor()
  assert.equal(await preview.count(), 0)
  assert.ok(await button('Apply settings', dialog).isDisabled())
  assert.equal(await note.inputValue(), settings.note)
  await picker.selectOption(next)
  await click('Apply settings')
  assert.equal(await note.inputValue(), 'Follow up.')
  assert.ok(!(await report.isChecked()) && !(await filter.isChecked()))
  assert.ok(await pause.isChecked())
  assert.equal(await delivery.inputValue(), 'next')
  assert.equal(await marker.count(), 1)
  await undo.click()
  assert.equal(await note.inputValue(), settings.note)
  assert.equal(await marker.count(), 0)
  await choose(next)
  const broken = structuredClone(relay.snapshot())
  broken.projects[0].workers.find((w) => w.id === echo.id).accountId = 'new-profile'
  await publish(broken)
  await preview.waitFor({ state: 'hidden' })
  await publish()
  assert.equal(await picker.inputValue(), '')
  assert.ok(await button('Apply settings', dialog).isDisabled())
  await picker.selectOption(next)
  await click('Apply settings')
  await note.fill('Edited after copying.')
  assert.equal(await undo.count(), 0)
  await click('Update rule')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions.slice(4), ['completionRule'])
  const changed = p.completionRules.find((r) => r.from === rio.id)
  assert.equal(changed.origin, target)
  assert.equal(changed.to, scout.id)
  assert.ok(changed.paused)
  assert.equal(changed.note, 'Edited after copying.')
  assert.ok(!changed.titleContains && !changed.includeResult && changed.defer)
  assert.equal(p.completionRules.find((r) => r.id === next).note, 'Follow up.')
  assert.deepEqual(errors, [])
})
