import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('find by role, accent or task and connect two searched addresses without forwarding text', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, load, button, errors } = app
  const key = 'relay:map-accents:v1:' + JSON.stringify([p.id, true])
  await page.evaluate(
    (key) => localStorage.setItem(key, JSON.stringify([{ id: 'Nova', color: 'Teal', label: 'Web team' }])),
    key,
  )
  await load()
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  const query = page.getByRole('searchbox', { name: 'Search agents' })
  const results = page.locator('.map-account-results button')
  await canvas.press('ControlOrMeta+f')
  await query.fill('Web team Frontend')
  assert.equal(await results.count(), 1)
  assert.match(await results.innerText(), /Nova/)
  await query.press('Enter')
  assert.equal(await button('Focus Nova').getAttribute('aria-pressed'), 'true')
  await button('Connect').click()
  await button('Find sender').click()
  await query.fill('schema')
  await query.press('Enter')
  await button('Find recipient').click()
  assert.doesNotMatch(await results.allInnerTexts().then((rows) => rows.join(' ')), /Fern/)
  await query.fill('lead')
  await query.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', worker: 'Fern', source: 'Atlas' },
  ])
  await page.setViewportSize({ width: 320, height: 610 })
  await button('Find agent').click()
  await query.fill('unlikely to be a name')
  await page.getByText('No matching agents on this map.').waitFor()
  await query.press('Escape')
  assert.ok(await button('Find agent').evaluate((node) => node === document.activeElement))
  const header = page.locator('.team-map-top')
  assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  // A mission cannot expose an outside task as a search hit.
  const nova = p.workers.find((w) => w.id === 'Nova')
  p.tasks.unshift({
    id: 'hidden',
    worker: nova.id,
    status: 'working',
    title: 'Outside mystery',
    at: 2,
    deps: [],
  })
  await show(p, 'audit')
  await button('Find agent').click()
  await query.fill('Outside mystery')
  assert.equal(await results.count(), 0)
  await query.press('Escape')
  assert.deepEqual(errors, [])
})

test('Rules is useful before the first connection, keeps the sender and opens rule review directly', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, show, button, errors } = board
  const opened = () => page.evaluate(() => window.opened.splice(0))
  await button('Focus Nova').click()
  await button('Rules').click()
  await button('Choose recipient').click()
  await button('Find recipient').click()
  const search = page.getByRole('searchbox', { name: 'Search agents' })
  await search.fill('database')
  await search.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Nova', source: 'Fern', tab: 'rule' }])
  assert.equal(await button('Rules').getAttribute('aria-pressed'), 'true')
  await button('New rule').click()
  await button('Choose sender Atlas').click()
  await button('Choose recipient Bolt').click()
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Atlas', source: 'Bolt', tab: 'rule' }])
  const from = button('Connect from Atlas')
  const to = button('Focus Nova')
  await from.dragTo(to)
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Atlas', source: 'Nova', tab: 'rule' }])
  await button('All').click()
  await from.dragTo(to)
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Atlas', source: 'Nova' }])
  await show(p, 'audit')
  assert.equal(await button('Rules').count(), 0)
  await show({ ...p, workers: [p.workers[0], { ...p.workers[1], provider: 'claude' }] })
  assert.equal(await button('Rules').count(), 0)
  assert.deepEqual(errors, [])
})

test('all five Map layers and search stay in reach across phone, pane and desktop widths', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  p.demo = false
  p.workers[1].accountId = 'second'
  p.completionRules = [{ id: 'r', from: 'Atlas', to: 'Nova', fromAccount: 'default', toAccount: 'second' }]
  await show()
  const layers = page.getByRole('group', { name: 'Map layers' })
  assert.equal(await layers.getByRole('button').count(), 5)
  await layers.getByRole('button', { name: 'Rules 1' }).click()
  assert.equal(await button('Rules 1').getAttribute('aria-pressed'), 'true')
  const failures = await page.locator('.team-map-board').evaluate((board) => {
    const list = []
    const header = board.querySelector('.team-map-top')
    const before = board.style.flex
    // Check both sides of each responsive breakpoint and the narrowest split.
    for (const width of [
      285, 309, 310, 320, 359, 360, 390, 451, 452, 520, 567, 568, 595, 640, 684, 685, 789, 790, 949, 950,
      1010, 1160,
    ]) {
      board.style.flex = '0 0 ' + width + 'px'
      const edge = header.getBoundingClientRect().right
      const controls = Array.from(header.querySelectorAll('button')).filter((x) => x.getClientRects().length)
      const clipped = controls.filter((x) => {
        const rect = x.getBoundingClientRect()
        return rect.width < 24 || rect.right > edge + 1 || x.scrollWidth > x.clientWidth + 1
      })
      if (clipped.length || header.scrollWidth > header.clientWidth + 1 || header.clientHeight > 59)
        list.push([
          width,
          header.scrollWidth,
          header.clientHeight,
          ...clipped.map((b) => b.getAttribute('aria-label')),
        ])
    }
    board.style.flex = before
    return list
  })
  assert.deepEqual(failures, [])
  await button('Files').click()
  await layers.getByRole('button', { name: 'Rules 1' }).click()
  await button('New rule').waitFor()
  assert.deepEqual(errors, [])
})
