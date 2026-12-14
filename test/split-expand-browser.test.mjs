// Production split view with an offline project. No provider or sends.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function review(t, namesakes = false) {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    if (namesakes) {
      ari.name = scout.name = 'Morgan'
      ari.id = 'agent-456789'
      scout.id = 'agent-123456'
    }
    p.messages.push({
      id: 'review',
      from: ari.id,
      to: scout.id,
      state: 'acted',
      kind: 'message',
      at: 100,
      text: 'Ready for review',
    })
    for (const worker of [ari, scout]) {
      for (let i = 1; i <= 18; i++) {
        worker.chat.push({
          id: worker.id + i,
          at: 100 + i,
          role: 'assistant',
          text:
            'Review step ' +
            i +
            ' — Check that a retry does not repeat a successful submission. Keep the fields editable when the receipt is unavailable.\n\n' +
            '```ts\nconst receipt = await submit(input, { key: draft.requestId, retry: false })\n```',
        })
      }
    }
  })
  if (!app) return
  const { page, button, errors, actions, ari, scout } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const dialog = page.getByRole('dialog', { name: 'Split chats' })
  await dialog.waitFor()
  const chat = (w) => dialog.locator('[data-split-chat="' + w.id + '"]')
  const a = chat(ari)
  const b = chat(scout)
  const editor = (pane) => pane.locator('.rd-composer textarea')
  await editor(a).fill('Check retries')
  await editor(b).fill('Review the receipt')
  const choose = (name) => dialog.getByRole('group', { name: 'Choose chat' }).getByRole('button', { name })
  const exchange = dialog.getByRole('complementary', { name: 'Agent exchange' })
  return { ...app, dialog, a, b, editor, choose, exchange }
}

const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
const width = async (locator) => (await locator.boundingBox()).width
const position = (row) =>
  row.evaluate((el) => el.getBoundingClientRect().top - el.closest('.rd-body').getBoundingClientRect().top)

test('expand one split chat, change agent and restore widths, drafts, scroll and search', async (t) => {
  const app = await review(t)
  if (!app) return
  const { page, dialog, button, a, b, editor, choose } = app
  await page.setViewportSize({ width: 850, height: 720 })
  const divider = dialog.getByRole('separator', { name: 'Resize chats' })
  await divider.press('ArrowRight')
  await button('Swap sides').click()
  const prior = await width(a)
  const target = a.locator('.rd-chat').nth(8)
  await target.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const offset = await position(target)
  const code = target.locator('pre')
  await code.evaluate((el) => (el.scrollLeft = 88))
  assert.equal(await code.evaluate((el) => el.scrollLeft), 88)
  await editor(b).press('ControlOrMeta+f')
  const search = b.getByRole('textbox', { name: 'Find in chat' })
  await search.fill('Review step 6')
  await b.locator('.rd-find-hit').waitFor()
  const expand = button('Expand chat with Ari')
  const restore = button('Restore split chats')
  await expand.press('Enter')
  assert.ok(await focused(restore))
  assert.ok((await width(a)) >= (await width(dialog)) - 2)
  assert.equal(await b.isVisible(), false)
  assert.equal(await divider.isVisible(), false)
  assert.ok(Math.abs((await position(target)) - offset) < 2)
  await choose('Scout Park').press('Enter')
  assert.equal(await search.inputValue(), 'Review step 6')
  await b.locator('.rd-find-hit').waitFor()
  assert.equal(await editor(b).inputValue(), 'Review the receipt')
  await search.press('Escape')
  assert.equal(await search.isVisible(), false)
  assert.ok(await restore.isVisible())
  await button('Compose from Scout Park to Ari').click()
  await page.getByRole('dialog', { name: 'New message' }).waitFor()
  await page.keyboard.press('Escape')
  await restore.waitFor()
  await choose('Ari').click()
  assert.equal(await editor(a).inputValue(), 'Check retries')
  assert.ok(Math.abs((await position(target)) - offset) < 2)
  await choose('Ari').press('Escape')
  assert.ok(await focused(expand))
  assert.equal(await width(a), prior)
  assert.equal(await code.evaluate((el) => el.scrollLeft), 88)
  assert.ok(Math.abs((await position(target)) - offset) < 2)
  assert.equal(await divider.getAttribute('aria-valuenow'), '52')
  assert.ok((await a.boundingBox()).x > (await b.boundingBox()).x)
  await editor(b).press('ControlOrMeta+f')
  await search.fill('step 11')
  await button('Expand chat with Scout Park').click()
  await restore.click()
  assert.equal(await search.inputValue(), 'step 11')
})

