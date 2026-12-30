import { chromium } from 'playwright'
import { makeProject } from '../../server/store.mjs'
import { workspaceBundle } from './workspace-bundle.mjs'

export async function chatProject(t, configure = () => {}) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1320, height: 820 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const p = makeProject('Garden', '/fixture', 'main')
  const agent = (id, name, role, skin) => ({ id, name, role, skin, chat: [] })
  const ari = agent('a', 'Ari', 'Engineer', 0)
  const scout = agent('s', 'Scout Park', 'Reviewer', 3)
  const first = agent('peer-111111', 'Morgan', 'Planner', 1)
  const second = agent('peer-222222', 'Morgan', 'Writer', 4)
  p.workers = [
    ari,
    scout,
    first,
    second,
    { ...agent('old', 'Old', 'Retired', 2), archived: true },
    { ...agent('text', 'Text', 'Text only', 3), provider: 'claude' },
  ]
  configure({ p, ari, scout, first, second })
  const state = { projects: [p], online: true, signedIn: true, models: [] }
  const actions = []
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (path === '/api/action') {
      const data = route.request().postDataJSON()
      actions.push(data)
      const id = 'received-' + actions.length
      if (data.type === 'message') p.messages.unshift({ ...data, id, at: Date.now(), state: 'sent' })
      return route.fulfill({ json: { result: id } })
    }
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    localStorage.setItem('relay:view', 'map')
    window.EventSource = class {
      set onmessage(callback) {
        window.publish = (next) => callback({ data: JSON.stringify(next) })
        window.publish(s)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  // The injected script schedules React's first commit. A keyboard shortcut
  // sent before the project mounts cannot reach its handlers.
  await page.locator('.app').waitFor({ state: 'visible' })
  const publish = () => page.evaluate((s) => window.publish(s), state)
  const button = (name) => page.getByRole('button', { name, exact: true })
  return { page, p, ari, scout, first, second, actions, errors, publish, button }
}
