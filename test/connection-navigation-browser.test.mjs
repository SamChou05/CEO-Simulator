import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(id, name) {
  return {
    id,
    name,
    cwd: '/repos/' + id,
    branch: 'main',
    workers: [
      {
        id: 'agent',
        name: 'Luna',
        role: 'Plan',
        skin: 1,
        chat: [{ id: 'reply', at: 123456, role: 'agent', text: 'Private-' + id }],
      },
    ],
    brief: { goals: '', constraints: '', conventions: '' },
    events: [],
    issues: [],
    messages: [],
    tasks: [],
    notes: [],
  }
}

test('Connection jumps to the right project for same-name projects and same worker IDs', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to check connection recovery')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({ offline: true, hasTouch: true })
  const errors = []
  const posts = []
  page.on('request', (r) => {
    if (r.method() === 'POST') posts.push(r.postDataJSON())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(4000)
  const south = project('south', 'Garden')
  const north = project('north', 'Garden')
  const origin = 'https://relay.invalid/'
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = request.url().slice(origin.length)
    if (!path)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === 'relay.svg') return route.fulfill({ status: 204 })
    if (path === 'api/state')
      return route.fulfill({ json: { online: false, signedIn: false, projects: [north, south] } })
    if (path === 'api/action') return route.fulfill({ json: { result: [] } })
    errors.push(request.url())
    return route.abort()
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (projects) =>
          this.onmessage({ data: JSON.stringify({ projects, online: false, signedIn: false }) })
      }
      close() {}
    }
  })
  await page.goto(origin)
  await page.evaluate(() => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'map', sidebar: true }))
    localStorage.setItem('relay:project', 'north')
  })
  const start = async () => {
    await page.addStyleTag({ content: bundle('.css') })
    await page.addScriptTag({ content: bundle('.js') })
    await page.waitForFunction(() => !!window.publish)
  }
  await start()
  const publish = (projects) => page.evaluate((rows) => window.publish(rows), projects)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await publish([south, north])
  await button('Settings').click()
  await button('Connection').click()
  await button('Open thread for Luna in Garden · /repos/south').click()
  await page.getByText('Private-south', { exact: true }).waitFor()
  await publish([north, south])
  const send = async (id) => {
    await page.getByText('Private-' + id, { exact: true }).waitFor()
    assert.equal(
      await page.getByText('Private-' + (id === 'north' ? 'south' : 'north'), { exact: true }).count(),
      0,
    )
    await page.getByRole('textbox', { name: 'Message Luna' }).fill('Queue only on ' + id)
    const post = page.waitForRequest((r) => r.url().endsWith('/api/action') && r.method() === 'POST')
    await button('Send').click()
    const body = (await post).postDataJSON()
    assert.equal(body.project, id)
    assert.equal(body.type, 'task')
    assert.equal(body.worker, 'agent')
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), id)
  }
  await send('south')
  await button('Close').click()
  await button('Settings').click()
  await button('Connection').click()
  await button('Open thread for Luna in Garden · /repos/north').click()
  await send('north')
  assert.deepEqual(
    posts.filter((x) => x.type === 'task').map((x) => x.project),
    ['south', 'north'],
  )
  assert.deepEqual(errors, [])
})
