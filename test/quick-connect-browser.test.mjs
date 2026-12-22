// Offline production UI with scripted project updates and a recording coordinator.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const palette = (page) => page.getByRole('dialog', { name: 'Connect agents' })
const input = (page, name) => page.getByRole('combobox', { name })
const start = async (page) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: 'Connect agents', exact: true }).click()
  await input(page, 'Choose sender').waitFor()
}
test('keyboard search connects exact namesakes without consuming an open chat draft or saving on review', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, ari, second, actions, errors, button } = app
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Unrelated work in progress')
  await draft.press('Control+k')
  const query = input(page, 'Search workspace')
  await query.fill('connect')
  await query.press('Enter')
  const sender = input(page, 'Choose sender')
  await sender.waitFor()
  const choices = palette(page).getByRole('option')
  assert.equal(await choices.count(), 4)
  await sender.fill('Engineer')
  await sender.press('Enter')
  const to = input(page, 'Choose recipient')
  await to.waitFor()
  assert.ok(await to.evaluate((el) => el.matches(':focus')))
  assert.equal(await choices.count(), 3)
  await to.press('Backspace')
  await sender.waitFor()
  await sender.fill('ari')
  await sender.press('Enter')
  await to.fill('Morgan')
  assert.equal(await choices.count(), 2)
  await to.press('ArrowDown')
  await to.press('Enter')
  await page.getByRole('heading', { name: 'New rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), [
    'Ari',
    'Morgan · 222222',
  ])
  assert.deepEqual(actions, [])
  await page.getByLabel('Note to recipient').fill('Review this result')
  await button('Save rule').click()
  await draft.waitFor()
  assert.equal(await draft.inputValue(), 'Unrelated work in progress')
  assert.deepEqual(
    actions.map(({ type, from, to, note, defer }) => [type, from, to, note, defer]),
    [['completionRule', ari.id, second.id, 'Review this result', true]],
  )
  assert.deepEqual(errors, [])
})
test('phone picker refuses a changed sender, a replaced rule and login drift before sending', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, ari, scout, actions, errors, button, publish } = app
  await button('Open Ari conversation').waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate((id) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ projectViews: { [id]: { label: 'Side project' } } }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
  }, p.id)
  p.completionRules = [
    {
      id: 'first',
      from: ari.id,
      to: scout.id,
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      includeResult: false,
      note: 'Check build',
      paused: true,
    },
  ]
  await publish()
  await start(page)
  const sender = input(page, 'Choose sender')
  const to = input(page, 'Choose recipient')
  const menu = palette(page)
  await menu.getByText('Side project', { exact: true }).waitFor()
  await sender.fill('ari')
  await sender.press('Enter')
  await to.waitFor()
  ari.threadAccountMismatch = true
  await publish()
  await menu.getByText(/selected sender changed/).waitFor()
  assert.equal(await menu.getByRole('option').count(), 0)
  delete ari.threadAccountMismatch
  await publish()
  await to.fill('scout')
  const target = menu.getByRole('option', { name: /Scout Park.*Paused/ })
  await target.waitFor()
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth))
  p.completionRules[0].id = 'second'
  await publish()
  await menu.getByText(/selection changed/).waitFor()
  await to.press('Enter')
  assert.ok(await menu.isVisible())
  await target.click()
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.equal(await page.getByLabel('Note to recipient').inputValue(), 'Check build')
  scout.threadAccountMismatch = true
  await publish()
  await page.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Confirm accounts').isDisabled())
  await button('Message').click()
  await page.getByText(/This connection changed/).waitFor()
  assert.ok(await button('Send message').isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
