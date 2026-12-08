// Offline production UI. All actions, including the path listing, are mocked.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const draft = Array.from({ length: 70 }, (_, i) => 'Step ' + i + '. Check the keyboard layout.').join('\n')
const button = (root, name) => root.getByRole('button', { name, exact: true })
const input = (page, name) => page.getByRole('textbox', { name: 'Message ' + name, exact: true })

function work({ ari, scout, p }) {
  ari.run = { key: 'run', turn: 'first', task: 'current' }
  p.tasks.push(
    { id: 'current', title: 'Fix keyboard navigation', worker: ari.id, status: 'working', deps: [], at: 2 },
    { id: 'next', title: 'Review tests', worker: ari.id, status: 'queued', deps: [], at: 3 },
  )
  p.messages.push({
    id: 'note',
    from: ari.id,
    to: scout.id,
    kind: 'message',
    text: 'Ready?',
    at: 4,
    state: 'received',
  })
}

async function fits(el) {
  await el.page().waitForFunction(
    (field) => {
      const pane = field.closest('[data-split-chat]') ?? field.closest('.rd-drawer')
      const box = pane.getBoundingClientRect()
      const composer = field.closest('.rd-composer')
      return (
        [
          ...composer.querySelectorAll(
            'textarea,button.rd-send,.rd-command-popup,.rd-send-mode,[role="status"]',
          ),
        ].every((control) => {
          const rect = control.getBoundingClientRect()
          return (
            rect.top >= box.top - 1 &&
            rect.bottom <= box.bottom + 1 &&
            rect.left >= box.left - 1 &&
            rect.right <= box.right + 1
          )
        }) && composer.scrollWidth <= composer.clientWidth + 1
      )
    },
    await el.elementHandle(),
  )
}

test('a larger composer preserves the textarea, native size, selection, queue order and send shortcut', async (t) => {
  const app = await chatProject(t, work)
  if (!app) return
  const { page, p, ari, errors, actions } = app
  await page.evaluate(() => localStorage.setItem('relay:send', 'mod'))
  await button(page, 'Open Ari conversation').click()
  const field = input(page, ari.name)
  const grow = button(page, 'Expand composer')
  const restore = button(page, 'Restore composer')
  const storage = () =>
    page.evaluate((key) => localStorage.getItem(key), 'relay:draft:' + p.id + ':' + ari.id)
  await button(page, 'Queue next').click()
  await field.fill(draft)
  const raw = await storage()
  const original = await field.elementHandle()
  await field.evaluate((el) => {
    el.style.height = '98px'
    el.setSelectionRange(14, 127, 'backward')
  })
  const check = async () => {
    assert.deepEqual(
      await field.evaluate(
        (el, original) => [
          el === original,
          el === document.activeElement,
          el.selectionStart,
          el.selectionEnd,
          el.selectionDirection,
        ],
        original,
      ),
      [true, true, 14, 127, 'backward'],
    )
    assert.equal(await storage(), raw)
    assert.equal(await button(page, 'Queue next').getAttribute('aria-pressed'), 'true')
  }
  await grow.click()
  await check()
  assert.ok((await field.boundingBox()).height > 180)
  assert.equal(await restore.getAttribute('aria-controls'), await field.getAttribute('id'))
  assert.equal(await restore.getAttribute('aria-expanded'), 'true')
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  assert.ok(await restore.isVisible())
  await field.press('Escape')
  await check()
  assert.equal((await field.boundingBox()).height, 98)
  await field.press('Tab')
  assert.ok(await grow.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await check()
  await field.evaluate((el) => {
    el.setSelectionRange(el.value.length, el.value.length)
    el.scrollTop = el.scrollHeight
  })
  await restore.click()
  assert.ok(await field.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 1))
  await field.evaluate((el) => (el.scrollTop = 180))
  await grow.click()
  assert.equal(await field.evaluate((el) => el.scrollTop), 180)
  await restore.click()
  await grow.click()
  await field.press('Enter')
  assert.equal(await field.inputValue(), draft + '\n')
  assert.deepEqual(actions, [])
  await field.press('ControlOrMeta+Enter')
  await page.waitForFunction((field) => field.value === '', original)
  assert.equal(actions.length, 1)
  const { type, worker, title, next } = actions[0]
  assert.deepEqual(
    { type, worker, title, next },
    { type: 'task', worker: ari.id, title: draft + '\n', next: true },
  )
  assert.deepEqual(errors, [])
})

