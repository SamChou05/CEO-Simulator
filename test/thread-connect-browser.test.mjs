// Offline production UI. Only explicit rule saves may reach the mocked coordinator.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function review(page, names, title = 'New rule') {
  await page.getByRole('heading', { name: title, exact: true }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), names)
  return page.getByRole('textbox', { name: 'Note to recipient', exact: false })
}

test('/connect opens a specific rule for review and keeps malformed commands local', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, ari, scout, actions, errors, button } = app
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const menu = page.getByRole('listbox', { name: 'Teammates' })
  await button('Thread commands').click()
  await page.getByRole('option', { name: /\/connect/ }).click()
  await menu.waitFor()
  assert.equal(await input.inputValue(), '/connect ')
  assert.equal(await menu.getByRole('option').count(), 3)
  for (const value of [
    '/connect',
    '/connect Ari',
    '/connect Old',
    '/connect Text',
    '/connect Missing',
    '/connect: Scout',
    '/connect Scout: deliver this',
    '/connect Scout Park extra',
    '/connect Scout Park\nsecond line',
    '/connect @Morgan',
  ]) {
    await input.fill(value)
    await input.press('Enter')
    assert.equal(await input.inputValue(), value)
    assert.ok(await button('Open command').isDisabled(), value)
  }
  assert.equal(await menu.getByRole('option').count(), 2)
  await input.press('ArrowUp')
  await input.press('Enter')
  await review(page, ['Ari', 'Morgan · 222222'])
  await button('Cancel').click()
  assert.equal(await input.inputValue(), '/connect @Morgan')
  await input.press('Escape')
  assert.equal(await menu.count(), 0)
  assert.ok(await button('Send').isVisible())
  assert.equal(await input.inputValue(), '/connect @Morgan')
  await page.setViewportSize({ width: 320, height: 568 })
  await input.fill('/CONNECT @Scout Park')
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await input.press('Enter')
  const note = await review(page, ['Ari', 'Scout Park'])
  assert.equal(await note.inputValue(), '')
  await note.fill('Cancel this draft')
  await button('Cancel').click()
  assert.equal(await input.inputValue(), '/CONNECT @Scout Park')
  await input.fill('/connect Scout')
  await input.press('Enter')
  await review(page, ['Ari', 'Scout Park'])
  assert.equal(await note.inputValue(), '')
  await note.fill('Review the tests')
  assert.deepEqual(actions, [])
  await button('Save rule').click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(actions.length, 1)
  const { type, from, to, expectedRule, note: text, defer } = actions[0]
  assert.deepEqual(
    { type, from, to, expectedRule, text, defer },
    {
      type: 'completionRule',
      from: ari.id,
      to: scout.id,
      expectedRule: null,
      text: 'Review the tests',
      defer: true,
    },
  )
  assert.equal(
    await page.evaluate((k) => localStorage.getItem(k), 'relay:draft:' + p.id + ':' + ari.id),
    null,
  )
  assert.deepEqual(errors, [])
})

