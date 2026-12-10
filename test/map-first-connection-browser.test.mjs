import { workspaceLink } from './helpers/workspace-nav.mjs'
// Offline production UI, scripted snapshots and captured actions only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

async function team(t, demo = false) {
  const app = await chatProject(t, ({ p, ari, scout, first }) => {
    p.workers = [ari, scout, first]
    p.demo = demo
  })
  if (!app) return
  const { page, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  const map = page.locator('.team-map')
  const dialog = page.getByRole('dialog')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const press = (name) => dialog.getByRole('button', { name, exact: true }).press('Enter')
  const timing = dialog.locator('.delivery-cost')
  const checkbox = dialog.getByRole('checkbox', { name: /Deliver with next assignment/ })
  const pick = async (name) => {
    await control(name).press('Enter')
    await control('Choose sender Ari').press('Enter')
    await control('Choose recipient Scout Park').press('Enter')
    await dialog.waitFor()
  }
  return { ...app, map, dialog, control, press, timing, checkbox, pick }
}

test('First Messages opens an addressed draft, preserves sender warnings and distinguishes immediate, deferred and peer reply turns', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, p, scout, publish, control, dialog, timing, checkbox, pick, press, actions } = app
  await page.setViewportSize({ width: 1280, height: 720 })
  await control('Messages').press('Enter')
  await pick('Choose agents')
  assert.equal(await dialog.getByRole('combobox', { name: 'From' }).inputValue(), 'a')
  assert.equal(await dialog.getByRole('combobox', { name: 'To', exact: true }).inputValue(), 's')
  assert.equal(await checkbox.isChecked(), false)
  assert.match(await timing.innerText(), /may start a turn or interrupt work/)
  assert.doesNotMatch(await dialog.innerText(), /No extra turn|won’t interrupt/)
  await checkbox.check()
  assert.match(await timing.innerText(), /No extra turn/)
  await press('Handoff')
  assert.ok(await checkbox.isChecked())
  await press('Question')
  assert.equal(await checkbox.count(), 0)
  assert.match(await timing.innerText(), /question and reply may each start a turn/)
  await dialog.getByText(/Ari will wait for a reply/).waitFor()
  await press('Handoff')
  assert.ok(await checkbox.isChecked())
  await checkbox.uncheck()
  assert.match(await timing.innerText(), /may start a turn/)
  p.paused = true
  await publish()
  await timing.getByText(/Project paused/).waitFor()
  await press('Question')
  assert.match(await timing.innerText(), /Project paused.*may each start a turn/)
  p.paused = false
  scout.queuePaused = true
  await publish()
  await dialog.getByText(/Scout Park’s queue is paused/).waitFor()
  assert.match(await timing.innerText(), /Recipient queue paused/)
  await dialog.getByRole('combobox', { name: 'From' }).selectOption('')
  assert.doesNotMatch(await timing.innerText(), /reply may/)
  assert.match(await timing.innerText(), /may start a turn/)
  assert.deepEqual(actions, [])
})

test('Closing a one-time question from Rules on a phone offers a direct return to Messages without saving a rule', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, map, p, control, dialog, timing, pick, press, actions } = app
  const fits = (el) =>
    el.evaluate((node) => {
      const box = node.getBoundingClientRect()
      return (
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight &&
        node.scrollWidth <= node.clientWidth
      )
    })
  await page.setViewportSize({ width: 390, height: 844 })
  await control('Messages').click()
  assert.ok(await fits(control('Choose agents')))
  await control('Rules').click()
  await pick('New rule')
  await press('Question')
  const text = 'Ship the new navigation?'
  await dialog.getByRole('textbox', { name: 'Question', exact: true }).fill(text)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await fits(timing))
  assert.ok(await fits(dialog.getByRole('button', { name: 'Send question' })))
  await press('Send question')
  // The outgoing textarea already contains this text. Wait for the
  // acknowledged receipt before closing, even on a slow layout transition.
  await dialog.getByRole('heading', { name: 'Question', exact: true }).waitFor()
  await dialog.getByText(text, { exact: true }).waitFor()
  await press('Close')
  assert.equal(await control('Rules').getAttribute('aria-pressed'), 'true')
  assert.ok(await fits(control('View messages')))
  await control('View messages').press('Enter')
  assert.ok(await control('Messages').evaluate((el) => el === document.activeElement))
  assert.equal(await map.locator('.map-message-guide').count(), 0)
  await map.getByText(text, { exact: true }).first().waitFor()
  assert.equal(await map.locator('.team-map-link').count(), 1)
  assert.deepEqual(
    actions.map(({ type, kind, from, to, defer }) => [type, kind, from, to, defer]),
    [['message', 'question', 'a', 's', undefined]],
  )
  assert.equal(p.completionRules?.length ?? 0, 0)
})

