import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('checkout shortcut storage binds each action to its displayed server', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview shortcut tests')
  }
  t.after(() => browser.close())
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: root,
      contents: `
        import { createElement, useLayoutEffect } from 'react'
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { shortcutOrigin, useShortcutStorage } from './src/preview/shortcutStorage'
        const root = createRoot(document.querySelector('main'))
        function Probe({ keyName, revision }) {
          const api = useShortcutStorage(keyName, 'HTTP://LOCALHOST:5173/private?token=x#secret', revision)
          useLayoutEffect(() => { window.api = api })
          return null
        }
        window.parseOrigin = shortcutOrigin
        window.load = (revision, keyName = 'one') =>
          flushSync(() => root.render(createElement(Probe, { keyName, revision })))
        window.load(1)
      `,
    },
  })
  const relay = 'http://127.0.0.1:49311/'
  const context = await browser.newContext({ offline: true })
  context.setDefaultTimeout(4000)
  await context.route(relay, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main></main><script>' + outputFiles[0].text + '</script>',
    }),
  )
  const page = await context.newPage()
  await page.goto(relay)
  const first = 'http://localhost:5173/'
  const other = 'http://127.0.0.1:5174/'
  const stored = () => page.evaluate(() => localStorage.getItem('one'))
  const rejected = [
    'http://@localhost:5173/',
    'http://user:password@localhost:5173/',
    'http://127.1:5173/',
    'https://localhost:49311/',
    'https://example.invalid/',
  ]
  assert.ok(await page.evaluate((urls) => urls.every((url) => !window.parseOrigin(url)), rejected))
  await page.evaluate(() => window.api.save())
  await page.waitForFunction(() => !!window.api.saved && !window.api.pending)
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { one: first })
  assert.equal(await page.evaluate(() => window.api.warning), '')

  // Same document, so there is no storage event before these actions.
  const used = await page.evaluate(async (url) => {
    localStorage.setItem('one', url)
    const shown = window.api
    const result = shown.useUrl()
    await shown.forget()
    return result
  }, other)
  assert.equal(used, undefined)
  assert.equal(await stored(), other)
  await page.waitForFunction(() => !!window.api.warning)
  assert.equal(await page.evaluate(() => window.api.canSave), false)

  const peer = await context.newPage()
  await peer.goto(relay)
  await page.evaluate(() => window.load(2))
  assert.equal(await page.evaluate(() => window.api.canSave), true)
  await peer.evaluate(() => localStorage.removeItem('one'))
  await page.waitForFunction(() => !window.api.saved)
  await page.evaluate(() => window.api.save())
  assert.equal(await stored(), null)

  // Release the lock only after an intervening checkout or durable value change.
  for (const action of ['save', 'forget']) {
    await page.evaluate((url) => localStorage.setItem('one', url), other)
    await page.reload()
    await page.evaluate(async (action) => {
      const held = Promise.withResolvers()
      const gate = Promise.withResolvers()
      window.release = gate.resolve
      navigator.locks.request('one', () => {
        held.resolve()
        return gate.promise
      })
      await held.promise
      window.writing = window.api[action]()
    }, action)
    await page.waitForFunction(() => window.api.pending)
    await page.evaluate((action) => {
      if (action === 'forget') localStorage.setItem('one', 'http://localhost:5175/')
      else {
        window.load(2, 'two')
        window.load(3)
      }
      window.release()
      return window.writing
    }, action)
    assert.equal(await stored(), action === 'forget' ? 'http://localhost:5175/' : other)
  }

  await page.reload()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined })
    return window.api.forget()
  })
  await page.waitForFunction(() => /storage unavailable/i.test(window.api.warning))
  assert.equal(await stored(), 'http://localhost:5175/')

  for (const raw of [...rejected, first + '?', first + '#', first + 'private', first.slice(0, -1)]) {
    await page.evaluate((url) => localStorage.setItem('one', url), raw)
    await page.reload()
    assert.ok(await page.evaluate(() => window.api.invalid && !window.api.saved && !window.api.useUrl()))
  }
  await page.evaluate(() => window.api.forget())
  assert.equal(await stored(), null)
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Denied', 'SecurityError')
      },
    })
    window.load(2)
  })
  assert.match(await page.evaluate(() => window.api.warning), /storage unavailable/i)
  assert.equal(await page.evaluate(() => window.api.canSave), false)
})