test('expanded phone composer retains command and path pickers, giving them Escape first', async (t) => {
  const app = await chatProject(t, work)
  if (!app) return
  const { page, p, ari, errors, actions, publish } = app
  const calls = []
  await page.route('**/api/action', async (route) => {
    const data = route.request().postDataJSON()
    if (data.type !== 'listFiles') return route.fallback()
    calls.push(data.query)
    const files = [{ path: 'src/one.ts' }, { path: 'src/two.ts' }]
    return route.fulfill({
      json: { result: { branch: p.branch, checkoutId: 'a'.repeat(43), files, truncated: false } },
    })
  })
  await button(page, 'Open Ari conversation').click()
  await page.setViewportSize({ width: 320, height: 568 })
  const field = input(page, ari.name)
  const grow = button(page, 'Expand composer')
  const restore = button(page, 'Restore composer')
  await field.fill('/connect Morgan')
  await field.press('ArrowDown')
  const selected = page.getByRole('option', { selected: true })
  await grow.click()
  await fits(field)
  assert.match(await selected.innerText(), /Morgan · 111111/)
  await field.press('Escape')
  assert.equal(await selected.count(), 0)
  assert.equal(await field.inputValue(), '/connect Morgan')
  await field.press('Escape')
  assert.ok(await grow.isVisible())
  await field.fill('Inspect ')
  await field.pressSequentially('@file:')
  await selected.waitFor()
  await field.press('ArrowDown')
  await grow.click()
  assert.equal(await selected.innerText(), 'src/two.ts')
  await fits(field)
  await restore.click()
  assert.equal(await selected.innerText(), 'src/two.ts')
  await grow.click()
  await field.press('Enter')
  assert.equal(await field.inputValue(), 'Inspect src/two.ts')
  await field.pressSequentially(' @file:')
  await selected.waitFor()
  await field.press('Escape')
  assert.ok(await restore.isVisible())
  assert.equal(await selected.count(), 0)
  await field.press('Escape')
  assert.ok(await grow.isVisible())
  await field.fill('/')
  await field.press('ArrowUp')
  await grow.click()
  assert.match(await selected.innerText(), /profile/)
  assert.ok(
    await selected.evaluate((el) => {
      const list = el.parentElement.getBoundingClientRect()
      const item = el.getBoundingClientRect()
      return item.top >= list.top - 1 && item.bottom <= list.bottom + 1
    }),
  )
  ari.run.turn = 'new'
  await publish()
  const warning = page.getByText(/Turn changed/)
  await warning.waitFor()
  await restore.click()
  await fits(field)
  const message = await warning.boundingBox()
  assert.ok(message.y + message.height <= (await page.locator('.rd-command-popup').boundingBox()).y)
  assert.deepEqual(calls, ['', ''])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('split chat composer sizes stay independent across swaps, phone widths and stale turn warnings', async (t) => {
  const app = await chatProject(t, work)
  if (!app) return
  const { page, ari, scout, publish, errors, actions } = app
  const map = page.locator('.team-map')
  await button(map, 'Messages').click()
  await map.locator('.team-map-link').click()
  await button(page, 'Split chats').click()
  const left = page.getByRole('region', { name: 'Chat with Ari' })
  const right = page.getByRole('region', { name: 'Chat with Scout Park' })
  const a = input(page, ari.name)
  const b = input(page, scout.name)
  await b.fill('A separate draft')
  await a.fill(draft)
  await button(left, 'Expand composer').click()
  assert.ok((await a.boundingBox()).height > (await b.boundingBox()).height * 2)
  await button(page, 'Swap sides').click()
  assert.ok(await button(left, 'Restore composer').isVisible())
  assert.ok(await button(right, 'Expand composer').isVisible())
  assert.equal(await b.inputValue(), 'A separate draft')
  await a.focus()
  await page.setViewportSize({ width: 320, height: 568 })
  await fits(a)
  assert.ok((await a.boundingBox()).height > 100)
  ari.run.turn = 'different'
  await publish()
  await left.getByText(/Turn changed/).waitFor()
  await fits(a)
  assert.ok(await button(left, 'Send').isDisabled())
  await page.setViewportSize({ width: 750, height: 360 })
  await fits(a)
  assert.equal(await a.inputValue(), draft)
  await a.press('Escape')
  assert.ok(await button(left, 'Expand composer').isVisible())
  assert.ok(await button(left, 'Send').isDisabled())
  await button(left, 'Queue last').click()
  await button(left, 'Expand composer').click()
  await fits(a)
  assert.equal(await button(left, 'Queue last').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
