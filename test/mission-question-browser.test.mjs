import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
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
    import {turnAccounts} from './src/TurnSettings'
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
         <TeamMap p={p} accounts={turnAccounts(snapshot)} motion={false} open={open} scope={map==='filtered'?missionScope(p,'ship'):undefined} />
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
  await button('Focus QA · web').press('Enter')
  assert.equal(await page.locator('.mi-questions').count(), 0)
  await render('filtered')
  const focus = button('Focus QA')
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

test('a mission question warns only for the selected profile and can still queue offline', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const { c, p, act, starts } = await missionFixture(t)
  const [, web, api] = p.workers
  web.accountId = 'studio'
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, offline: true })
  page.setDefaultTimeout(4000)
  await page.exposeFunction('act', act)
  await mount(page)
  const render = (snapshot = c.snapshot()) =>
    page.evaluate((snapshot) => window.render({ snapshot }), snapshot)
  const primary = { id: 'default', name: 'Default', online: true, signedIn: true, provider: 'codex' }
  const studio = { ...primary, id: 'studio', name: 'Studio', accountChanged: true }
  const pooled = () => ({ ...c.snapshot(), accounts: [primary, studio] })
  await render(pooled())
  await page.getByRole('button', { name: 'Mission conversation' }).press('Enter')
  await page.getByText('Ask an agent', { exact: true }).press('Space')
  const form = page.locator('.ms-ask')
  const button = (name) => form.getByRole('button', { name, exact: true })
  const to = form.getByRole('combobox', { name: 'Recipient' })
  const question = form.getByRole('textbox', { name: 'Question' })
  const send = button('Send question')
  const settings = button('Connection settings')
  const warning = form.getByRole('status')
  await to.selectOption(api.id)
  const text = 'Any release blockers?'
  await question.fill(text)
  assert.equal(await warning.count(), 0)
  await to.selectOption(web.id)
  assert.match(await warning.innerText(), /Sign-in changed.*Studio.*QA · web.*original sign-in/)
  assert.ok(await send.isEnabled())
  assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await settings.press('Enter')

  // A held key must never follow a newly substituted recovery destination.
  await page.keyboard.down('Space')
  const mismatch = pooled()
  mismatch.projects[0].workers.reverse().find((w) => w.id === web.id).threadAccountMismatch = true
  await render(mismatch)
  await page.keyboard.up('Space')
  assert.equal(await settings.count(), 0)
  assert.doesNotMatch(await warning.innerText(), /Studio|Sign-in changed/)
  await button('Open thread').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes), [
    { kind: 'settings', tab: 'account' },
    { kind: 'thread', id: web.id },
  ])

  await render({
    ...pooled(),
    accounts: [primary, { ...studio, provider: 'claude', name: 'Unrelated replacement' }],
  })
  assert.match(await warning.innerText(), /Thread account mismatch/)
  assert.doesNotMatch(await warning.innerText(), /Unrelated replacement|Sign-in changed/)
  const paused = pooled()
  paused.projects[0].workers.find((w) => w.id === web.id).queuePaused = true
  await render(paused)
  assert.match(await form.innerText(), /Queue paused/)
  assert.equal(await warning.count(), 0)
  for (const change of [
    { activityStale: true },
    { storageHold: { id: 'busy', since: 1 } },
    { paused: true },
  ]) {
    const snapshot = pooled()
    Object.assign(snapshot.projects[0], change)
    await render(snapshot)
    assert.equal(await warning.count(), 0)
  }
  await render({ ...pooled(), accounts: [primary, studio, { ...studio, accountChanged: false }] })
  assert.equal(await warning.count(), 0)
  await to.selectOption(api.id)
  c.client.accountChanged = true
  await render()
  assert.match(await warning.innerText(), /Sign-in changed.*Default.*QA · api/)
  c.client.accountChanged = false
  await render()
  assert.equal(await warning.count(), 0)
  c.client.online = false
  await render()
  assert.match(await warning.innerText(), /Account offline.*Default.*QA · api/)
  assert.equal(await question.inputValue(), text)
  assert.equal(p.messages.length, 0)
  await send.press('Enter')
  await button('Open last question receipt').waitFor()
  assert.equal(p.messages.length, 1)
  assert.deepEqual([p.messages[0].to, p.messages[0].text, p.messages[0].state], [api.id, text, 'sent'])
  assert.equal(starts.length, 1)
  // The draft has been cleared. Both live views point at this exact queued receipt.
  const row = page.getByRole('button').filter({ hasText: text })
  await render()
  await row.waitFor()
  assert.match(await row.innerText(), /Queued · Account offline/)
  await page.evaluate((snapshot) => window.render({ snapshot, map: 'filtered' }), c.snapshot())
  await page.getByRole('button', { name: 'Focus QA', exact: true }).press('Enter')
  await page.getByText('Mission questions (1)').press('Enter')
  assert.match(await row.textContent(), /Queued · Account offline/)
  await row.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes.at(-1)), { kind: 'message', id: p.messages[0].id })
  const receipt = () => page.evaluate((snapshot) => window.render({ snapshot, map: 'receipt' }), c.snapshot())
  await receipt()
  await page.getByText('Account offline', { exact: true }).waitFor()
  await page.getByText(/No need to send it again/).waitFor()
  const settingsLink = page.getByRole('button', { name: 'Connection settings', exact: true })
  assert.equal(await settingsLink.count(), 1)
  c.client.online = true
  c.client.emit('ready')
  await flush()
  assert.equal(starts.length, 2)
  assert.equal(starts[1].threadId, api.codex)
  await receipt()
  assert.equal(await settingsLink.count(), 0)
  await page.evaluate((snapshot) => window.render({ snapshot, map: 'filtered' }), c.snapshot())
  // Returning from the receipt restores the selected worker in this mission.
  const selected = page.getByRole('button', { name: 'Focus QA', exact: true })
  assert.equal(await selected.getAttribute('aria-pressed'), 'true')
  await page.getByText('Mission questions (1)').press('Enter')
  assert.match(await row.textContent(), /Received/)
  assert.doesNotMatch(await row.textContent(), /Account offline/)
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
  assert.equal(await button('Focus QA').count(), 0)
  await button('Focus QA · web').filter({ hasText: other.role }).press('Enter')
  assert.equal(await page.locator('.mi-questions').count(), 0)
  await button('Focus QA · api').filter({ hasText: recipient.role }).press('Enter')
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

