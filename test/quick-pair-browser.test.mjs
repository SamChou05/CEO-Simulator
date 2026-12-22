// Offline production workspace with scripted snapshots and a recording coordinator.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function saved(id, from, to) {
  return {
    id,
    from: from.id,
    to: to.id,
    fromAccount: 'default',
    toAccount: 'default',
    defer: true,
    includeResult: false,
    paused: true,
    note: '',
  }
}

async function openSearch(t, configure) {
  const app = await chatProject(t, configure)
  if (!app) return
  await app.button('Open Ari conversation').waitFor()
  await app.page.keyboard.press('ControlOrMeta+k')
  const menu = app.page.getByRole('dialog', { name: 'Quick search' })
  return {
    ...app,
    menu,
    input: menu.getByRole('combobox'),
    pairs: menu.locator('[data-quick-rule="true"]'),
    selected: menu.getByRole('option', { selected: true }),
  }
}

test('direct connect accepts a partial or multiword name and reviews the forward rule before saving', async (t) => {
  const app = await openSearch(t, ({ p, scout, ari }) => {
    p.completionRules = [saved('reverse', scout, ari)]
  })
  if (!app) return
  const { page, input, menu, selected, pairs, actions, button, ari, scout, errors } = app
  for (const query of ['connect Ari Scout Park', 'connect Ari Scout', 'connect Ari -> Scout Park']) {
    await input.fill('')
    await pairs.first().waitFor({ state: 'hidden' })
    await input.fill(query)
    const row = selected.filter({ hasText: 'Ari → Scout Park' })
    await row.waitFor()
    assert.match(await row.innerText(), /New rule/)
    assert.equal(await pairs.count(), 1)
    assert.equal(await menu.getByRole('option').count(), 1)
  }
  await input.press('Enter')
  await page.getByRole('heading', { name: 'New rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), ['Ari', 'Scout Park'])
  assert.deepEqual(actions, [])
  await button('Save rule').click()
  await button('Save rule').waitFor({ state: 'hidden' })
  assert.deepEqual(
    actions.map(({ type, from, to }) => [type, from, to]),
    [['completionRule', ari.id, scout.id]],
  )
  assert.deepEqual(errors, [])
})

test('Commands shows both qualified recipients and opens only the explicitly chosen rule', async (t) => {
  const app = await openSearch(t, ({ p, ari, second }) => {
    p.completionRules = [saved('second-rule', ari, second), saved('reverse', second, ari)]
  })
  if (!app) return
  const { page, menu, input, pairs, actions, errors } = app
  await menu.getByRole('button', { name: 'Commands' }).click()
  await input.fill('connect Ari → Morgan')
  const fresh = pairs.filter({ hasText: 'Ari → Morgan · 111111' })
  const existing = pairs.filter({ hasText: 'Ari → Morgan · 222222' })
  await existing.waitFor()
  assert.equal(await menu.getByRole('option').count(), 2)
  assert.match(await fresh.innerText(), /New rule/)
  assert.match(await existing.innerText(), /Paused/)
  await existing.click()
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), [
    'Ari',
    'Morgan · 222222',
  ])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('a held keyboard choice follows its agent across reorder and requires reselection after replacement', async (t) => {
  const app = await openSearch(t, ({ p, ari, first, second }) => {
    p.completionRules = [saved('first-rule', ari, first), saved('second-rule', ari, second)]
  })
  if (!app) return
  const { p, page, input, menu, selected, pairs, publish, actions, errors } = app
  await input.fill('connect Ari Morgan')
  await selected.filter({ hasText: 'Morgan · 111111' }).waitFor()
  await input.press('ArrowDown')
  const chosen = selected.filter({ hasText: 'Morgan · 222222' })
  await chosen.waitFor()
  p.workers.reverse()
  p.completionRules.reverse()
  await publish()
  await pairs.first().filter({ hasText: 'Morgan · 222222' }).waitFor()
  await chosen.waitFor()
  p.completionRules[0].id = 'replacement'
  await publish()
  await menu.getByText(/selection changed/i).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  assert.equal(await page.getByRole('heading', { name: 'Edit rule' }).count(), 0)
  await pairs.filter({ hasText: 'Ari → Morgan · 222222' }).click()
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), [
    'Ari',
    'Morgan · 222222',
  ])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('an arrow lists eligible recipients and ranks exact names above prefixes on a phone', async (t) => {
  const app = await openSearch(t, ({ ari, p, first, second }) => {
    first.name = 'Ari Lee'
    second.name = 'Scout Park West'
    p.workers.unshift(p.workers.splice(p.workers.indexOf(second), 1)[0])
    p.completionRules = [saved('first', ari, first), saved('duplicate', ari, first)]
  })
  if (!app) return
  const { input, page, menu, actions, selected, pairs, publish, scout, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await input.fill('connect Scout Park')
  await menu.getByText(/to see available recipients/).waitFor()
  await input.fill('connect Scout Park →')
  await selected.filter({ hasText: 'Scout Park → Scout Park West' }).waitFor()
  const titles = await pairs.locator('strong').allTextContents()
  assert.ok(titles.includes('Scout Park → Ari'))
  assert.ok(!titles.includes('Scout Park → Scout Park'))
  assert.doesNotMatch(titles.join(' '), /Text only|Retired/)
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await input.fill('connect ari->scout park')
  await selected.locator('strong').getByText('Ari → Scout Park', { exact: true }).waitFor()
  await input.fill('connect Ari -> Ari Lee')
  await menu.getByText(/No matching pair/).waitFor()
  await input.fill('connect Scout Park -> Ari Lee')
  await selected.filter({ hasText: 'Scout Park → Ari Lee' }).waitFor()
  scout.threadAccountMismatch = true
  await publish()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('a one-time message reaches the exact pair beyond a page of prefix matches', async (t) => {
  const app = await openSearch(t, ({ ari, scout, p }) => {
    scout.name = 'Scout'
    p.workers = [
      ...Array.from({ length: 38 }, (_, i) => ({
        ...(i % 2 ? scout : ari),
        name: (i % 2 ? 'Scout ' : 'Ari ') + i,
        id: 'agent-' + i,
      })),
      ari,
      scout,
    ]
  })
  if (!app) return
  const { page, input, menu, selected, pairs, ari, scout, button, actions, errors } = app
  await input.fill('connect ari scout')
  await menu.getByText(/Showing the first 75/).waitFor()
  await selected.getByText('Ari → Scout', { exact: true }).waitFor()
  assert.equal(await pairs.count(), 75)
  await page.keyboard.down('Enter')
  await page.getByRole('heading', { name: 'New rule' }).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await button('Message').press('Space')
  assert.equal(await page.getByRole('combobox', { name: 'From', exact: true }).inputValue(), ari.id)
  assert.equal(await page.getByRole('combobox', { name: 'To', exact: true }).inputValue(), scout.id)
  const message = 'Check only this change.'
  await page.locator('textarea[name="text"]:visible').fill(message)
  assert.deepEqual(actions, [])
  await button('Send message').press('Enter')
  await page.getByRole('heading', { name: 'Message', exact: true }).waitFor()
  assert.deepEqual(
    actions.map(({ type, from, to, text }) => [type, from, to, text]),
    [['message', ari.id, scout.id, message]],
  )
  assert.deepEqual(errors, [])
})