test('/connect invalidates stale identities and rules without consuming a newer draft', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, ari, scout, actions, errors, publish, button } = app
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const menu = page.getByRole('listbox', { name: 'Teammates' })
  const selected = menu.getByRole('option', { selected: true })
  await input.fill('/connect Scout')
  await selected.waitFor()
  p.workers.push({ ...scout, id: 'other', name: 'Scout Leader' })
  await publish()
  await selected.waitFor({ state: 'hidden' })
  await input.press('Enter')
  p.workers.pop()
  await publish()
  assert.equal(await selected.count(), 0)
  await input.press('ArrowDown')
  await selected.waitFor()
  scout.accountId = 'missing'
  await publish()
  await selected.waitFor({ state: 'hidden' })
  await input.press('Enter')
  await input.fill('/connect Scout Park')
  await page.getByText('Check both agents’ accounts before connecting.').waitFor()
  assert.equal(await menu.getByRole('option').count(), 0)
  delete scout.accountId
  await publish()
  await menu.getByRole('option', { name: /Scout Park/ }).click()
  const note = await review(page, [ari.name, scout.name])
  await note.fill('Only for this pair')
  scout.threadAccountMismatch = true
  await publish()
  await page.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Save rule').isDisabled())
  assert.equal(await note.inputValue(), 'Only for this pair')
  await button('Cancel').click()
  delete scout.threadAccountMismatch
  p.completionRules = [
    {
      id: 'rule1',
      from: ari.id,
      to: scout.id,
      fromAccount: 'default',
      toAccount: 'default',
      note: 'From the existing rule',
      defer: true,
      includeResult: false,
    },
  ]
  await publish()
  await menu.getByRole('option', { name: /Scout Park/ }).click()
  await review(page, [ari.name, scout.name], 'Edit rule')
  assert.equal(await note.inputValue(), 'From the existing rule')
  p.completionRules[0].id = 'rule2'
  await publish()
  await page.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Update rule').isDisabled())
  await button('Cancel').click()
  await menu.getByRole('option', { name: /Scout Park/ }).click()
  await review(page, [ari.name, scout.name], 'Edit rule')
  await note.fill('Confirm the build')
  const key = 'relay:draft:' + p.id + ':' + ari.id
  const replacement = await page.evaluate((key) => {
    const value = localStorage.getItem(key)
    const start = value.indexOf('{')
    const draft = { ...JSON.parse(value.slice(start)), key: 'another-tab' }
    const next = value.slice(0, start) + JSON.stringify(draft)
    localStorage.setItem(key, next)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: next }))
    return next
  }, key)
  assert.deepEqual(actions, [])
  await button('Update rule').click()
  await input.waitFor()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].expectedRule, 'rule2')
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), replacement)
  assert.equal(await selected.count(), 0)
  await input.press('Enter')
  assert.equal(await menu.count(), 1)

  ari.threadAccountMismatch = true
  await publish()
  await page.getByText('Check both agents’ accounts before connecting.').waitFor()
  await input.press('Enter')
  assert.ok(await button('Open command').isDisabled())
  delete ari.threadAccountMismatch
  p.activityStale = true
  await publish()
  await page.getByText('Waiting for a fresh roster.').waitFor()
  await input.press('Enter')
  delete p.activityStale
  p.workers = [ari, scout]
  await publish()
  await input.fill('/connect ')
  assert.equal(await menu.getByRole('option').count(), 1)
  await input.press('Enter')
  assert.ok(await button('Open command').isDisabled())
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})

test('split /connect honors the source chat and a selected third peer while retaining both drafts', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'link',
      kind: 'message',
      text: 'Ready',
      from: ari.id,
      to: scout.id,
      at: 5,
      state: 'received',
    })
  })
  if (!app) return
  const { page, ari, scout, actions, errors, publish, button } = app
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const input = (name) => page.getByRole('textbox', { name: 'Message ' + name, exact: true })
  const left = input(ari.name)
  const right = input(scout.name)
  await left.fill('Keep these instructions here.')
  await right.fill('/connect Ari')
  await right.press('Enter')
  await review(page, [scout.name, ari.name])
  await button('Cancel').click()
  assert.equal(await left.inputValue(), 'Keep these instructions here.')
  assert.equal(await right.inputValue(), '/connect Ari')
  await right.fill('/connect Morgan')
  await page.getByRole('option', { name: /Morgan · 111111/ }).click()
  await review(page, [scout.name, 'Morgan · 111111'])
  await button('Cancel').click()
  assert.equal(await left.inputValue(), 'Keep these instructions here.')
  assert.equal(await right.inputValue(), '/connect Morgan')
  await left.fill('/connect Scout Park')
  await left.press('Enter')
  await review(page, [ari.name, scout.name])
  ari.accountId = 'retired'
  await publish()
  await page.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Save rule').isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
