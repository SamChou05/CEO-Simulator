// The real workspace header, all panels and the production fonts are included.
// Snapshots and actions stay offline.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function workspace(t) {
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    p.workers = [ari, scout, first, second]
    p.tasks = Array.from({ length: 54 }, (_, i) => ({
      id: 'launch-' + i,
      title: 'Review the checkout migration and private packaging changes ' + i,
      at: i + 1,
      status: 'completed',
      deps: [],
      worker: ari.id,
    }))
    p.messages = p.tasks
      .map((task, i) => ({
        id: 'message-' + i,
        from: ari.id,
        to: scout.id,
        task: task.id,
        text: 'Please review the updated import permissions and smoke tests ' + i,
        at: 100 + i,
        kind: 'message',
        state: 'received',
      }))
      .reverse()
    ari.chat = p.messages.map(({ id, text, at }) => ({ id: 'chat-' + id, text, at, role: 'assistant' }))
  })
  if (!app) return
  t.after(() => {
    assert.deepEqual(app.errors, [])
    assert.deepEqual(app.actions, [])
  })
  const { page } = app
  const map = page.locator('.team-map')
  const edge = map.locator('.team-map-link')
  await edge.waitFor()
  await page.evaluate(() => document.fonts.ready)
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  }
  return { ...app, map, edge, resize }
}

// A positive bounding box alone is insufficient for controls inside a clipped
// scroll container, in particular when an inspector covers the canvas.
async function reachable(locator) {
  const hit = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  })
  assert.ok(hit, String(locator))
}

test('Task replay keeps the canvas and timeline reachable at high zoom and restores the saved dock', async (t) => {
  const app = await workspace(t)
  if (!app) return
  const { map, edge, page, resize, button } = app
  await button('Customize map').click()
  await button('Bottom').click()
  await button('Done').click()
  const saved = () => page.evaluate(() => localStorage.getItem('relay:map-appearance:v1'))
  const preference = await saved()
  await resize(640, 360) // Layout viewport of a 1280 × 720 desktop at 200%.
  await edge.press('Enter')
  await button('View conversation').press('Enter')
  await button('Find in conversation').press('Enter')
  await page.getByRole('searchbox', { name: 'Find messages' }).fill('tests 53')
  await reachable(map.locator('.pair-text mark'))
  await button('Replay messages').press('Enter')
  const scope = button('Filter replay by task')
  await scope.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Filter replay by task' })
  await picker.getByRole('searchbox').press('ArrowUp')
  assert.ok(await button('Show more tasks').evaluate((el) => el.matches(':focus')))
  await page.keyboard.press('Enter')
  const tasks = picker.locator('.map-account-results button')
  await tasks.nth(53).waitFor()
  assert.ok(await tasks.nth(40).evaluate((el) => el.matches(':focus')))
  await reachable(tasks.nth(40))
  await page.keyboard.press('ArrowDown')
  assert.ok(await tasks.nth(41).evaluate((el) => el.matches(':focus')))
  await page.keyboard.press('Enter')
  await picker.waitFor({ state: 'hidden' })
  const clear = button('Clear task filter')
  const receipt = map.locator('.map-replay-message')
  await clear.waitFor()
  for (const [width, height, dock] of [
    [640, 360, 'right'],
    [390, 844, 'bottom'],
    [1280, 720, 'bottom'],
    [640, 360, 'right'],
  ]) {
    await resize(width, height)
    assert.equal(await map.getAttribute('data-dock'), dock)
    assert.ok((await map.locator('.team-map-viewport').boundingBox()).height >= 96)
    await reachable(clear)
    await reachable(receipt)
    await reachable(edge)
    await reachable(map.locator('.timeline-step[aria-current]'))
    assert.equal(await saved(), preference)
  }
  // A narrower, equally short window has no room for a side panel. Tab
  // should scroll the board, without passing behind the bottom drawer.
  await resize(390, 360)
  await clear.focus()
  await page.keyboard.press('Tab')
  await reachable(receipt)
  await edge.focus()
  await reachable(edge)
  await clear.press('Enter')
  assert.ok(await scope.evaluate((el) => el.matches(':focus')))
  await reachable(scope)
  await page.keyboard.press('Escape')
  await button('Replay messages').waitFor()
  assert.ok(await button('Replay messages').evaluate((el) => el.matches(':focus')))
})

test('Split chats fit both agent actions and a draft on a short screen, with scroll past extra context', async (t) => {
  const app = await workspace(t)
  if (!app) return
  const { page, edge, resize, button, ari, publish } = app
  await resize(640, 360)
  await edge.click()
  await button('Split chats').click()
  const split = page.getByRole('dialog', { name: 'Split chats' })
  const pane = split.getByRole('region', { name: 'Chat with Ari' })
  const draft = pane.getByRole('textbox', { name: 'Message Ari' })
  const send = pane.getByRole('button', { name: 'Send', exact: true })
  const picks = split.getByRole('group', { name: 'Choose chat' })
  await draft.waitFor()
  await reachable(draft)
  await draft.fill('Prepare the summary for review')
  await reachable(send)
  await reachable(button('Compose from Scout Park to Ari'))
  await picks.getByRole('button', { name: 'Scout Park' }).click()
  await reachable(split.getByRole('textbox', { name: 'Message Scout Park' }))
  await resize(390, 844)
  await picks.getByRole('button', { name: 'Ari' }).click()
  await resize(640, 360)
  assert.equal(await draft.inputValue(), 'Prepare the summary for review')
  ari.queuePaused = true
  await publish()
  await pane.getByText('Agent queue paused').waitFor()
  const body = pane.locator('.rd-body')
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await body.hover()
  await page.mouse.wheel(0, 500)
  await page.waitForFunction(() => document.querySelector('[data-split-chat="a"]').scrollTop > 0)
  await reachable(draft)
  await reachable(send)
  await page.keyboard.press('Escape')
  await split.waitFor({ state: 'hidden' })
  await reachable(button('Split chats'))
  assert.ok(await button('Split chats').evaluate((el) => el.matches(':focus')))
})
