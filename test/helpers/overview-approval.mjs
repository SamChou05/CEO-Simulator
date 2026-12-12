import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { workspaceBundle } from './workspace-bundle.mjs'

// Render the production entry point over the real coordinator snapshot.
// Only the transport is substituted. Reject any extra action, body, or
// destination before it can reach the isolated coordinator.
export async function approveFromOverview(t, relay, expected) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.diagnostic('Chromium unavailable. Running only the coordinator approval and retry.')
    return Promise.all([relay.action(expected), relay.action(expected)])
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 820 } })
  page.setDefaultTimeout(5000)
  const errors = []
  const sent = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (pathname === '/relay.svg')
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: readFileSync(new URL('../../public/relay.svg', import.meta.url)),
      })
    if (pathname === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (pathname === '/api/action') {
      const action = request.postDataJSON()
      if (action.type === 'history') return route.fulfill({ json: { result: await relay.action(action) } })
      const { key, ...review } = action
      if (
        !sent.length &&
        key &&
        review.type === 'resolve' &&
        review.id === expected.id &&
        review.project === expected.project &&
        review.answer === expected.answer
      ) {
        sent.push(action)
        // The same request reaching the host twice must release QA once.
        try {
          const [result, replay] = await Promise.all([relay.action(action), relay.action(action)])
          assert.deepEqual(result, replay)
          return route.fulfill({ json: { result } })
        } catch (error) {
          errors.push(error.message)
          return route.fulfill({ status: 409, json: { error: error.message } })
        }
      }
      errors.push('Unexpected action: ' + action.type)
    } else errors.push('Unexpected request: ' + pathname)
    await route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((snapshot) => {
    window.EventSource = class {
      set onmessage(fn) {
        fn({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  }, relay.snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  const decisions = page.getByRole('region', { name: 'Needs you' }).locator('.ov-main')
  await decisions.first().waitFor()
  assert.equal(await decisions.count(), 1)
  assert.match(await decisions.innerText(), /Web · Client/)
  assert.match(await decisions.innerText(), /1 downstream task/)
  await decisions.click()
  const dialog = page.getByRole('dialog')
  const approve = dialog.getByRole('button', { name: 'Accept result', exact: true })
  await approve.waitFor()
  assert.match(await dialog.innerText(), /Implemented the sign-in link/)
  assert.match(await dialog.innerText(), /QA/)
  assert.equal(sent.length, 0)
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().type === 'resolve',
  )
  await approve.click()
  const receipt = await response
  assert.deepEqual(errors, [])
  assert.equal(receipt.status(), 200)
  assert.equal(sent.length, 1)
  t.diagnostic('Overview showed one review, its result and downstream QA. Accepted once through Chromium.')
}
