import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { button, click, dialog, form, map, p, page, relay, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle('Feature squad', { exact: true }).click()
  await click('Preview')
  await click('Create 4 agents')
  await click('Open Map')
  await map.waitFor()
  const address = (name) => p.workers.find((w) => w.name === name).id
  const publish = (state = relay.snapshot()) => page.evaluate((s) => window.publish(s), state)
  const store = (groups) =>
    page.evaluate(
      ([key, rows]) => {
        localStorage.setItem(key, JSON.stringify(rows))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      ['relay:map-groups:v1:' + JSON.stringify([p.id, false]), groups],
    )
  const open = async () => {
    await button('Connect from Rio', map).dragTo(button('Focus Scout', map))
    await click('Rule')
    await dialog.getByText('Add recipients', { exact: true }).click()
  }
  const choice = (name) => dialog.getByRole('checkbox', { name: 'Also notify ' + name, exact: true })
  const picker = dialog.getByRole('combobox', { name: 'Saved Map groups' })
  const preview = dialog.getByRole('list', { name: 'Group preview' })
  return { ...app, address, publish, store, open, choice, picker, preview }
}

test('a saved Map group adds only new recipients to the reviewed rule, preserving existing rules and choices', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const {
    page,
    button,
    dialog,
    map,
    relay,
    p,
    publish,
    address,
    open,
    choice,
    picker,
    preview,
    actions,
    requests,
  } = ui
  await relay.action({ type: 'worker', project: p.id, key: 'ivy', name: 'Ivy', role: 'Designer' })
  const pair = ['Rio', 'Ivy'].map(address)
  await relay.action({
    type: 'completionRule',
    project: p.id,
    key: 'existing',
    from: pair[0],
    to: pair[1],
    endpoints: pair.map((id) => {
      const w = p.workers.find((w) => w.id === id)
      return [id, w.name, w.role, 'default']
    }),
    expectedRule: null,
    paused: true,
    note: 'Keep private',
    titleContains: 'Private',
    defer: false,
    includeResult: true,
  })
  const existing = structuredClone(p.completionRules[0])
  await publish()
  await button('Find agent', map).click()
  await button('Select agents').click()
  const search = page.getByRole('searchbox', { name: 'Search agents' })
  for (const member of ['Rio', 'Scout', 'Echo', 'Luna', 'Ivy']) {
    await search.fill(member)
    await search.press('Enter')
  }
  await button('Save group').click()
  const name = page.getByRole('textbox', { name: 'Group name' })
  await name.fill('Review team')
  await name.press('Enter')
  await button('Show group Review team').waitFor()
  await button('Close agent search').click()
  await open()
  const note = dialog.getByLabel(/Note to recipient/)
  await note.fill('Use the new checklist.')
  await choice('Luna').check()
  await picker.selectOption('Review team')
  assert.equal(await preview.getByRole('listitem').count(), 5)
  assert.equal(await preview.getByText('Selected', { exact: true }).count(), 2)
  for (const [member, status] of [
    ['Rio', 'Sender'],
    ['Ivy', 'Existing rule'],
    ['Echo', 'New'],
  ])
    assert.match(
      await preview.getByRole('listitem').filter({ hasText: member }).innerText(),
      new RegExp(status),
    )
  assert.ok(await button('Save 2 rules', dialog).isDisabled())
  await button('Cancel preview', dialog).press('Escape')
  assert.ok(await choice('Luna').isChecked())
  assert.ok(await picker.evaluate((e) => e === document.activeElement))
  await page.setViewportSize({ width: 320, height: 568 })
  await picker.selectOption('Review team')
  const add = button('Add 1 recipient', dialog)
  assert.ok(await dialog.locator('.rule-recipients').evaluate((n) => n.clientWidth >= n.scrollWidth))
  await add.tap()
  assert.equal(await note.inputValue(), 'Use the new checklist.')
  assert.ok(await choice('Echo').isChecked())
  assert.ok(await choice('Luna').isChecked())
  assert.equal(actions.length, 4)
  await button('Save 3 rules', dialog).tap()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions.slice(4), ['createCompletionRules'])
  assert.deepEqual(p.completionRules[0], existing)
  assert.deepEqual(
    p.completionRules.slice(1).map((r) => r.to),
    ['Scout', 'Luna', 'Echo'].map(address),
  )
  for (const row of requests[0].rules) {
    assert.equal(row.expectedRule, null)
    assert.equal(row.from, pair[0])
    assert.equal(row.note, 'Use the new checklist.')
    assert.ok(row.defer && !row.includeResult)
  }
})

