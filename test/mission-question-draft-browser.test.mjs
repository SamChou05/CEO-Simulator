import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { missionFixture } from './mission-question-fixture.mjs'

async function harness(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, viewport: { width: 320, height: 568 } })
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('#root'))
      window.render = p => flushSync(()=>root.render(p ?
        <div className="app"><div className="shade panel-missions"><div className="modal">
          <Missions p={p} panel={{kind:'missions',id:p.missions[0].id}} snapshot={{online:true,signedIn:true,projects:[p]}} act={window.dispatch} />
        </div></div></div> : null))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const body = '<!doctype html><style>' + output('.css') + '</style><div id="root"></div>'
  const url = 'https://relay.invalid/'
  await context.route(url, (r) => r.fulfill({ contentType: 'text/html', body }))
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  return async function tab(dispatch) {
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(4000)
    await page.exposeFunction('dispatch', dispatch)
    const render = (p) => page.evaluate((p) => window.render(p), p)
    const button = (name) => page.getByRole('button', { name, exact: true })
    async function open(p) {
      await render(p)
      await button('Mission conversation').press('Enter')
      await page.getByText('Ask an agent', { exact: true }).press('Space')
    }
    async function load(p) {
      await page.goto(url)
      await page.addScriptTag({ content: output('.js') })
      await open(p)
    }
    return {
      page,
      open,
      render,
      load,
      button,
      stage: page.getByRole('combobox', { name: 'Stage', exact: true }),
      to: page.getByRole('combobox', { name: 'Recipient', exact: true }),
      text: page.getByRole('textbox', { name: 'Question' }),
      send: button('Send question'),
    }
  }
}

test('a draft stays with its project and mission, requires review after reassignment and never auto-sends', async (t) => {
  const tab = await harness(t)
  if (!tab) return
  const { view, p } = await missionFixture(t)
  const calls = []
  const ui = await tab((...args) => calls.push(args))
  const project = view()
  const stage = project.missions[0].steps[0].task
  await ui.load(project)
  await ui.to.selectOption('api')
  await ui.text.fill('Check only the selected release')
  await ui.render(null)
  await ui.open({ ...project, id: 'other' })
  assert.equal(await ui.text.inputValue(), '')
  await ui.render(null)
  await ui.open({ ...project, missions: [{ ...project.missions[0], id: 'other' }] })
  assert.equal(await ui.text.inputValue(), '')
  await ui.render(null)
  await ui.open(project)
  assert.equal(await ui.to.inputValue(), 'api')
  assert.equal(await ui.stage.inputValue(), stage)
  assert.equal(await ui.text.inputValue(), 'Check only the selected release')
  p.tasks[0].worker = 'web'
  p.workers[2].archived = true
  await ui.load(view())
  assert.equal(await ui.to.inputValue(), '')
  assert.equal(await ui.stage.inputValue(), '')
  assert.ok(await ui.send.isDisabled())
  await ui.stage.selectOption(stage)
  assert.ok(await ui.send.isDisabled())
  await ui.to.selectOption('web')
  assert.ok(await ui.send.isEnabled())
  await ui.load(view())
  assert.equal(await ui.to.inputValue(), 'web')
  assert.equal(await ui.text.inputValue(), 'Check only the selected release')
  assert.deepEqual(calls, [])
})

test('lost response survives reload and explicit retry reuses the original Coordinator receipt', async (t) => {
  const tab = await harness(t)
  if (!tab) return
  const { act, view, starts } = await missionFixture(t)
  const requests = []
  const ui = await tab(async (type, data) => {
    requests.push(data)
    const id = await act(type, data)
    if (requests.length === 1) throw Error('Lost response')
    return id
  })
  await ui.load(view())
  await ui.to.selectOption('api')
  await ui.text.fill('What passed?')
  await ui.send.press('Enter')
  await ui.page.getByText(/Lost response/).waitFor()
  await ui.load(view())
  assert.equal(await ui.text.inputValue(), 'What passed?')
  assert.equal(requests.length, 1)
  await ui.send.press('Space')
  await ui.button('Open last question receipt').waitFor()
  assert.deepEqual(requests, [requests[0], requests[0]])
  assert.equal(view().messages.length, 1)
  assert.equal(starts.length, 2)
  await ui.load(view())
  assert.equal(await ui.text.inputValue(), '')
  assert.equal(await ui.to.inputValue(), '')
})

test('late success after navigation clears only the sent version, even with another tab editing', async (t) => {
  const tab = await harness(t)
  if (!tab) return
  const { view, act } = await missionFixture(t)
  const sent = Promise.withResolvers()
  const release = Promise.withResolvers()
  const received = Promise.withResolvers()
  const a = await tab(async (type, data) => {
    const receipt = await act(type, data)
    sent.resolve(receipt)
    await release.promise
    received.resolve()
    return receipt
  })
  await a.load(view())
  await a.to.selectOption('api')
  await a.text.fill('Original question')
  const b = await tab(act)
  await b.load(view())
  assert.equal(await b.text.inputValue(), 'Original question')
  await a.send.press('Enter')
  const key = await sent.promise
  await a.render(null)
  await b.to.selectOption('web')
  await b.text.fill('Newer question')
  release.resolve()
  await received.promise
  await a.open(view())
  assert.equal(await a.text.inputValue(), 'Newer question')
  await b.load(view())
  assert.equal(await b.to.inputValue(), 'web')
  assert.equal(await b.text.inputValue(), 'Newer question')
  await b.text.fill('A further edit')
  await a.button('Use this draft').waitFor()
  assert.ok(await a.send.isDisabled())
  await a.text.fill('Reviewed edit')
  assert.ok(await a.send.isDisabled())
  await a.button('Use this draft').press('Enter')
  assert.equal(view().messages.length, 1)
  await a.send.press('Enter')
  await a.button('Open last question receipt').waitFor()
  const [latest, first] = view().messages
  assert.equal(first.id, key)
  assert.notEqual(latest.id, key)
  assert.equal(latest.to, 'web')
  assert.equal(latest.text, 'Reviewed edit')
})

test('restricted storage keeps the question editable in memory and warns about reload', async (t) => {
  const tab = await harness(t)
  if (!tab) return
  const { view, act } = await missionFixture(t)
  const ui = await tab(act)
  await ui.page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Blocked', 'SecurityError')
      },
    })
  })
  await ui.load(view())
  await ui.to.selectOption('api')
  await ui.text.fill('Temporary question')
  await ui.page.getByText(/Storage unavailable.*reload/).waitFor()
  await ui.render(null)
  await ui.open(view())
  assert.equal(await ui.text.inputValue(), 'Temporary question')
  assert.equal(await ui.to.inputValue(), 'api')
  await ui.load(view())
  assert.equal(await ui.text.inputValue(), '')
  assert.equal(view().messages.length, 0)
})