test('First-use hints require a fresh unfiltered project, matching addresses and a real receipt for the return link', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { project, show, page, button, errors } = app
  const workers = project.workers.map((w) =>
    ['Nova', 'Pip'].includes(w.id) ? { ...w, role: 'Review group' } : w,
  )
  const p = { ...project, demo: false, workers, messages: [], completionRules: [] }
  const hint = page.locator('.map-message-guide')
  await show(p)
  await button('Messages').click()
  await hint.getByText('Choose agents').waitFor()
  const filter = page.getByLabel('Filter messages')
  await filter.selectOption('Questions')
  assert.equal(await hint.count(), 0)
  await filter.selectOption('All')
  await button('Focus Nova').click()
  assert.equal(await hint.count(), 0)
  await button('Clear selection').click()
  await page.getByRole('button', { name: /^Find agent/ }).click()
  await page.getByRole('searchbox').fill('Review group')
  await button('Show 2 matches').click()
  assert.equal(await hint.count(), 0)
  await button('Show all agents').click()
  await hint.waitFor()
  const m = {
    id: 'sent',
    from: 'Nova',
    to: 'Pip',
    kind: 'message',
    at: 10,
    state: 'sent',
    text: 'Review pending',
  }
  const invalid = [
    { activityStale: true },
    { storageHold: true },
    { workers: [...workers, { ...workers.find((w) => w.id === 'Nova') }] },
    { messages: [m, { ...m }] },
    { messages: [{ ...m, from: undefined }] },
    { messages: [{ ...m, dismissed: true }] },
    { messages: [{ ...m, withdrawnAt: 11 }] },
  ]
  for (const change of invalid) {
    await show({ ...p, ...change })
    assert.equal(await hint.count(), 0)
  }
  await show({ ...p, messages: [m] })
  assert.equal(await hint.count(), 0)
  await button('Rules').click()
  await button('View messages').waitFor()
  for (const change of invalid) {
    await show({ ...p, messages: [m], ...change })
    assert.equal(await button('View messages').count(), 0)
  }
  await show(p, 'audit')
  await button('Messages').click()
  assert.equal(await hint.count(), 0)
  await show({ ...p, demo: true })
  await button('Messages').click()
  assert.equal(await hint.count(), 0)
  assert.deepEqual(errors, [])
})

test('Demo delivery copy never promises live model work', async (t) => {
  const app = await team(t, true)
  if (!app) return
  const { pick, press, timing, actions } = app
  await pick('Connect')
  assert.match(await timing.innerText(), /Simulation only/)
  await press('Question')
  assert.match(await timing.innerText(), /No live turn/)
  assert.deepEqual(actions, [])
})

test('A stale roster or storage hold cancels a pending Map connection on every layer and clears its sender', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, map, p, publish, control, dialog, actions } = app
  const target = control('Choose recipient Scout Park')
  for (const layer of ['Messages', 'All', 'Work', 'Rules']) {
    await control(layer).click()
    const start = layer === 'Rules' ? 'New rule' : 'Connect'
    await control(layer === 'Messages' ? 'Choose agents' : start).press('Enter')
    await control('Choose sender Ari').press('Enter')
    await target.focus()
    await page.keyboard.down('Space')
    if (layer === 'All' || layer === 'Rules') p.storageHold = { id: 'hold', since: 1000 }
    else p.activityStale = true
    await publish()
    await target.waitFor({ state: 'hidden' })
    await page.keyboard.up('Space')
    assert.equal(await map.locator('.map-connect-port, .map-message-guide').count(), 0)
    assert.equal(await control(start).count(), 0)
    assert.equal(await dialog.count(), 0)
    delete p.activityStale
    delete p.storageHold
    await publish()
    await control(start).waitFor()
    assert.equal(await target.count(), 0)
    if (layer === 'Messages') await control('Choose agents').waitFor()
  }
  assert.deepEqual(actions, [])
})

test('A direct composer keeps its draft but cannot submit through a stale snapshot or a storage hold', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, p, publish, dialog, press, actions } = app
  await (await workspaceLink(page, 'Messages')).click()
  await page.getByTitle('New message', { exact: true }).click()
  const from = dialog.getByRole('combobox', { name: 'From' })
  const to = dialog.getByRole('combobox', { name: 'To', exact: true })
  await from.selectOption('a')
  await to.selectOption('s')
  await press('Question')
  const input = dialog.getByRole('textbox', { name: 'Question', exact: true })
  const send = dialog.getByRole('button', { name: 'Send question' })
  const question = 'Can this ship?'
  await input.fill(question)
  for (const field of ['activityStale', 'storageHold']) {
    p[field] = field === 'storageHold' ? { id: 'hold', since: 1000 } : true
    await publish()
    const notice = dialog.getByText(/Waiting for a fresh roster|Retry saving project activity/)
    await notice.waitFor()
    assert.ok(await send.isDisabled())
    assert.ok(await dialog.getByRole('button', { name: 'Rule', exact: true }).isDisabled())
    await input.evaluate((node) => node.form.requestSubmit())
    delete p[field]
    await publish()
    await notice.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), question)
    assert.equal(await from.inputValue(), 'a')
    assert.equal(await to.inputValue(), 's')
    assert.ok(await send.isEnabled())
    assert.deepEqual(actions, [])
  }
  await send.click()
  await dialog.getByText(question, { exact: true }).waitFor()
  assert.deepEqual(
    actions.map(({ type, kind, from, to }) => [type, kind, from, to]),
    [['message', 'question', 'a', 's']],
  )
})

test('A duplicate project ID stops both message and rule submission after opening the pair', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, p, publish, dialog, pick, press, actions } = app
  await pick('Connect')
  const input = dialog.getByRole('textbox', { name: 'Message', exact: true })
  await input.fill('Review the layout')
  for (const mode of ['Send message', 'Save rule']) {
    if (mode === 'Save rule') await press('Rule')
    const submit = dialog.getByRole('button', { name: mode, exact: true })
    assert.ok(await submit.isEnabled())
    await page.evaluate(
      (project) =>
        window.publish({
          projects: [project, { ...project, name: 'Conflicting project' }],
          online: true,
          signedIn: true,
          models: [],
        }),
      p,
    )
    await submit.and(page.locator(':disabled')).waitFor()
    await submit.evaluate((node) => node.form.requestSubmit())
    await publish()
    await submit.and(page.locator(':enabled')).waitFor()
    assert.deepEqual(actions, [])
  }
  await press('Message')
  assert.equal(await input.inputValue(), 'Review the layout')
})