test('a saved group cannot add a partial selection or silently substitute a changed recipient', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { relay, button, dialog, address, open, store, publish, choice, picker, preview, actions } = ui
  const group = { name: 'Frontend', ids: ['Luna', 'Echo'].map(address) }
  await open()
  assert.equal(await picker.count(), 0)
  await store([{ ...group, ids: group.ids.concat('unknown') }])
  await picker.selectOption(group.name)
  await preview.getByText('Missing agent').waitFor()
  assert.equal(await button('Add 2 recipients', dialog).count(), 0)
  assert.ok(await button('Save rule', dialog).isDisabled())
  await store([group])
  await dialog.getByText(/group or its members changed/).waitFor()
  await picker.selectOption(group.name)
  const state = structuredClone(relay.snapshot())
  const worker = state.projects[0].workers.find((w) => w.name === 'Echo')
  worker.accountId = 'other'
  await publish(state)
  await dialog.getByText(/group or its members changed/).waitFor()
  await picker.selectOption(group.name)
  await preview.getByText('Check account').waitFor()
  await button('Cancel preview').click()
  assert.ok(!(await choice('Luna').isChecked()))
  await publish()
  await choice('Echo').waitFor()
  await picker.selectOption(group.name)
  await button('Add 2 recipients').press('Enter')
  await publish(state)
  await dialog.getByText('Recipient changed').waitFor()
  await publish()
  await dialog.getByText('Recipient changed').waitFor()
  assert.ok(await button('Save 3 rules', dialog).isDisabled())
  await choice('Echo').uncheck()
  assert.ok(await choice('Luna').isChecked())
  assert.ok(await button('Save 2 rules', dialog).isEnabled())
  assert.equal(actions.length, 4)
})

test('rule group preview explains unavailable members and respects the 100-agent batch limit', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { relay, dialog, address, open, store, publish, picker, preview, choice, actions } = ui
  await open()
  const state = structuredClone(relay.snapshot())
  const additions = Array.from({ length: 98 }, (_, i) => ({
    id: 'worker-' + i,
    name: 'Teammate ' + i,
    role: 'Tester',
    skin: 1,
    chat: [],
  }))
  const invalid = [
    { id: 'archived', archived: true },
    { id: 'other', provider: 'claude' },
    { id: 'held', accountId: 'held' },
    { id: 'duplicate' },
    { id: 'duplicate', archived: true },
  ]
  state.accounts = [
    { id: 'default', name: 'Default', provider: 'codex', models: [] },
    { id: 'held', name: 'Held', provider: 'codex', models: [], accountChanged: true },
  ]
  state.projects[0].workers.push(
    ...additions,
    ...invalid.map((row, i) => ({ ...additions[i], name: 'Member ' + i, ...row })),
  )
  await publish(state)
  await dialog.getByLabel('Find more recipients').waitFor()
  await store([
    { name: 'Mixed', ids: [address('Luna'), 'archived', 'held', 'other', 'duplicate'] },
    { name: 'Repeated', ids: [address('Luna'), address('Luna')] },
    { name: 'All testers', ids: additions.map((w) => w.id) },
  ])
  await picker.selectOption('Mixed')
  for (const issue of ['Archived', 'Claude text only', 'Check account', 'Duplicate ID'])
    assert.ok(await preview.getByText(issue, { exact: true }).isVisible())
  assert.equal(await dialog.getByRole('button', { name: /^Add \d+ recipients?/ }).count(), 0)
  await picker.selectOption('Repeated')
  await dialog.getByText(/missing or repeated IDs/).waitFor()
  await picker.selectOption('All testers')
  await dialog.getByRole('button', { name: 'Add 98 recipients' }).waitFor()
  await dialog.getByRole('button', { name: 'Cancel preview' }).click()
  await choice('Luna').check()
  await picker.selectOption('All testers')
  await dialog.getByText(/at most 99 recipients/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /^Add \d+ recipients?/ }).count(), 0)
  assert.equal(actions.length, 4)
})
