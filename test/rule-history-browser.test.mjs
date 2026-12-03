// Offline production app and a paused coordinator. Actual completion rules
// generate the updates. Recipient progress and queue conditions are simulated.
import assert from 'node:assert/strict'
import test from 'node:test'
import { id } from '../server/store.mjs'
import { completionEndpoints } from '../server/completion-address.mjs'
import { start } from './helpers/team-project.mjs'

async function fixture(t) {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, dialog, shortcut, map, click, button } = app
  await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
  await shortcut.click()
  await click('Create 3 agents')
  await click('Review rule')
  await dialog.getByRole('heading', { name: 'Review template rule' }).waitFor()
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  await click('Open Map')
  await button('Rules 1', map).click()
  await map.locator('.team-map-link').click()
  const edit = () => map.locator('.mi-row').filter({ hasText: 'Completion rule' }).click()
  const [rule] = p.completionRules
  const rio = p.workers.find((w) => w.id === rule.from)
  const scout = p.workers.find((w) => w.id === rule.to)
  const publish = (s = relay.snapshot()) => page.evaluate((snapshot) => window.publish(snapshot), s)
  let tick = Date.now() - 1_200_000
  function update(title, fields = {}) {
    tick += 60_000
    const task = { id: id(), at: tick - 1000, worker: rio.id, title, status: 'working', deps: [] }
    p.tasks.push(task)
    relay.complete(p, rio, task, 'Result for ' + title)
    const [m] = p.messages
    assert.equal(m.task, task.id)
    assert.equal(m.completionRule, rule.id)
    Object.assign(m, { at: tick, ...fields })
    if (m.state !== 'sent') m.receivedAt = tick + 500
    if (m.state === 'acted') m.actedAt = tick + 1_000
    return m
  }
  const change = () =>
    relay.action({
      type: 'completionRule',
      project: p.id,
      key: id(),
      from: rio.id,
      to: scout.id,
      endpoints: completionEndpoints(rio, scout),
      expectedRule: rule.id,
      note: 'Check the changed tests.',
      defer: false,
      includeResult: true,
    })
  const latest = dialog.getByRole('button', { name: /Latest update/ })
  const skipped = dialog.getByRole('note', { name: 'Recent skipped update' })
  const history = dialog.getByRole('button', { name: /History ·/ })
  const rows = dialog.getByRole('region', { name: 'Rule update history' }).locator('.rule-history-row')
  return { ...app, edit, publish, update, change, rule, rio, scout, latest, skipped, history, rows }
}

function finishWithoutDelivery({ relay, p, rio }, title) {
  const task = { id: id(), at: Date.now(), worker: rio.id, title, status: 'working', deps: [] }
  p.tasks.push(task)
  relay.complete(p, rio, task, 'Private final report')
  assert.ok(p.events.some((e) => e.ref === task.id && e.completionSkip))
  return task
}

test('a queue skip appears before the first receipt and stays separate after an edit and a successful update', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, relay, page, dialog, scout, publish, edit, change, update, latest, skipped, history, click } =
    app
  for (let i = 0; i < 8; i++)
    await relay.action({
      type: 'message',
      project: p.id,
      key: id(),
      to: scout.id,
      kind: 'message',
      defer: true,
      text: 'Waiting ' + i,
    })
  finishWithoutDelivery(app, 'Rebuild the mobile settings page')
  await publish()
  await edit()
  await skipped.waitFor()
  assert.match(await skipped.innerText(), /Rebuild the mobile settings page/)
  assert.match(await skipped.innerText(), /8 messages or 16 KiB/)
  assert.doesNotMatch(await skipped.innerText(), /Earlier version|Private final report|Waiting/)
  assert.equal(await latest.count(), 0)
  assert.equal(await history.count(), 0)
  await click('Cancel')
  await change()
  update('Next task', { at: Date.now() + 60_000 })
  await publish()
  await edit()
  await latest.waitFor()
  assert.match(await skipped.innerText(), /Earlier version/)
  assert.equal(await history.count(), 0)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await skipped.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const note = dialog.getByLabel(/Note to recipient/)
  await note.fill('Unsubmitted')
  await latest.press('Enter')
  await dialog.getByText('Result for Next task', { exact: false }).first().waitFor()
  await click('Back')
  await skipped.waitFor()
  assert.equal(await note.inputValue(), 'Unsubmitted')
  assert.deepEqual(app.errors, [])
})

test('skips use structured rule, account and task identities only, with no guesses from old Activity', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { relay, scout, rio, publish, edit, skipped, rule } = app
  relay.archiving.add(scout)
  const task = finishWithoutDelivery(app, 'Archive window')
  relay.archiving.delete(scout)
  const good = structuredClone(relay.snapshot())
  const event = good.projects[0].events.find((e) => e.completionSkip)
  event.text = 'Unrelated display name'
  event.detail = 'Sensitive queue text'
  await publish(good)
  await edit()
  await skipped.waitFor()
  assert.match(await skipped.innerText(), /being archived/)
  assert.doesNotMatch(await skipped.innerText(), /Sensitive|Private|Unrelated/)
  for (const corrupt of [
    (p, e) => delete e.completionSkip,
    (p, e) => (e.completionSkip.rule = id()),
    (p, e) => (e.completionSkip.origin = id()),
    (p, e) => (e.completionSkip.to = rio.id),
    (p, e) => (e.completionSkip.toAccount = 'other'),
    (p, e) => (e.completionSkip.reason = 'Secret reason'),
    (p, e) => p.events.push({ ...e, id: id() }),
    (p, e) => p.events.push({ ...e, completionSkip: undefined }),
    (p) => p.tasks.push({ ...task }),
    (p) => (p.tasks.find((t) => t.id === task.id).completionUpdate = { mode: 'off' }),
    (p) => p.completionRules.push({ ...rule, id: id(), origin: rule.id, from: scout.id, to: rio.id }),
  ]) {
    const snapshot = structuredClone(good)
    const [p] = snapshot.projects
    const e = p.events.find((e) => e.completionSkip)
    e.text = 'Skipped automatic update to ' + scout.name
    corrupt(p, e)
    await publish(snapshot)
    await skipped.waitFor({ state: 'hidden' })
    await publish(good)
    await skipped.waitFor()
  }
  assert.deepEqual(app.errors, [])
})

