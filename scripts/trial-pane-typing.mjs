// Offline production build. Report local timings for comparison, without
// treating animation frames as proof of paint or a cross-machine speed target.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

const relay = relayServer('pane-typing', { built: true })
let browser
try {
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  context.setDefaultTimeout(10000)
  await context.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort(),
  )
  const page = await context.newPage()
  const pane = (window, n) => window.getByRole('region', { name: 'Pane ' + n, exact: true })
  const documentAt = (window, n) => pane(window, n).getByLabel('Document text', { exact: true })
  const saved = () => page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(pane(page, 1), 'Split right').click()
  for (const n of [2, 1]) await button(pane(page, n), 'Split below').click()
  const docs = [1, 2, 3, 4].map((n) =>
    ('Pane ' + n + ' · Shipping plan for the café. Confirm access and pickup times.\n').repeat(1200),
  )
  for (const [i, text] of docs.entries()) {
    await button(pane(page, i + 1), 'Open tab').click()
    await button(pane(page, i + 1), 'Document').click()
    await documentAt(page, i + 1).fill(text)
    await saved()
  }
  const peer = await context.newPage()
  await peer.goto(url + '/#personal')
  assert.equal(await documentAt(peer, 4).inputValue(), docs[3])
  await page.bringToFront()
  const editor = documentAt(page, 4)
  await editor.focus()
  await editor.evaluate((el) => {
    el.setSelectionRange(el.value.length, el.value.length)
    window.framesAfterInput = []
    el.addEventListener('input', () => {
      const start = performance.now()
      requestAnimationFrame(() => window.framesAfterInput.push(performance.now() - start))
    })
  })
  const addition = 'Check Friday delivery with the floor lead. '.repeat(4)
  await page.keyboard.type(addition, { delay: 12 })
  await saved()
  await page.waitForFunction((length) => window.framesAfterInput.length === length, addition.length)
  const timings = await page.evaluate(() => window.framesAfterInput.sort((a, b) => a - b))
  docs[3] += addition
  await poll(
    async () => (await documentAt(peer, 4).inputValue()) === docs[3],
    'peer received exact final text',
  )
  await page.reload()
  for (const [i, text] of docs.entries()) {
    assert.ok((await documentAt(page, i + 1).inputValue()) === text, 'Pane ' + (i + 1) + ' survived reload')
  }
  const quantile = (fraction) => Math.round(timings[Math.ceil(timings.length * fraction) - 1] * 10) / 10
  console.log({
    initialLength: docs[0].length,
    inputs: timings.length,
    medianMs: quantile(0.5),
    p95Ms: quantile(0.95),
    maxMs: quantile(1),
  })
} finally {
  await relay.cleanup(browser)
}
