import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const question = '  Please correct the dispatch note.\nKeep the client name.  '
const selected = 'Ship to Willow on Friday.'
const documentText = (page, position) =>
  page.getByRole('region', { name: 'Pane ' + position, exact: true }).getByLabel('Document text')
const saved = (page) => page.locator('.pane-saving').waitFor({ state: 'hidden' })

const requests = (page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('relay:pane-request:'))
      .map((key) => localStorage.getItem(key)),
  )

async function fixture(t) {
  const relay = relayServer('pane-recheck', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  context.setDefaultTimeout(5000)
  const sent = []
  await context.route('**/*', (route) => {
    const request = route.request()
    if (!request.url().startsWith(url + '/')) return route.abort()
    if (request.url() !== url + '/api/desks/pane-assist') return route.continue()
    const body = request.postDataJSON()
    sent.push(body)
    const { tab, revision, text } = body.panes[0]
    return route.fulfill({
      json: {
        result: {
          answer: 'Friday delivery.',
          citations: [{ tab, revision, quote: text }],
          edits: [{ tab, revision, before: text, after: 'Willow delivery on Friday.' }],
          commands: [],
        },
      },
    })
  })
  const page = await context.newPage()
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(page, 'Split right').click()
  for (const position of [1, 2]) {
    const pane = page.getByRole('region', { name: 'Pane ' + position, exact: true })
    await button(pane, 'Open tab').click()
    await button(pane, 'Document').click()
    await documentText(page, position).fill(position === 1 ? 'Private order' : selected)
    await saved(page)
  }
  const peer = await context.newPage()
  await peer.goto(url + '/#personal')
  assert.equal(await documentText(peer, 2).inputValue(), selected)
  const dialog = page.getByRole('dialog', { name: 'Ask across panes' })
  await button(page, 'Ask across panes').click()
  await dialog.getByRole('textbox').fill(question)
  await dialog.getByRole('checkbox', { name: /Include Pane 2/ }).check()
  await button(dialog, 'Ask Relay').click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  assert.deepEqual(
    sent[0].panes.map((p) => p.text),
    [selected],
  )
  // The peer's save commits to real IndexedDB before the reviewer gets a notification.
  await peer.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage
    BroadcastChannel.prototype.postMessage = function (data) {
      if (!this.name.startsWith('relay:pane-')) return post.call(this, data)
    }
  })
  return { page, peer, dialog, sent }
}

test('closing a review after a missed source change retains the question without approval or replay', async (t) => {
  const { page, peer, dialog, sent } = await fixture(t)
  const correction = 'Deliver to Willow next Tuesday.'
  await documentText(peer, 2).fill(correction)
  await saved(peer)
  assert.ok(await button(dialog, 'Apply selected').isEnabled())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await requests(page), [question])
  await page.reload()
  assert.equal(await documentText(page, 2).inputValue(), correction)
  await button(page, 'Ask across panes').click()
  await dialog.getByText('Unfinished requests (1)').click()
  await button(dialog, 'Resume request').click()
  await button(dialog, 'Resume request').waitFor({ state: 'hidden' })
  assert.equal(await dialog.getByRole('textbox').inputValue(), question)
  assert.equal(await dialog.locator('input:checked').count(), 0)
  assert.ok(await button(dialog, 'Ask Relay').isDisabled())
  assert.equal(sent.length, 1)
})

test('a missed update in an excluded pane does not preserve a completed request', async (t) => {
  const { page, peer, dialog, sent } = await fixture(t)
  await documentText(peer, 1).fill('Private correction')
  await saved(peer)
  await button(dialog, 'Close pane review').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await requests(page), [])
  assert.equal(await documentText(peer, 2).inputValue(), selected)
  assert.equal(sent.length, 1)
})
