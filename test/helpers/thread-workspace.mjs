import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { workspaceBundle } from './workspace-bundle.mjs'

// IDs and names collide. Only the project and actual conversation identify the thread.
export function project(name, demo = false) {
  const chat = [{ id: 'reply', role: 'agent', text: 'Private reply for ' + name, at: 100 }]
  return {
    id: name.toLowerCase(),
    name,
    demo,
    branch: 'main',
    workers: [{ id: 'qa', name: 'Morgan', role: 'Engineer', skin: 1, chat }],
    tasks: [],
    messages: [],
    issues: [],
    events: [],
    notes: [],
    brief: { goals: '', constraints: '', conventions: '' },
  }
}

export async function workspace(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for recent threads')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true })
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 850 },
  })
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  const origin = 'https://relay.invalid/'
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script src="/app.js"></script>',
      })
    if (url === origin + 'app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
    if (url === origin + 'app.js')
      return route.fulfill({ contentType: 'application/javascript', body: output('.js') })
    if (url === origin + 'relay.svg') return route.fulfill({ status: 204 })
    errors.push(url)
    return route.abort()
  })
  await context.addInitScript(() => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (projects) =>
          handler({ data: JSON.stringify({ online: true, signedIn: true, projects }) })
      }
      close() {}
    }
  })
  context.setDefaultTimeout(4000)
  const page = await context.newPage()
  await page.goto(origin)
  return page
}
