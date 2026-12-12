import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { missionFixture } from './mission-question-fixture.mjs'

async function mount(page) {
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
    import './src/office.css'
    import {Details} from './src/Details'
    import Missions from './src/missions/Missions'
    import {TeamMap} from './src/office/TeamMap'
    import {missionScope} from './src/missions/scope'
    const root=createRoot(document.querySelector('#root'))
    window.routes=[]
    const open=panel=>window.routes.push(panel)
    window.render=({snapshot,map})=>{
      const [p]=snapshot.projects
      flushSync(()=>root.render(map==='receipt' ?
       <div className="app"><div className="shade panel-message"><div className="modal">
         <Details p={p} panel={window.routes.at(-1)} open={open} act={window.act} snapshot={snapshot} close={()=>{}} />
       </div></div></div> : map ?
       <div className="desk-space" style={{display:'flex',height:'100dvh'}}>
         <TeamMap p={p} motion={false} open={open} scope={map==='filtered'?missionScope(p,'ship'):undefined} />
       </div>
       : <div className="app"><div className="shade panel-missions"><div className="modal">
         <Missions p={p} panel={{kind:'missions',id:'ship'}} open={open} act={window.act} snapshot={snapshot} />
       </div></div></div>))
    }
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
  await page.route('https://relay.invalid/', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://relay.invalid/')
  await page.addScriptTag({ content: output('.js') })
}

async function launchBrowser(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  return browser
}

test('ask one same-named agent by keyboard, retry a lost receipt and follow its answer from both views', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const { c, p, act, starts, finish } = await missionFixture(t)
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, offline: true })
  page.setDefaultTimeout(4000)
  const errors = [],
    requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.exposeFunction('act', async (type, data) => {
    requests.push(data)
    const result = await act(type, data)
    if (requests.length === 1) throw Error('Lost response')
    return result
  })
  await mount(page)
  const render = (map = false) =>
    page.evaluate((data) => window.render(data), { snapshot: c.snapshot(), map })
  await render()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Mission conversation').press('Enter')
  await page.getByText('Ask an agent', { exact: true }).press('Space')
  const recipient = page.getByRole('combobox', { name: 'Recipient', exact: true })
  const question = page.getByRole('textbox', { name: 'Question' })
  const send = button('Send question')
  assert.ok(await send.isDisabled())
  assert.match(await recipient.textContent(), /QA.*web[\s\S]*QA.*api/)
  await recipient.selectOption('api')
  await question.fill('Are the tests passing?')
  await question.press('Enter')
  assert.equal(requests.length, 0)
  p.workers[2].role = 'Test engineer'
  await render()
  assert.ok(await send.isDisabled())
  assert.equal(await recipient.inputValue(), '')
  await recipient.selectOption('api')
  assert.ok(
    await page.locator('.ms-conversation section').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  await send.press('Enter')
  await page.getByText(/Lost response/).waitFor()
  await render()
  await send.press('Space')
  await button('Open last question receipt').press('Enter')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], requests[0])
  assert.equal(starts.length, 2)
  assert.equal(starts[1].threadId, p.workers[2].codex)
  assert.equal(p.workers[1].codex, undefined)
  await finish('api', 'All 42 tests passed.')
  await render()
  const receipt = page.getByRole('button', { name: /All 42 tests passed/ })
  assert.equal(await receipt.count(), 1)
  assert.match(await receipt.innerText(), /QA \(api\)/)
  await receipt.press('Enter')
  await page.setViewportSize({ width: 1150, height: 780 })
  await render(true)
  const focus = button('Focus QA')
  await focus.first().press('Enter')
  assert.equal(await page.locator('.mi-questions').count(), 0)
  await render('filtered')
  assert.equal(await focus.count(), 1)
  await focus.press('Enter')
  await page.getByText('Mission questions (1)').press('Enter')
  await receipt.press('Enter')
  const route = { kind: 'message', id: requests[0].key }
  assert.deepEqual(await page.evaluate(() => window.routes), [route, route, route])
  await render('receipt')
  await page.getByText('All 42 tests passed.', { exact: true }).first().waitFor()
  assert.deepEqual(await page.locator('.rd-identity').allTextContents(), ['QA (api)'])
  assert.equal(starts.length, 2)
  assert.equal(requests.length, 2)
  assert.deepEqual(errors, [])
})

test('Map and Mission follow the exact held question through policy recovery', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const { c, p, act, ask, finish } = await missionFixture(t)
  const [, other, recipient] = p.workers
  assert.equal(other.name, recipient.name)
  other.role = 'Web engineer'
  recipient.role = 'API engineer'
  p.effortPolicy = 'high'
  p.model = 'shared'
  c.client.models = [{ id: 'shared', efforts: ['low', 'xhigh'] }]
  const held = ask(recipient.id)
  const queued = { ...ask(recipient.id), text: 'Which suite should we run?' }
  await act('message', held)
  await act('message', queued)

  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  await mount(page)
  const render = (map = false) =>
    page.evaluate((data) => window.render(data), { snapshot: c.snapshot(), map })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const question = (request) => page.getByRole('button').filter({ hasText: request.text })
  const expectedRoutes = []
  async function checkReceipt(status) {
    const row = question(held)
    assert.match(await row.textContent(), status)
    await row.press('Enter')
    expectedRoutes.push({ kind: 'message', id: held.key })
    assert.deepEqual(await page.evaluate(() => window.routes), expectedRoutes)
  }

  await render()
  await button('Mission conversation').press('Enter')
  assert.match(await question(held).innerText(), /QA \(api\)/)
  await checkReceipt(/On hold/)
  assert.match(await question(queued).innerText(), /Queued/)

  await render(true)
  const focus = button('Focus QA')
  assert.equal(await focus.count(), 2)
  await focus.filter({ hasText: other.role }).press('Enter')
  assert.equal(await page.locator('.mi-questions').count(), 0)
  await focus.filter({ hasText: recipient.role }).press('Enter')
  await page.getByText('Mission questions (2)').press('Enter')
  await checkReceipt(/On hold/)
  assert.match(await question(queued).textContent(), /Queued/)

  c.client.models = [{ id: 'shared', efforts: ['medium'] }]
  c.client.emit('ready')
  await flush()
  await render(true)
  await checkReceipt(/Received/)
  await finish(recipient.id, 'Tests passed.')
  await render(true)
  await checkReceipt(/Answered/)
  await render()
  await button('Mission conversation').press('Enter')
  await checkReceipt(/Answered/)
  await render('receipt')
  assert.deepEqual(await page.locator('.rd-identity').allTextContents(), ['QA (api)'])
  await page.getByText('Tests passed.', { exact: true }).first().waitFor()
})
