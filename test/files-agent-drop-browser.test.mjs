import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const path = 'forms.ts'
const original = '// first\nconst sample = "selection"\nreturn sample\n// last\n'
const checkoutId = 'a'.repeat(43)

async function fixture(t) {
  const app = await chatProject(t, ({ scout }) => {
    scout.cwd = '/fixture/isolated'
    scout.branch = 'topic'
  })
  if (!app) return
  const { page, button, errors, actions } = app
  await page.setViewportSize({ width: 1720, height: 930 })
  const live = { text: original }
  const reads = []
  await page.route('**/api/action', async (route) => {
    const action = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(action.type)) return route.fallback()
    if (action.project !== app.p.id || action.worker !== '') errors.push(action)
    const reply = (result) => route.fulfill({ json: { result } })
    if (action.type === 'listFiles')
      return reply({ branch: 'main', checkoutId, files: [{ path }], total: 1, truncated: false })
    if (action.checkoutId !== checkoutId || action.path !== path) errors.push(action)
    reads.push(action)
    await live.hold?.promise
    return reply({ path, text: live.text, size: live.text.length, binary: false, truncated: false })
  })
  t.after(() => {
    live.hold?.resolve()
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  await page.locator('.team-map').waitFor()
  await page.keyboard.press('Control+Shift+e')
  await button(path).click()
  await button('Line 2').click()
  await button('Line 3').click({ modifiers: ['Shift'] })
  await button('Dock files').click()
  const card = (id) => page.locator('.team-map-node[data-worker="' + id + '"] .map-card')
  const drag = button('Draft task with selected lines')
  const task = page.getByRole('dialog', { name: 'New task' })
  const evidence = task.locator('[name=evidence]')
  const who = task.getByLabel('Assign to')
  return { ...app, live, reads, drag, card, task, evidence, who }
}

test('docked Files drags only an opaque ticket to a same-checkout Map agent and opens an unsent, scoped draft', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, drag, reads, card, first, second, scout, button, task, evidence, who } = app
  await page.evaluate(() => {
    document.addEventListener('dragstart', (event) => {
      window.payload = event.dataTransfer.types.map((type) => [type, event.dataTransfer.getData(type)])
    })
  })
  await drag.dragTo(card(scout.id))
  await drag.dragTo(card('text'))
  assert.equal(await task.count(), 0)
  assert.equal(reads.length, 1)
  await drag.dragTo(card(second.id))
  await task.waitFor()
  const payload = await page.evaluate(() => window.payload)
  assert.equal(payload.length, 1)
  assert.equal(payload[0][0], 'application/x-relay-file-selection')
  assert.match(payload[0][1], /^[a-f0-9-]{36}$/)
  assert.equal(await who.inputValue(), second.id)
  assert.equal(await task.locator('[name=files]').inputValue(), path)
  assert.equal(
    await evidence.inputValue(),
    'Source excerpt from forms.ts#L2-L3\n~~~\nconst sample = "selection"\nreturn sample\n~~~',
  )
  assert.ok(await button('Assign task').isDisabled())
  assert.equal(reads.length, 2)
  await page.keyboard.press('Escape')
  await task.waitFor({ state: 'hidden' })
  await card(first.id).evaluate((el, [[mime, token]]) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData(mime, token)
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }))
  }, payload)
  await button('Clear selection').click()
  await button('Draft task with whole file').dragTo(card(first.id))
  assert.equal(await who.inputValue(), first.id)
  assert.match(await evidence.inputValue(), /forms.ts#L1-L4/)
  await page.keyboard.press('Escape')
  await task.waitFor({ state: 'hidden' })
  await button('Draft task with whole file').press('Enter')
  await task.waitFor()
  assert.equal(await who.inputValue(), app.ari.id)
  assert.equal(reads.length, 4)
})

test('dropped selections retire when the agent changes or the file is replaced during verification', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, drag, reads, card, first, live, publish, task } = app
  live.hold = Promise.withResolvers()
  const verified = page.waitForRequest(
    (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'readFile',
  )
  await drag.dragTo(card(first.id))
  await verified
  first.accountId = 'new-account'
  await publish()
  await page.getByText(/The agent or checkout changed/).waitFor()
  live.hold.resolve()
  assert.equal(await task.count(), 0)
  live.text = 'changed\n'
  await drag.dragTo(card(app.ari.id))
  await page.getByText(/Refresh and select the lines again/).waitFor()
  assert.equal(await task.count(), 0)
  assert.equal(reads.length, 3)
})