test('inspect older versions by receipt, with stable pages and an unsaved editor on Back', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const {
    page,
    dialog,
    edit,
    publish,
    update,
    change,
    rule,
    latest,
    history,
    rows,
    click,
    button,
    actions,
    errors,
  } = app
  update('Archive panel', { state: 'acted', result: 'Covered' })
  update('Reopen dialog', { state: 'received' })
  update('Sign-in bug')
  update('Mobile sidebar')
  update('File search')
  await change()
  update('Queue labels', { state: 'received' })
  update('Upload error', { state: 'acted', result: 'Complete' })
  update('Loading indicator', { dismissed: true, withdrawnAt: Date.now() })
  update('Map sizing', { failed: true })
  update('Map keyboard navigation')
  await publish()
  await edit()
  const note = dialog.getByLabel(/Note to recipient/)
  const pause = dialog.getByLabel('Pause future updates')
  const report = dialog.getByLabel(/Include the final report/)
  const delivery = dialog.getByRole('combobox', { name: 'Delivery', exact: true })
  await note.fill('Unsubmitted note')
  await pause.check()
  await report.uncheck()
  await delivery.selectOption('next')
  assert.equal(await rows.count(), 0)
  assert.match(await latest.innerText(), /Project paused/)
  await history.press('Enter')
  assert.equal(await rows.count(), 5)
  const newest = await rows.allInnerTexts()
  assert.doesNotMatch(newest.join('\n'), /Earlier version/)
  for (const [i, label] of ['Project paused', 'Failed', 'Withdrawn', 'Acted on', 'Received'].entries())
    assert.ok(newest[i].includes(label))
  await button('Older', dialog).press('Enter')
  assert.ok(await rows.first().evaluate((el) => el === document.activeElement))
  assert.ok((await rows.allInnerTexts()).every((text) => text.includes('Earlier version')))
  const target = rows.filter({ hasText: 'Mobile sidebar' })
  assert.match(await target.innerText(), /Next assignment/)
  await target.press('Enter')
  await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
  assert.ok((await dialog.innerText()).includes(rule.note))
  assert.doesNotMatch(await dialog.innerText(), /Unsubmitted note|Check the changed tests/)
  update('Another assignment')
  await publish()
  await click('Back')
  await dialog.getByText('7–11 of 11').waitFor()
  assert.ok(await target.evaluate((el) => el === document.activeElement))
  assert.equal(await note.inputValue(), 'Unsubmitted note')
  assert.ok(await pause.isChecked())
  assert.ok(!(await report.isChecked()))
  assert.equal(await delivery.inputValue(), 'next')
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await dialog.locator('.rule-history').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await latest.tap()
  await dialog.getByText('Result for Another assignment', { exact: false }).first().waitFor()
  await click('Close')
  assert.equal(await note.inputValue(), 'Unsubmitted note')
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  assert.deepEqual(errors, [])
})

test('history rejects ambiguous IDs, one-time messages, other account pairs and unrelated rules', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const {
    dialog,
    relay,
    p,
    scout,
    rio,
    edit,
    publish,
    update,
    change,
    history,
    latest,
    rows,
    click,
    actions,
    errors,
  } = app
  const prior = update('Earlier result', { state: 'received' })
  await publish()
  await edit()
  await latest.waitFor()
  assert.equal(await history.count(), 0)
  await click('Cancel')
  await change()
  const pending = update('Pending assignment')
  const snapshot = structuredClone(relay.snapshot())
  const [doc] = snapshot.projects
  const duplicate = id()
  for (const fields of [
    { from: scout.id, to: rio.id },
    { completionRule: doc.completionRules[0].id },
    { completionRule: 'different' },
    { oneTime: true },
    { createdByUser: true },
    { fromAccount: 'other' },
    { toAccount: undefined },
    { id: duplicate },
    { id: duplicate, completionRule: undefined },
  ])
    doc.messages.unshift({ ...pending, id: id(), text: 'Unrelated', at: Date.now(), ...fields })
  await publish(snapshot)
  await edit()
  await history.press('Enter')
  assert.equal(await rows.count(), 2)
  await latest.click()
  await dialog.getByText('Result for Pending assignment', { exact: false }).first().waitFor()
  await click('Back')
  doc.workers.find((w) => w.id === scout.id).accountId = 'replacement'
  await publish(snapshot)
  await dialog.getByText(/This rule or its agents changed/).waitFor()
  assert.equal(await latest.count(), 0)
  await click('Cancel')
  await edit()
  await dialog.getByText(/Updates are on hold/).waitFor()
  assert.match(await dialog.innerText(), /Original accounts · default → default/)
  await history.press('Space')
  assert.match(await rows.first().innerText(), /On hold · Check accounts/)
  assert.match(await rows.last().innerText(), /Received/)
  assert.equal(prior.toAccount, 'default')
  assert.equal(p.messages.length, 2)
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  assert.deepEqual(errors, [])
})
