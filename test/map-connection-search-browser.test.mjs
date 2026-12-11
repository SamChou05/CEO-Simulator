import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const name = 'Accessibility reviewer for checkout'
const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const reachable = async (button) =>
  assert.ok(
    await button.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.width >= 24 &&
        r.height >= 24 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      )
    }),
  )

test('On a fitted 40-person Map, pick a namesake and review the sender while finding a recipient', async (t) => {
  const app = await chatProject(t, ({ p, first, second, ari, scout }) => {
    first.name = second.name = name
    first.role = second.role = 'Reviewer'
    const crew = Array.from({ length: 36 }, (_, i) => ({
      id: 'member-' + i,
      name: 'Member ' + i,
      role: 'Designer',
      skin: i % 8,
      chat: [],
    }))
    p.workers = [ari, scout, ...crew, first, second]
    p.messages = crew.map((w, i) => ({
      id: 'receipt-' + i,
      from: w.id,
      to: i % 2 ? first.id : second.id,
      kind: 'message',
      state: 'received',
      text: 'Review the new changes',
      at: 1,
      receivedAt: 2,
    }))
  })
  if (!app) return
  const { page, p, first, second, ari, actions, errors, publish } = app
  await page.setViewportSize({ width: 320, height: 568 })
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const query = page.getByRole('searchbox', { name: 'Search agents' })
  const results = map.locator('.map-account-results:visible button')
  const toolbar = map.getByRole('group', { name: 'Map tools' })
  const pick = async (who) => {
    const find = toolbar.getByRole('button', { name: 'Find sender' })
    await reachable(find)
    await find.click()
    await query.fill(name)
    assert.equal(await results.count(), 2)
    const names = results.locator('strong')
    assert.ok(
      await names.evaluateAll((rows) =>
        rows.every((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
      ),
    )
    await results.filter({ hasText: who.id.slice(-6) }).click()
    const selected = toolbar.locator('.map-wire-address [dir="ltr"]')
    assert.ok((await selected.innerText()).includes(who.id.slice(-6)))
    assert.ok(
      await selected.evaluate(
        (el) => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1,
      ),
    )
    const recipient = toolbar.getByRole('button', { name: 'Find recipient' })
    await reachable(recipient)
    await recipient.press('Enter')
    const context = map.locator('.map-wire-context bdi')
    assert.equal(await context.innerText(), name + ' · ' + who.id.slice(-6))
    assert.ok(
      await context.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    )
  }
  await control('Fit to view').click()
  await settle(page)
  assert.equal(await map.locator('.team-map-node').count(), 40)
  assert.ok(await control('Connect').locator('span').isVisible())
  assert.ok(await toolbar.evaluate((el) => el.clientHeight < 50))
  await control('Connect').click()
  await pick(second)
  await query.fill('Ari')
  await query.press('Enter')
  const fields = page.getByRole('dialog', { name: 'New message' }).locator('.rd-pair select')
  await fields.first().waitFor()
  assert.deepEqual(await fields.evaluateAll((els) => els.map((el) => el.value)), [second.id, ari.id])
  await page.keyboard.press('Escape')
  await control('Connect').and(page.locator(':focus')).waitFor()

  // A refreshed roster disarms the search instead of silently changing its
  // purpose to ordinary agent selection or leaving a stale address active.
  await page.setViewportSize({ width: 640, height: 360 })
  await control('Rules').click()
  await control('New rule').click()
  await pick(first)
  await query.fill('Ari')
  await reachable(results)
  p.workers.push({ ...first, archived: true })
  await publish()
  await control('New rule').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
