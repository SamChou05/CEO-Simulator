// Offline production workspace, scripted snapshots and a recording coordinator.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function rule(id, sender, recipient, fields) {
  return {
    id,
    from: sender.id,
    to: recipient.id,
    fromAccount: 'default',
    toAccount: 'default',
    defer: true,
    includeResult: false,
    note: 'Private checklist',
    ...fields,
  }
}

async function setup(t) {
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    p.completionRules = [
      rule('reverse', scout, ari, { defer: false }),
      rule('forward', ari, scout, { paused: true, titleContains: 'Internal milestone' }),
      rule('design', ari, first),
      rule('review', ari, second, { toAccount: 'previous' }),
    ]
  })
  if (!app) return
  const { page, button } = app
  await button('Open Ari conversation').waitFor()
  const menu = page.getByRole('dialog', { name: 'Quick search' })
  const input = menu.getByRole('combobox')
  const selected = menu.getByRole('option', { selected: true })
  const results = menu.locator('[data-quick-rule]')
  async function find(text) {
    if (!(await input.isVisible())) await page.keyboard.press('ControlOrMeta+k')
    await input.fill(text)
  }
  return { ...app, menu, input, selected, results, find }
}

test('Quick search orders both directions, keeps unrelated results and opens the exact rule over a draft', async (t) => {
  const f = await setup(t)
  if (!f) return
  const { page, button, ari, scout, actions, errors, find, input, menu, selected, results } = f
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Keep my unsent work')
  await find('')
  await selected.waitFor()
  assert.equal(await results.count(), 0)
  await find('Scout Park')
  await selected.filter({ hasText: 'Reviewer' }).waitFor()
  assert.equal(await results.count(), 0)
  for (const phrase of ['Private checklist', 'Internal milestone']) {
    await find('rule ' + phrase)
    await menu.getByText(/No matches/).waitFor()
  }
  await find('rule scout ari')
  await selected.filter({ hasText: 'Scout Park → Ari' }).waitFor()
  assert.equal(await results.count(), 2)
  assert.match(await selected.innerText(), /Immediate · Garden/)
  await find('RULE Ari scout')
  await selected.filter({ hasText: 'Ari → Scout Park' }).waitFor()
  assert.match(await selected.innerText(), /Paused · Garden/)
  assert.doesNotMatch(await menu.innerHTML(), /Private checklist|Internal milestone/)
  await input.press('ArrowDown')
  await selected.filter({ hasText: 'Scout Park → Ari' }).waitFor()
  await input.press('Enter')
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), ['Scout Park', 'Ari'])
  assert.deepEqual(actions, [])
  await button('Back').click()
  assert.equal(await draft.inputValue(), 'Keep my unsent work')
  await find('rule paused')
  await selected.filter({ hasText: 'Paused' }).waitFor()
  assert.equal(await results.count(), 1)
  await input.press('Enter')
  const note = page.getByLabel('Note to recipient')
  await note.waitFor()
  assert.equal(await note.inputValue(), 'Private checklist')
  assert.deepEqual(actions, [])
  await page.getByLabel('Pause future updates').uncheck()
  await button('Resume rule').click()
  await draft.waitFor()
  assert.equal(await draft.inputValue(), 'Keep my unsent work')
  assert.deepEqual(
    actions.map(({ type, from, to, paused, expectedRule }) => [type, from, to, paused, expectedRule]),
    [['completionRule', ari.id, scout.id, false, 'forward']],
  )
  assert.deepEqual(errors, [])
})

