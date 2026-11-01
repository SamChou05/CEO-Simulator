// Production UI + real coordinator with in-memory SQLite. No checkout or provider.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chromium } from 'playwright'
import { Coordinator } from '../../server/coordinator.mjs'
import { Store, makeProject } from '../../server/store.mjs'
import { workspaceBundle } from './workspace-bundle.mjs'

export async function start(t, recovered = false) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Garden', '/fixture', 'main')
  project.paused = true
  db.save(project)
  const relay = new Coordinator(db, new EventEmitter())
  const [p] = relay.projects
  const desktop = { width: 1366, height: 844 }
  const page = await browser.newPage({
    offline: true,
    viewport: desktop,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(6000)
  const errors = []
  const actions = []
  const requests = []
  const control = {}
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state')
      return control.disconnected ? route.abort() : route.fulfill({ json: relay.snapshot() })
    if (path === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (path !== '/api/action') return route.abort()
    const action = route.request().postDataJSON()
    actions.push(action.type)
    try {
      assert.ok(
        [
          'worker',
          'completionRule',
          'createCompletionRules',
          'startFirstTask',
          'task',
          'editTask',
          'resolve',
          'launchMission',
        ].includes(action.type),
      )
      const result = await relay.action(action)
      if (
        action.type === 'task' ||
        action.type === 'launchMission' ||
        action.type === 'createCompletionRules'
      ) {
        requests.push(action)
        if (requests.length === 1 && control.delay) {
          control.started.resolve()
          await control.delay.promise
        }
        if (requests.length === 1 && control.lose) return route.abort()
      }
      return route.fulfill({ json: { result } })
    } catch (e) {
      errors.push(e.message)
      return route.fulfill({ status: 400, json: { error: e.message } })
    }
  })
  async function load(seed = false) {
    await page.goto('https://relay.invalid/')
    await page.evaluate(
      ([initial, recovered]) => {
        if (recovered) {
          const p = initial.projects[0]
          sessionStorage.setItem(
            'relay:first-task:' + JSON.stringify([p.id, p.cwd]),
            JSON.stringify({
              key: 'unconfirmed',
              text: 'Do not repeat',
              expectedDefaults: {
                model: '',
                effort: '',
                workerLimit: 0,
                isolated: false,
                defaultReview: false,
              },
            }),
          )
        }
        const key = 'relay:map:v1:' + JSON.stringify([initial.projects[0].id, false, null])
        sessionStorage.setItem(key, JSON.stringify({ layer: 'Files' }))
        window.EventSource = class {
          set onmessage(callback) {
            window.publish = (s) => callback({ data: JSON.stringify(s) })
            window.publish(initial)
          }
          close() {}
        }
      },
      [relay.snapshot(), seed],
    )
    await page.addStyleTag({ content: bundle('.css') })
    await page.addScriptTag({ content: bundle('.js') })
  }
  await load(recovered)
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const click = (name) => button(name, dialog).click()
  const assignment = page.getByRole('textbox', { name: 'First assignment', exact: true })
  const expected = page.getByRole('textbox', { name: 'Expected result', exact: true })
  const shortcut = button('Preview Build and review trio')
  const form = page.locator('.first-assignment')
  const map = page.locator('.team-map')
  const all = button('All', map)
  return {
    page,
    reload: () => load(),
    p,
    relay,
    errors,
    actions,
    requests,
    control,
    desktop,
    dialog,
    click,
    button,
    assignment,
    expected,
    shortcut,
    form,
    map,
    all,
  }
}
