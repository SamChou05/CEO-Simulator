import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const displayed = (page) =>
  page.locator('.team-map-node').evaluateAll((nodes) => nodes.map((node) => node.dataset.worker))

test('Pair only fits the current exchange without changing the 40-agent workspace or its undo history', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    p.workers = [
      ari,
      scout,
      first,
      second,
      ...Array.from({ length: 36 }, (_, i) => ({ ...ari, id: 'agent-' + i, name: 'Agent ' + i })),
    ]
    p.tasks = [
      {
        id: 'checkout',
        worker: ari.id,
        at: 1,
        status: 'completed',
        deps: [],
        title: 'Verify migration permissions and deployment filters',
      },
    ]
    p.messages = [
      [ari, scout, 'Can you confirm the migration permissions?'],
      [scout, ari, 'Confirmed. Three staging checks passed.'],
      [ari, first, 'Ready for planning'],
      [second, scout, 'Different conversation'],
    ]
      .map(([from, to, text], i) => ({
        id: 'm' + i,
        kind: 'message',
        text,
        from: from.id,
        to: to.id,
        at: i + 2,
        state: 'received',
        task: i < 2 ? 'checkout' : undefined,
      }))
      .reverse()
  })
  if (!app) return
  const { page, ari, scout, first, actions, errors } = app
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  const pair = button('Pair only')
  const view = map.getByRole('region', { name: 'Map canvas' })
  const scroll = () => view.evaluate((el) => [el.scrollLeft, el.scrollTop])
  const layout = () =>
    page.evaluate(() =>
      Object.fromEntries(
        Object.entries(localStorage).filter(([k]) => k.endsWith(':positions') || k.endsWith(':zoom')),
      ),
    )
  const edge = map.locator('.team-map-link')
  const card = map.locator('.map-card')
  const positions = () => card.evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()))
  const slider = map.getByRole('slider', { name: 'Message number' })
  const desktop = { width: 1280, height: 720 }
  await page.setViewportSize(desktop)
  await button('Move Ari').press('ArrowRight')
  await button('Reset layout').waitFor()
  for (let i = 0; i < 5; i++) await button('Zoom in').click()
  await button('Focus Ari').click()
  await settle(page)
  await view.evaluate((el) => el.scrollTo(121, 500))
  const saved = await layout()
  assert.equal(Object.keys(saved).length, 2)
  await button('Replay messages').click()
  await settle(page)
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  assert.equal(await card.count(), 40)
  assert.ok((await card.first().boundingBox()).width < 70)
  await pair.press('Enter')
  await settle(page)
  assert.deepEqual(await displayed(page), [ari.id, scout.id])
  assert.equal(await slider.getAttribute('max'), '3')
  assert.equal(await button('Move Ari').count(), 0)
  assert.equal(await button('Connect').count(), 0)
  const initial = await positions()
  assert.ok(initial.every((r) => r.width >= 180 && r.height >= 140))
  await button('Next message').click()
  assert.deepEqual(await positions(), initial)
  assert.match(await edge.getAttribute('aria-label'), /Scout Park → Ari/)
  await edge.click()
  const receipt = page.getByRole('dialog')
  await receipt
    .getByText(/Three staging checks passed/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  await receipt.waitFor({ state: 'hidden' })
  await page.keyboard.press('ControlOrMeta+f')
  const find = page.getByRole('searchbox', { name: 'Find in timeline' })
  await find.fill('planning')
  await map.locator('.timeline-step[aria-current="step"] mark').waitFor()
  assert.deepEqual(await displayed(page), [ari.id, first.id])
  await find.press('Escape')
  await button('Filter replay by task').click()
  await page.getByRole('searchbox', { name: 'Search tasks with messages' }).press('Enter')
  assert.equal(await slider.getAttribute('max'), '2')
  assert.deepEqual(await displayed(page), [ari.id, scout.id])
  await view.press('+')
  await pair.click()
  assert.equal(await card.count(), 40)
  await pair.click()
  for (const [width, height] of [
    [390, 844],
    [320, 650],
    [461, 480],
    [600, 810],
    [640, 360],
  ]) {
    await page.setViewportSize({ width, height })
    await settle(page)
    if (await button('Show timeline').isVisible()) await button('Show timeline').click()
    await settle(page)
    const hit = await map.locator('.map-replay-pair, .team-map-link, .map-card-focus').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect()
        return (
          r.width >= 24 &&
          r.height >= 24 &&
          node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        )
      }),
    )
    assert.deepEqual(hit, [true, true, true, true], width + 'px')
    const cards = await positions()
    assert.ok(cards.every((r) => r.width >= 120 && r.height >= 110))
    const label = await edge.boundingBox()
    if (cards[0].top === cards[1].top && label.y > cards[0].top) {
      // Even when the receipt shrinks to an icon the arrow must stay visible.
      assert.ok(cards[1].left - label.x - label.width >= 15)
    }
    assert.ok(await map.locator('.map-replay').evaluate((e) => e.scrollWidth <= e.clientWidth))
  }
  await page.setViewportSize(desktop)
  await settle(page)
  await button('Close replay').click()
  await settle(page)
  assert.deepEqual(await scroll(), [121, 500])
  assert.equal(await button('Reset zoom').innerText(), '150%')
  assert.equal(await button('Focus Ari').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await layout(), saved)
  await view.press('ControlOrMeta+z')
  assert.equal(await button('Reset layout').count(), 0)
  await view.press('ControlOrMeta+Shift+z')
  assert.deepEqual(await layout(), saved)
  await button('Replay messages').click()
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  assert.equal(await card.count(), 40)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Pair only follows just this mission, preserves exchange headings and freezes the selected receipt', async (t) => {
  const app = await mapBoard(t, { motion: true })
  if (!app) return
  const { page, project: p, show, button, errors } = app
  p.demo = false
  p.issues = []
  p.events = []
  p.messages = []
  p.workers = ['Nova', 'Atlas', 'Pip'].map((name, skin) => ({
    id: name,
    name,
    skin,
    chat: [],
    role: 'Developer',
  }))
  p.workers[0].accountId = 'missing'
  p.tasks = p.workers.map((w) => ({
    id: 'job' + w.id,
    title: 'Audit ' + w.id,
    worker: w.id,
    status: 'completed',
    deps: [],
    at: 1,
  }))
  p.missions = [{ id: 'audit', goal: 'Audit', at: 1, steps: p.tasks.map((task) => ({ task: task.id })) }]
  const refresh = () => show(p, 'audit')
  const publish = (at, from, to, text, task = 'job' + from) => {
    p.messages.unshift({ at, id: 'm' + at, from, to, text, task, kind: 'message', state: 'received' })
    return refresh()
  }
  const edge = page.locator('.team-map-link')
  const follow = button('Follow latest message')
  const headings = page.locator('.map-card-exchange')
  await refresh()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('Customize map').click()
  await button('Exchange').click()
  await button('Done').click()
  await button('Messages').click()
  await button('Follow new messages').click()
  await button('Pair only').tap()
  await publish(2, 'Atlas', 'Nova', 'Outside mission', null)
  assert.deepEqual(await displayed(page), [])
  await publish(3, 'Nova', 'Atlas', 'Ready for review')
  assert.equal(await follow.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await displayed(page), ['Atlas', 'Nova'])
  assert.equal(await page.locator('.map-card-account[data-warning=true]').count(), 1)
  assert.equal(await headings.count(), 2)
  assert.match(await headings.first().innerText(), /From Nova.*Ready for review/s)
  await publish(4, 'Pip', 'Nova', 'Approved')
  assert.deepEqual(await displayed(page), ['Nova', 'Pip'])
  assert.match(await headings.first().innerText(), /From Pip.*Approved/s)
  await button('Focus Pip').focus()
  await publish(5, 'Nova', 'Atlas', 'Next assignment')
  assert.equal(await follow.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await displayed(page), ['Nova', 'Pip'])
  await edge.click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: 'm4' }])
  await button('Play messages').press('Enter')
  const pulse = page.locator('.map-replay-pulse')
  await pulse.waitFor({ state: 'attached' })
  assert.equal(await pulse.evaluate((el) => el.getAnimations().length), 0)
  await button('Pause replay').press('Enter')
  p.workers.push({ ...p.workers[2] })
  await refresh()
  assert.deepEqual(await displayed(page), [])
  assert.equal(await edge.count(), 0)
  assert.deepEqual(errors, [])
})