test('phone rule results qualify namesakes and reject a stale version in the picker or editor', async (t) => {
  const f = await setup(t)
  if (!f) return
  const { page, p, button, menu, input, selected, find, results, actions, errors, publish } = f
  await page.setViewportSize({ width: 320, height: 568 })
  await find('rules morgan')
  await menu.getByRole('button', { name: 'Commands' }).click()
  await selected.filter({ hasText: 'Next assignment' }).waitFor()
  assert.equal(await results.count(), 2)
  await input.press('ArrowDown')
  const chosen = selected.filter({ hasText: 'Morgan · 222222' })
  await chosen.waitFor()
  assert.match(await chosen.innerText(), /Review accounts/)
  assert.ok(await menu.evaluate((node) => node.scrollWidth <= node.clientWidth))
  assert.ok(
    await results
      .locator('strong')
      .evaluateAll((names) =>
        names.every((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
      ),
  )
  p.completionRules.reverse()
  await publish()
  await results.first().filter({ hasText: 'Morgan · 222222' }).waitFor()
  await chosen.waitFor()
  p.completionRules[0].id = 'new-version'
  await publish()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  await input.press('ArrowDown')
  await chosen.waitFor()
  await page.keyboard.down('Enter')
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.deepEqual(await page.locator('.rule-pair strong:visible').allInnerTexts(), [
    'Ari',
    'Morgan · 222222',
  ])
  await button('Confirm accounts').waitFor()
  p.completionRules[1].id = 'new-version'
  await publish()
  await page.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Confirm accounts').isDisabled())
  assert.ok(await button('Remove rule').isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('saved rules never cross projects or degrade to a new connection after account or rule changes', async (t) => {
  const f = await setup(t)
  if (!f) return
  const { page, p, ari, scout, first, menu, input, selected, find, results, actions, errors, publish } = f
  const original = p.completionRules[1]
  const other = { ...p, name: 'Other', id: 'other', cwd: '/other' }
  await page.evaluate((projects) => window.publish({ projects, online: true, signedIn: true }), [p, other])
  await find('completion rule paused')
  await selected.filter({ hasText: 'Paused · Garden' }).waitFor()
  assert.equal(await results.count(), 1)
  for (const rules of [
    [],
    [{ ...original, id: '' }],
    [original, { ...original, id: 'duplicate-pair' }],
    [original, rule(original.id, first, scout)],
  ]) {
    p.completionRules = rules
    await publish()
    await menu.getByText(/No matches/).waitFor()
    await input.press('Enter')
    assert.ok(await menu.isVisible())
    p.completionRules = [original]
    await publish()
    await selected.waitFor()
  }
  ari.threadAccountMismatch = true
  await publish()
  await menu.getByText(/No matches/).waitFor()
  delete ari.threadAccountMismatch
  await publish()
  await selected.waitFor()
  const profile = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
  scout.accountId = 'work'
  await page.evaluate((state) => window.publish(state), {
    projects: [p],
    online: true,
    accounts: [profile, { ...profile, id: 'work', name: 'Work' }],
  })
  await menu.getByText('Review accounts · Paused · Garden').waitFor()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  delete scout.accountId
  await publish()
  await selected.waitFor()
  p.cwd = '/new-root'
  await publish()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  await input.press('ArrowDown')
  await selected.waitFor()
  await page.evaluate((projects) => window.publish({ projects, online: true, signedIn: true }), [other])
  await menu.getByText('Paused · Other').waitFor()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('narrowing a dense team finds later rules and deleting one cannot select another action', async (t) => {
  const f = await setup(t)
  if (!f) return
  const { p, ari, menu, input, selected, find, results, actions, errors, publish } = f
  p.workers = Array.from({ length: 10 }, (_, i) => ({ ...ari, id: 'agent-' + i, name: 'Agent ' + i }))
  p.completionRules = p.workers.flatMap((a) =>
    p.workers.filter((b) => a !== b).map((b) => rule(a.id + '-' + b.id, a, b)),
  )
  await publish()
  await find('rules')
  await menu.getByText(/Showing the first 75/).waitFor()
  assert.equal(await results.count(), 75)
  await find('rule 8 9')
  await selected.filter({ hasText: 'Agent 8 → Agent 9' }).waitFor()
  assert.equal(await results.count(), 2)
  await find('rule')
  await selected.filter({ hasText: 'Agent 0 → Agent 1' }).waitFor()
  p.completionRules = []
  await publish()
  await menu.getByText(/selection changed/).waitFor()
  await input.press('Enter')
  assert.ok(await menu.isVisible())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
