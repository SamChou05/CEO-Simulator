// Production app in offline Chromium. The roster and old routes are fixtures.
// Edits run against a paused, in-memory coordinator without a provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

const names = [
  'Rio',
  'Scout',
  'Luna',
  'Echo',
  'Rio',
  'Scout',
  'Lex',
  'Vic',
  'Cam',
  'Jay',
  'Morgan',
  'Lee',
  'Tess',
  'Dana',
  'Sam',
  'Rae',
]
const id = (i) => 'local-' + (0xa8f550 + i).toString(16)
const rio = 'Rio · a8f550'
const scout = 'Scout · a8f551'

async function fixture(t) {
  const app = await start(t)
  if (!app) return
  const { p, page, relay, button, map } = app
  p.workers = names.map((name, i) => ({
    id: id(i),
    name,
    skin: i % 6,
    role: i === 0 ? 'Frontend' : 'Developer',
    chat: [],
  }))
  const rules = (p.completionRules = [])
  function add(from, to, fields = {}) {
    rules.push({
      id: 'rule-' + rules.length,
      from: id(from),
      to: id(to),
      defer: true,
      includeResult: false,
      fromAccount: 'default',
      toAccount: 'default',
      note: 'Check the changes for regressions.',
      ...fields,
    })
  }
  for (let i = 0; i < 16; i++) {
    add(i, (i + 1) % 16, { includeResult: i % 4 === 0, defer: i % 5 !== 3 })
    add(i, (i + 2) % 16, {
      ...(i % 4 === 0 && { titleContains: 'Release' }),
      ...(i % 5 === 0 && { defer: false, includeResult: true }),
      ...(i === 3 && { paused: true }),
      ...(i === 5 && { toAccount: 'old-profile' }),
    })
    if (i < 8)
      add(i + 1, i, {
        defer: false,
        includeResult: true,
        ...(i === 2 && { paused: true }),
        ...(i === 1 && { toAccount: 'former-local' }),
      })
  }
  add(0, 199, { includeResult: true, defer: false, note: 'Private orphaned note' })
  const publish = (s = relay.snapshot()) => page.evaluate((snapshot) => window.publish(snapshot), s)
  await publish()
  await button('Map').first().click()
  await button('Rules 41', map).click()
  const side = map.locator('.map-inspector')
  const list = side.getByRole('region', { name: 'Rules by direction' })
  const rows = list.locator('.mi-row')
  const search = list.getByRole('searchbox', { name: 'Search rules' })
  const filter = list.getByRole('combobox', { name: 'Filter rules' })
  await search.waitFor()
  return { ...app, side, rows, list, search, filter, publish, add }
}

test('audit directions, settings and held rules, and edit only the reviewed namesake', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, p, side, list, map, search, filter, rows, button, dialog, click, actions, errors } = app
  assert.equal(await side.locator('.mi-head .mi-count').innerText(), '41')
  assert.equal(await rows.count(), 40)
  assert.equal(await list.locator('.mi-unavailable').count(), 1)
  const count = async (name, total) => {
    await filter.selectOption(name)
    await list.getByText(total + ' of 41 rules').waitFor()
  }
  await count('Includes report', 16)
  assert.equal(await rows.filter({ hasText: 'Title + note + report' }).count(), 16)
  await count('May start a turn', 12)
  assert.equal(await rows.filter({ hasText: 'May start a turn' }).count(), 12)
  await count('Paused', 2)
  await count('Review accounts', 2)
  await rows.first().click()
  await dialog.getByText(/Updates are on hold/).waitFor()
  await click('Close')
  await count('Unavailable', 1)
  assert.match(await list.innerText(), /Unknown recipient.*\n.*Recipient is missing/)
  assert.doesNotMatch(await list.innerText(), /Private orphaned note/)
  assert.equal(await rows.count(), 0)
  await button('Reset filters', side).click()
  assert.ok(await search.evaluate((el) => el.matches(':focus')))
  await search.fill('frontend RELEASE')
  assert.equal(await rows.count(), 1)
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.equal(await rows.count(), 40)
  await search.fill('a8f550 a8f551 regressions')
  assert.equal(await rows.count(), 2)
  const heading = rows.locator('strong')
  assert.deepEqual(await heading.allInnerTexts(), [rio + ' → ' + scout, scout + ' → ' + rio])
  await rows.first().press('Enter')
  assert.ok(await dialog.getByLabel(/Include the final report/).isChecked())
  assert.equal(await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).inputValue(), 'next')
  assert.deepEqual(actions, [])
  await dialog.getByLabel('Pause future updates').check()
  await click('Pause rule')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await heading.allInnerTexts(), [rio + ' → ' + scout, scout + ' → ' + rio])
  assert.match(await rows.first().innerText(), /Paused/)
  assert.ok(await rows.first().evaluate((el) => el === document.activeElement))
  assert.ok(p.completionRules.find((r) => r.from === id(0) && r.to === id(1)).paused)
  assert.ok(!p.completionRules.find((r) => r.from === id(1) && r.to === id(0)).paused)
  assert.ok(!p.completionRules.find((r) => r.from === id(4) && r.to === id(5)).paused)
  await button('Show on map · ' + rio + ' → ' + scout, side).press('Enter')
  await side.getByRole('heading', { name: 'Connection details' }).waitFor()
  assert.equal(await map.locator('.team-map-link').count(), 1)
  assert.equal(await rows.count(), 2)
  assert.equal(await search.count(), 0)
  await button('All', map).click()
  assert.equal(await list.count(), 0)
  await button('Rules 41', map).click()
  await filter.selectOption('Paused')
  await search.fill('a8f550 a8f551')
  await rows.press('Enter')
  await dialog.getByLabel('Pause future updates').uncheck()
  await click('Resume rule')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await rows.count(), 0)
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  await button('Reset filters', side).click()
  await button('Show on map · Sam → Rae', side).click()
  const canvas = await map.locator('.team-map-viewport').boundingBox()
  const badge = await map.locator('.team-map-link[aria-pressed=true]').boundingBox()
  assert.ok(badge.y >= canvas.y && badge.y + badge.height <= canvas.y + canvas.height)
  assert.deepEqual(actions, ['completionRule', 'completionRule'])
  assert.equal(p.messages.length + p.tasks.length, 0)
  assert.deepEqual(errors, [])
})

