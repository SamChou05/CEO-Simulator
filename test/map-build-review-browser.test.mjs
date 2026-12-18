import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

// A received reply points back to the builder while the saved rule still
// carries completed work in the other direction. Both remain visible.
function configure({ p, ari: rio, scout }) {
  rio.name = 'Rio'
  scout.name = 'Scout'
  p.workers = [rio, scout]
  p.completionRules = [
    {
      id: 'notice',
      from: rio.id,
      to: scout.id,
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      includeResult: false,
      note: 'Check this work.',
    },
  ]
  const at = Date.now() - 10000
  p.messages = [
    {
      id: 'reply',
      from: scout.id,
      to: rio.id,
      text: 'Use the normal checkout.',
      kind: 'message',
      state: 'received',
      at: at + 100,
      replyTo: 'question',
      receivedAt: at + 200,
    },
    {
      id: 'question',
      from: rio.id,
      to: scout.id,
      text: 'Which checkout?',
      kind: 'question',
      state: 'acted',
      at,
      actedAt: at + 100,
    },
  ]
}

test('Build and review follows the active rule across replies and reopens a swapped draft unchanged', async (t) => {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, ari: rio, scout, actions, errors } = app
  const map = page.locator('.team-map')
  const edge = map.locator('.team-map-link')
  const build = map.getByRole('button', { name: 'Build and review', exact: true })
  const dialog = page.getByRole('dialog')
  const owner = dialog.locator('[name=worker]')
  const goal = dialog.locator('[name=goal]')
  const close = async () => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await edge.click()
  assert.match(await edge.getAttribute('aria-label'), /^Reply · Scout → Rio/)
  assert.equal(await build.getAttribute('aria-description'), 'Rio builds. Scout reviews.')
  assert.equal((await build.locator('small').innerText()).replace(/\s+/g, ' '), 'Rio builds · Scout reviews')
  await build.press('Enter')
  assert.equal(await owner.inputValue(), rio.id)
  await goal.fill('Verify line endings in the fixture')
  await dialog.getByRole('button', { name: 'Swap agents' }).click()
  assert.equal(await owner.inputValue(), scout.id)
  await close()
  assert.equal(await build.getAttribute('aria-description'), 'Saved draft. Scout → Rio')
  assert.equal((await build.locator('small').innerText()).replace(/\s+/g, ' '), 'Draft · Scout → Rio')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await build.scrollIntoViewIfNeeded()
  const box = await build.boundingBox()
  assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 569)
  await build.click()
  assert.equal(await goal.inputValue(), 'Verify line endings in the fixture')
  assert.equal(await owner.inputValue(), scout.id)
  await dialog.getByRole('button', { name: /Stage 2.*Review the result/ }).click()
  assert.equal(await owner.inputValue(), rio.id)
  await close()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('opposing, paused or mismatched rules do not override a pair or cross mission boundaries', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  const [ari, scout] = p.workers
  ari.id = 'peer-111111'
  scout.id = 'peer-222222'
  configure({ p, ari, scout })
  Object.assign(p, { demo: false, events: [], tasks: [], missions: [], issues: [] })
  const [rule] = p.completionRules
  const opposing = { ...rule, id: 'reverse', from: scout.id, to: ari.id }
  const build = button('Build and review')
  const edge = page.locator('.team-map-link')
  async function expectPair(from, to) {
    await build.click()
    const { kind, pairPlan } = await page.evaluate(() => window.opened.pop())
    assert.equal(kind, 'missions')
    assert.deepEqual([pairPlan.from, pairPlan.to], [from.id, to.id])
  }
  await show()
  await button('Messages').click()
  await edge.click()
  await expectPair(ari, scout)
  for (const rules of [
    [],
    [rule, opposing],
    [{ ...rule, paused: true }],
    [{ ...rule, fromAccount: 'old' }],
    [{ ...rule, toAccount: undefined }],
    [rule, { ...opposing, id: rule.id }],
  ]) {
    p.completionRules = rules
    await show()
    await expectPair(scout, ari)
  }
  p.completionRules = [{ ...opposing, paused: true }, rule]
  await show()
  await expectPair(ari, scout)
  p.tasks = [
    { id: 'report', title: 'Check the fixture', worker: ari.id, status: 'completed', deps: [], at: 1 },
  ]
  p.messages.forEach((m) => (m.task = 'report'))
  p.missions = [{ id: 'release', goal: 'Ship', at: 1, steps: [{ id: 'check', task: 'report' }] }]
  await show(p, 'release')
  await expectPair(scout, ari)
  await show()
  await expectPair(ari, scout)
  for (const change of [
    (p) => (p.activityStale = true),
    (p) => (p.storageHold = { id: 'hold', since: 1 }),
    (p) => (p.workers[0].threadAccountMismatch = true),
    (p) => (p.workers[0].provider = 'claude'),
    (p) => (p.workers[0].archived = true),
  ]) {
    const next = structuredClone(p)
    change(next)
    await show(next)
    assert.equal(await build.count(), 0, String(change))
  }
  ari.name = scout.name = 'Morgan application accessibility reviewer'
  await show()
  await page.setViewportSize({ width: 320, height: 650 })
  await edge.click()
  await build.scrollIntoViewIfNeeded()
  const tags = build.locator('bdi[dir=ltr]')
  assert.deepEqual(await tags.allInnerTexts(), ['111111', '222222'])
  assert.ok(
    await tags.evaluateAll((tags) =>
      tags.every((tag) => {
        const rect = tag.getBoundingClientRect()
        return (
          rect.width > 0 &&
          rect.x >= 0 &&
          rect.right <= 320 &&
          rect.bottom <= 651 &&
          tag.scrollWidth <= tag.clientWidth + 1
        )
      }),
    ),
  )
  await expectPair(ari, scout)
  assert.deepEqual(errors, [])
})
