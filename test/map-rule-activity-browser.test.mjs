// Production components in offline Chromium with a paused SQLite project.
// Completion messages come from Relay. Receipts and account drift are simulated.
import assert from 'node:assert/strict'
import test from 'node:test'
import { id } from '../server/store.mjs'
import { start } from './helpers/team-project.mjs'

async function fixture(t) {
  const app = await start(t)
  if (!app) return
  const { p, page, map, button, relay } = app
  const [rio, scout, luna] = (p.workers = ['Rio', 'Scout', 'Luna'].map((name, skin) => ({
    name,
    id: id(),
    skin,
    role: skin ? 'Reviewer' : 'Builder',
    chat: [],
  })))
  function rule(from, to, props = {}) {
    return {
      id: id(),
      from: from.id,
      to: to.id,
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      note: '',
      includeResult: false,
      ...props,
    }
  }
  const [main] = (p.completionRules = [
    rule(rio, scout, { includeResult: true }),
    rule(scout, rio),
    rule(luna, rio, { paused: true }),
    rule(scout, luna, { defer: false }),
  ])
  let at = Date.now() - 300_000
  function complete(w, title) {
    at += 60_000
    const task = { id: id(), at: at - 3000, worker: w.id, title, status: 'working', deps: [] }
    p.tasks.push(task)
    relay.complete(p, w, task, 'Private report for ' + title)
    const messages = p.messages.filter((m) => m.task === task.id)
    for (const m of messages) m.at = at
    return messages
  }
  const publish = (s = relay.snapshot()) => page.evaluate((snapshot) => window.publish(snapshot), s)
  await publish()
  await button('Map').click()
  await button('Rules 4', map).click()
  const list = map.getByRole('region', { name: 'Rules by direction' })
  const filter = list.getByRole('combobox', { name: 'Filter rules' })
  const receipts = list.locator('.mi-rule-update')
  const empty = list.locator('.mi-rule-empty')
  await filter.waitFor()
  return { ...app, rio, scout, main, complete, publish, list, filter, receipts, empty }
}

test('distinguish configured rules from activity, inspect the latest receipt and reach an older waiting update', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const {
    page,
    p,
    map,
    relay,
    dialog,
    click,
    button,
    errors,
    actions,
    rio,
    scout,
    main,
    publish,
    complete,
    list,
    filter,
    receipts,
    empty,
  } = app
  assert.equal(await empty.count(), 4)
  const [waiting] = complete(rio, 'Keyboard')
  const [acted] = complete(rio, 'Touch')
  Object.assign(acted, { state: 'acted', receivedAt: acted.at + 1000, actedAt: acted.at + 2000 })
  const reverse = complete(scout, 'Review')
  for (const m of reverse)
    Object.assign(m, m.to === rio.id ? { state: 'received', receivedAt: m.at + 1000 } : { failed: true })
  relay.archiving.add(scout)
  assert.equal(complete(rio, 'New build').length, 0)
  relay.archiving.delete(scout)
  await publish()
  const last = button('Latest update · Acted on · Rio → Scout', list)
  await last.waitFor()
  assert.equal(await receipts.count(), 4)
  await button('Waiting · Next assignment · Rio → Scout', list).waitFor()
  assert.equal(await empty.count(), 1)
  assert.doesNotMatch(await list.innerText(), /Private report|New build|Keyboard|Touch/)
  await last.press('Enter')
  await dialog.getByText('Private report for Touch', { exact: false }).first().waitFor()
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await last.evaluate((el) => el.matches(':focus')))
  await filter.selectOption('With updates')
  await list.getByText('3 of 4 rules').waitFor()
  await filter.selectOption('Recent skip')
  await list.getByText('1 of 4 rules').waitFor()
  await list.getByText(/Update skipped/).click()
  await dialog
    .getByRole('note', { name: 'Recent skipped update' })
    .getByText(/New build/)
    .waitFor()
  await click('Close')
  await filter.selectOption('Awaiting delivery')
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Show connections', map).tap()
  await list.getByText('1 of 4 rules').waitFor()
  const queued = button('Waiting · Next assignment · Rio → Scout', list)
  await queued.waitFor()
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await queued.tap()
  await dialog.getByText('Private report for Keyboard', { exact: false }).first().waitFor()
  await click('Close')
  Object.assign(waiting, { state: 'received', receivedAt: Date.now() })
  await publish()
  await list.getByText('0 of 4 rules').waitFor()
  await button('Reset filters', list).tap()
  await last.waitFor()
  assert.equal(p.completionRules[0], main)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('unverified history cannot create a shortcut to an unrelated, one-time or ambiguous receipt', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { rio, scout, main, relay, publish, complete, receipts, list, errors } = app
  const [m] = complete(rio, 'Publish')
  const good = structuredClone(relay.snapshot())
  await publish(good)
  await receipts.waitFor()
  for (const alter of [
    (p) => p.messages.push({ ...p.messages[0], from: scout.id, to: rio.id }),
    (p) => (p.completionRules[1].origin = main.id),
    (p) => (p.messages[0].oneTime = true),
    (p) => (p.messages[0].toAccount = 'other'),
    (p) => (p.messages[0].completionRule = id()),
    (p) => (p.messages[0].from = scout.id),
    (p) => (p.tasks.find((t) => t.id === m.task).completionUpdate = { mode: 'off' }),
  ]) {
    const s = structuredClone(good)
    alter(s.projects[0])
    await publish(s)
    await receipts.waitFor({ state: 'hidden' })
    await publish(good)
    await receipts.waitFor()
  }
  const changed = structuredClone(good)
  changed.projects[0].workers.find((w) => w.id === scout.id).accountId = 'new-account'
  await publish(changed)
  await list.getByText(/Original accounts/).waitFor()
  assert.deepEqual(errors, [])
})