test('phone Rules prioritizes incoming and outgoing rows over shared checkout peers', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, side, rows, filter, button, map, actions, errors } = app
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Focus ' + rio, map).tap()
  await side.getByRole('heading', { name: 'Rules · ' + rio }).waitFor()
  assert.equal(await side.locator('.mi-head .mi-count').innerText(), '6')
  const fit = async () => {
    const scroll = side.locator('.mi-scroll')
    assert.ok(await scroll.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const frame = await scroll.boundingBox()
    const row = await rows.first().locator('strong').boundingBox()
    assert.ok(row.y >= frame.y && row.y + row.height <= frame.y + frame.height)
  }
  await fit()
  await page.setViewportSize({ width: 320, height: 568 })
  await fit()
  await filter.selectOption('Incoming')
  assert.equal(await rows.count(), 3)
  assert.ok((await rows.locator('strong').allInnerTexts()).every((s) => s.endsWith(rio)))
  await filter.selectOption('Outgoing')
  assert.equal(await rows.count(), 2)
  assert.ok((await rows.locator('strong').allInnerTexts()).every((s) => s.startsWith(rio)))
  await fit()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('broken addresses stay read-only, and search covers more than one page', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, relay, publish, rows, filter, list, search, errors, actions, add, side, map, button } = app
  for (let i = 0; i < 16; i++) for (const distance of [4, 5]) add(i, (i + distance) % 16)
  await publish()
  await button('Rules 73', map).waitFor()
  assert.equal(await list.locator('.mi-list > *:not(button)').count(), 60)
  assert.equal(await rows.filter({ hasText: 'Vic → Tess' }).count(), 0)
  await search.fill('Vic Tess')
  assert.equal(await rows.count(), 1)
  await search.press('Escape')
  await button('Show more rules', side).press('Enter')
  assert.equal(await rows.count(), 72)
  const changed = structuredClone(relay.snapshot())
  const project = changed.projects[0]
  project.workers[1].archived = true
  project.workers.push({ ...project.workers[2] })
  project.completionRules.push({ ...project.completionRules[18], id: 'duplicate' })
  await publish(changed)
  await filter.selectOption('Unavailable')
  assert.match(await list.innerText(), /is archived/)
  assert.match(await list.innerText(), /ID is ambiguous/)
  assert.match(await list.innerText(), /duplicate rules/)
  assert.equal(await rows.count(), 0)
  const stale = structuredClone(relay.snapshot())
  stale.projects[0].activityStale = true
  await publish(stale)
  await side.getByText(/Reconnect to review current rules/).waitFor()
  assert.equal(await list.count(), 0)
  assert.equal(await button('New rule', map).count(), 0)
  const conflict = structuredClone(relay.snapshot())
  conflict.projects.push({ ...conflict.projects[0], name: 'Other', cwd: '/other' })
  await publish(conflict)
  await side.getByText(/Check the project identity/).waitFor()
  assert.equal(await list.count(), 0)
  assert.equal(await button('New rule', map).count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
