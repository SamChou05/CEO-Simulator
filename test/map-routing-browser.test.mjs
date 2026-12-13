import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

// Sample the actual SVG, including Bézier segments and the short leader
// from an offset badge. All points are in the unscaled map coordinate system.
async function checkRoutes(page, count) {
  const result = await page.locator('.team-map-stage').evaluate((stage) => {
    const cards = [...stage.querySelectorAll('.team-map-node')].map((node) => ({
      x: parseFloat(node.style.left),
      y: parseFloat(node.style.top),
      w: parseFloat(node.style.width),
      h: parseFloat(node.style.height),
    }))
    const paths = [...stage.querySelectorAll('.team-map-hit')]
    const leaders = [...stage.querySelectorAll('.team-map-lines line')]
    const blocked = [...paths, ...leaders].filter((path) => {
      const length = path.getTotalLength()
      for (let d = 0; d < length + 4; d += 4) {
        const { x, y } = path.getPointAtLength(Math.min(length, d))
        for (const card of cards) {
          const px = x - card.x,
            py = y - card.y
          if (px > 0 && py > 0 && px < card.w && py < card.h) return true
          if (Math.hypot(px - 22, py - 1) < 13 || Math.hypot(px - card.w + 22, py - 1) < 13) return true
        }
      }
      return false
    })
    const buttons = [...stage.querySelectorAll('.team-map-link')]
    const inaccessible = buttons.filter((button) => {
      const r = button.getBoundingClientRect()
      return (
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.team-map-link') !== button
      )
    })
    return {
      routes: paths.length,
      badges: buttons.length,
      blocked: blocked.slice(0, 2).map((item) => item.outerHTML),
      inaccessible: inaccessible.map((button) => button.title),
    }
  })
  assert.equal(result.routes, count)
  assert.deepEqual(result.blocked, [])
  assert.deepEqual(result.inaccessible, [])
  assert.ok(result.badges > 0)
  return result.badges
}

test('dense maps keep visible badges clickable, route around cards and list every pair in the inspector', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, show, button, project, errors } = app
  project.events = []
  project.tasks = []
  project.issues = []
  project.workers = Array.from({ length: 10 }, (_, i) => ({
    id: 'a' + i,
    name: 'Peer ' + i,
    role: 'Reviewer',
    skin: i % 4,
    chat: [],
  }))
  project.messages = project.workers.flatMap((a, i) =>
    project.workers.slice(i + 1).map((b) => ({
      id: a.id + '-' + b.id,
      from: a.id,
      to: b.id,
      kind: 'message',
      text: 'From ' + a.name + ' to ' + b.name,
      state: 'received',
      at: 10,
    })),
  )
  await show()
  await button('Fit to view').click()
  const count = project.messages.length
  await checkRoutes(page, count)
  await button('Move Peer 1').press('ArrowDown')
  await button('Move Peer 4').press('Shift+ArrowRight')
  await button('Reset layout').waitFor()
  await checkRoutes(page, count)
  await button('Customize map').click()
  await page.getByRole('switch', { name: 'Compact cards' }).check()
  await button('Done').click()
  await checkRoutes(page, count)
  await button('Reset layout').click()
  await checkRoutes(page, count)
  await button('Move Peer 1').press('ArrowDown')
  await page.setViewportSize({ width: 320, height: 720 })
  await page.waitForFunction(() => document.querySelector('.team-map-stage').offsetWidth <= 320)
  await button('Reset layout').click()
  const auto = await checkRoutes(page, count)
  assert.ok(auto < count)
  await button('Move Peer 1').dragTo(button('Move Peer 8'))
  await button('Reset layout').waitFor()
  await checkRoutes(page, count)
  const list = page.locator('.team-map-inspector .mi-row')
  await button('Show connections').click()
  assert.equal(await list.count(), count)
  const note = page.getByText('All pairs listed', { exact: true })
  assert.ok(await note.isVisible())
  const headingHeight = await page.locator('.mi-head').evaluate((el) => el.clientHeight)
  assert.ok(headingHeight <= 40, 'the note fits in the single mobile heading row')
  const labels = await page.locator('.team-map-link').evaluateAll((items) => items.map((item) => item.title))
  const heading = (m) => 'Peer ' + m.from.slice(1) + ' → Peer ' + m.to.slice(1)
  const unlabelled = project.messages.find((m) => !labels.some((label) => label.includes(heading(m))))
  assert.ok(unlabelled)
  await button('Customize map').click()
  await page.getByRole('switch', { name: 'Focus connections' }).uncheck()
  await button('Done').click()
  await list.filter({ hasText: heading(unlabelled) }).click()
  assert.equal(await note.count(), 0)
  await checkRoutes(page, count)
  const selected = page.locator('.team-map-link[aria-pressed=true]')
  assert.ok((await selected.getAttribute('title')).includes(heading(unlabelled)))
  assert.equal(await page.locator('.team-map-lines g:last-child').getAttribute('data-direct'), 'true')
  await list.first().click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: unlabelled.id }])
  assert.deepEqual(errors, [])
})