test('restore a searched Exchange, keep a pinned pair and cross phone widths without losing drafts', async (t) => {
  const app = await review(t)
  if (!app) return
  const { page, dialog, button, a, b, editor, choose, exchange } = app
  await page.setViewportSize({ width: 1440, height: 850 })
  await button('Pin split chats').click()
  await button('Exchange').click()
  const handle = dialog.getByRole('separator', { name: 'Resize Exchange from left' })
  await handle.press('ArrowLeft')
  const before = await width(exchange)
  await button('Find in conversation').click()
  const search = exchange.getByRole('searchbox')
  await search.fill('Ready')
  await exchange.locator('mark').waitFor()
  await button('Expand chat with Scout Park').click()
  assert.equal(await handle.isVisible(), false)
  assert.equal(await exchange.isVisible(), false)
  assert.equal(await button('Exchange').getAttribute('aria-expanded'), 'false')
  assert.ok((await width(b)) >= (await width(dialog)) - 2)
  await button('Restore split chats').press('Enter')
  assert.ok(await focused(button('Expand chat with Scout Park')))
  assert.equal(await search.inputValue(), 'Ready')
  assert.equal(await width(exchange), before)
  await page.setViewportSize({ width: 1110, height: 700 })
  await button('Expand chat with Ari').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await dialog.locator(':scope > .split-picks').waitFor()
  assert.equal(await button('Restore split chats').count(), 0)
  await choose('Scout Park').click()
  assert.equal(await editor(b).inputValue(), 'Review the receipt')
  await page.setViewportSize({ width: 1110, height: 700 })
  await button('Restore split chats').click()
  assert.equal(await editor(a).inputValue(), 'Check retries')
  assert.equal(await search.inputValue(), 'Ready')
  assert.ok(await button('Unpin split chats').isVisible())
  await page.setViewportSize({ width: 1440, height: 850 })
  assert.equal(await width(exchange), before)
  await button('Expand chat with Ari').click()
  await button('Exchange').click()
  await exchange.waitFor()
  assert.equal(await search.inputValue(), 'Ready')
  await button('Close split chats').click()
  await button('Split chats').click()
  await button('Expand chat with Ari').waitFor()
  assert.ok(await b.isVisible())
  assert.equal(await exchange.isVisible(), false)
})

test('the expanded switcher distinguishes namesakes and closes on a stale pair', async (t) => {
  const app = await review(t, true)
  if (!app) return
  const { page, dialog, button, a, b, editor, choose, scout, publish } = app
  await page.setViewportSize({ width: 850, height: 480 })
  await button('Expand chat with Morgan · 456789').click()
  await choose('Morgan · 123456').click()
  assert.equal(await a.isVisible(), false)
  assert.equal(await editor(b).inputValue(), 'Review the receipt')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(await dialog.locator('.split-top').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const tags = dialog.locator('.split-top .split-identity small')
  assert.equal(await tags.count(), 6)
  assert.ok(
    await tags.evaluateAll((nodes) =>
      nodes.every((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1),
    ),
  )
  scout.accountId = 'changed'
  await publish()
  await dialog.getByText(/This pair changed/).waitFor()
  assert.equal(await button('Restore split chats').count(), 0)
  assert.equal(await dialog.getByRole('textbox').count(), 0)
})