test('duplicate agent names distinguish each directed map edge and participant after reorder', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mount(page)
  const map = page.getByRole('region', { name: 'Team map' })
  const button = (name) => map.getByRole('button', { name, exact: true })
  const opened = () => page.evaluate(() => window.routes.splice(0))
  const p = makeProject('Garden', '/PRIVATE/checkout', 'main')
  const [lead, api, qa] = ['captain-000001', 'api-121212', 'qa-121212']
  p.workers = [lead, api, qa, 'docs', 'outside'].map((id, skin) => ({
    id,
    name: skin < 3 ? 'Alex' : 'Robin',
    role: 'Engineer',
    skin,
    chat: [],
  }))
  p.tasks = p.workers.slice(0, 4).map(({ id }) => ({
    id,
    worker: id,
    title: 'Done',
    status: 'completed',
    deps: [],
    at: 1,
  }))
  p.missions = [{ id: 'ship', goal: 'Launch', at: 1, steps: p.tasks.map(({ id }) => ({ id, task: id })) }]
  p.messages = [api, qa].map((from) => ({
    id: 'ask-' + from,
    from,
    to: lead,
    kind: 'question',
    text: 'PRIVATE prompt',
    state: 'sent',
    at: 2,
    task: from,
    usageRoot: 'task:' + lead,
  }))
  const show = () =>
    page.evaluate((project) => window.render({ snapshot: { projects: [project] }, map: 'filtered' }), p)
  const captain = 'Alex · 000001'
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  for (const width of [1100, 320]) {
    await page.setViewportSize({ width, height: 640 })
    await show()
    assert.equal(await button('Focus Robin').count(), 1)
    assert.equal(await button('Focus ' + captain).count(), 1)
    for (const id of [api, qa]) {
      const label = 'Alex · ' + id
      assert.equal(await button('Open ' + label + ' conversation').count(), 1)
      const direction = label + ' → ' + captain
      const edge = button('Question · ' + direction + ' · Question · Sent · Launch · Stage 1')
      await edge.press('Enter')
      const row = map.locator('.mi-list[data-detail] .mi-row')
      assert.ok(await focused(row))
      assert.equal(await row.locator('strong').innerText(), direction)
      await row.press('Space')
      assert.deepEqual(await opened(), [{ kind: 'message', id: 'ask-' + id }])
      assert.equal(await button('Focus participant ' + captain).count(), 1)
      assert.ok(await map.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await button('Message ' + label).press('Enter')
      assert.deepEqual(await opened(), [{ kind: 'message', source: id }])
      await page.keyboard.press('Escape')
      assert.ok(await focused(edge))
      await edge.press('Space')
      await button('Focus participant ' + label).press('Enter')
      assert.equal(await map.locator('.mi-person strong').innerText(), label)
      assert.ok(await map.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await button('Open thread').press('Enter')
      assert.deepEqual(await opened(), [{ kind: 'thread', id }])
      await button('Clear selection').press('Enter')
    }
    p.workers.reverse()
  }
  assert.deepEqual(errors, [])
})
