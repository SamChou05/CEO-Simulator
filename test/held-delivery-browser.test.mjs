import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { peerGuardIssues } from '../server/peer-guard.mjs'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'

function fixture() {
  const p = makeProject('Release', '/fixture', 'main')
  p.effortPolicy = 'high'
  p.model = 'shared'
  p.workers.push(
    { id: 'writer', name: 'Ari', role: 'Writer', chat: [], skin: 0 },
    { id: 'reviewer', name: 'Sky', role: 'Reviewer', chat: [], skin: 1, accountId: 'work' },
  )
  const question = {
    id: 'ask',
    from: 'writer',
    to: 'reviewer',
    kind: 'question',
    text: 'Which version?',
    state: 'sent',
    at: 2,
  }
  p.messages.push({ ...question, id: 'later', text: 'Which license?', at: 3 }, question, {
    ...question,
    id: 'past',
    text: 'Which branch?',
    at: 1,
    state: 'received',
    receivedAt: 2,
  })
  function snapshot(efforts) {
    const accounts = [
      { id: 'default', models: [{ id: 'shared', efforts: ['high'] }] },
      { id: 'work', models: [{ id: 'shared', efforts }] },
    ]
    return presentProject(p, { accounts }, () => true, { limit: 0, occupied: 0 })
  }
  return { held: snapshot(['low']), ready: snapshot(['high']) }
}

async function mount(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for held receipt checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/office.css'
        import { defaults } from './src/preferences'
        import { QuickOpen } from './src/QuickOpen'
        import { Work } from './src/Work'
        import { TeamMap } from './src/office/TeamMap'
        import { Details } from './src/Details'
        const root = createRoot(document.getElementById('root'))
        window.calls = []
        window.show = ([p, view, other]) => {
          const projects = other ? [p,other] : [p]
          const go = (panel, project=p) => window.calls.push([project.id,panel])
          const open = panel => go(panel)
          flushSync(()=>root.render(
            view==='work' ? <Work p={p} page="messages" projects={projects} history={{}} ui={{prefs:defaults}} go={go}/> :
            view==='quick' ? <QuickOpen projects={projects} active={p} prefs={defaults} jump={(project,panel)=>go(panel,project)} close={()=>{}}/> :
            view==='map' ? <TeamMap p={p} open={open} motion={false}/> :
            <div className={'shade panel-'+view.kind}><div className="modal">
              <Details key={view.kind+view.id} p={p} panel={view} open={open} close={()=>{}} act={type=>window.calls.push(type)} />
            </div></div>
          ))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1180, height: 800 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<!doctype html><main class="app"><div id="root" class="desk-space" style="display:flex;width:100%;height:100dvh"></div></main>',
  )
  for (const file of outputFiles)
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const show = (...args) => page.evaluate((args) => window.show(args), args)
  const route = async (row, p, id) => {
    await row.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [[p.id, { kind: 'message', id }]])
  }
  return { page, show, route, errors }
}

test('one real reasoning hold follows the exact receipt through search, both threads, Map and recovery', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, route, errors } = ui
  const { held, ready } = fixture()
  assert.deepEqual(
    held.issues.map((i) => [i.kind, i.message]),
    [['effort', 'ask']],
  )
  assert.deepEqual(ready.issues, [])
  const other = { ...ready, id: 'other', name: 'Other project' }
  const row = (selector) => page.locator(selector).filter({ hasText: 'Which version?' })
  await show(held, 'work', other)
  const target = row('.record').filter({ hasText: 'Release' })
  assert.equal(await page.locator('.record .receipt').filter({ hasText: 'On hold' }).count(), 1)
  assert.equal(await target.locator('.receipt').innerText(), 'On hold')
  await page.getByPlaceholder('Search', { exact: true }).fill('on hold')
  assert.equal(await page.locator('.record').count(), 1)
  await route(target, held, 'ask')
  await show(ready, 'work', other)
  assert.equal(await page.locator('.record').count(), 0)
  await show(held, 'quick', other)
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('version on hold')
  const result = row('[role=option]')
  await result.waitFor()
  assert.match(await result.innerText(), /On hold/)
  await route(result, held, 'ask')
  await show(ready, 'quick', other)
  await result.waitFor({ state: 'detached' })
  const writer = { kind: 'thread', id: 'writer' }
  await show(held, writer)
  assert.match(await row('.rd-outgoing').innerText(), /On hold/)
  await route(row('.rd-outgoing'), held, 'ask')
  for (const id of ['writer', 'reviewer']) {
    const thread = { kind: 'thread', id }
    await show(held, thread)
    await page.getByRole('button', { name: 'Messages', exact: true }).press('Enter')
    const line = row('.rd-row')
    assert.match(await line.innerText(), /On hold/)
    assert.doesNotMatch(
      await page.locator('.rd-row').filter({ hasText: 'Which license?' }).innerText(),
      /On hold/,
    )
    await route(line, held, 'ask')
    await show(ready, thread)
    assert.doesNotMatch(await line.innerText(), /On hold/)
  }
  await show(held, 'map')
  const edge = page.locator('.team-map-link')
  assert.match(await edge.getAttribute('aria-label'), /Question · On hold/)
  await edge.press('Enter')
  const connection = row('.team-map-inspector .mi-row')
  assert.match(await connection.innerText(), /On hold/)
  await route(connection, held, 'ask')
  await show(ready, 'map')
  assert.doesNotMatch(await edge.getAttribute('aria-label'), /On hold/)
  assert.deepEqual(errors, [])
})

test('a held reply keeps the answered question and prior confirmation independent', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, route, errors } = ui
  const { held: p } = fixture()
  const question = {
    id: 'original',
    from: 'reviewer',
    to: 'writer',
    kind: 'question',
    text: 'Which format?',
    state: 'acted',
    at: 1,
    receivedAt: 2,
    actedAt: 3,
    result: 'Plain text',
  }
  const reply = {
    id: 'answer',
    from: 'writer',
    to: 'reviewer',
    replyTo: question.id,
    kind: 'message',
    state: 'sent',
    text: question.result,
    at: 3,
    receivedAt: 4,
  }
  p.messages = [reply, question]
  const issue = { ...p.issues[0], message: reply.id }
  p.issues = [issue]
  const panel = { kind: 'message', id: question.id }
  await show(p, 'work')
  const record = (text) => page.locator('.record').filter({ hasText: text })
  const status = (text) => record(text).locator('.receipt').innerText()
  assert.match(await record(question.text).innerText(), /Reply on hold/)
  assert.equal(await status(question.text), 'Acted on')
  assert.equal(await status(reply.text), 'On hold')
  await show(p, panel)
  assert.ok(await page.getByText('Reply to Sky · On hold').isVisible())
  assert.ok(await page.getByText(/Previously received/).isVisible())
  await route(page.getByRole('button', { name: 'View reply' }), p, reply.id)
  const receipt = { kind: 'message', id: reply.id }
  await show(p, receipt)
  const track = page.locator('.rd-track')
  assert.match(await track.innerText(), /Prior receipt[\s\S]*On hold/)
  assert.equal(await track.locator('[data-reached=true]').count(), 2)
  const prior = await track.locator('small').nth(1).innerText()
  assert.ok(prior)
  for (const stale of [{ closed: 'Resolved' }, { worker: 'writer' }, { message: question.id }]) {
    p.issues = [{ ...issue, ...stale }]
    await show(p, receipt)
    assert.match(await track.innerText(), /Retry pending/)
    assert.equal(await track.locator('small').nth(1).innerText(), prior)
    assert.equal(await page.getByRole('button', { name: /View reasoning hold/ }).count(), 0)
  }
  p.issues = [issue]
  for (const [change, expected] of [
    [{ state: 'received' }, 'Received'],
    [{ state: 'acted' }, 'Acted on'],
    [{ failed: true }, 'Failed'],
    [{ dismissed: true }, 'Dismissed'],
    [{ attempt: 'in-flight' }, 'Retry pending'],
  ]) {
    await show({ ...p, messages: [{ ...reply, ...change }, question] }, 'work')
    assert.equal(await status(reply.text), expected)
    assert.doesNotMatch(await record(question.text).innerText(), /Reply on hold/)
  }
  assert.deepEqual(errors, [])
})

test('an exchange holds only the listed messages in either direction until review closes', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, errors } = ui
  const { ready: p } = fixture()
  const [direct, asked] = p.messages
  direct.createdByUser = true
  const reverse = {
    ...asked,
    from: asked.to,
    to: asked.from,
    id: 'reverse',
    kind: 'message',
    text: 'Check the spec',
  }
  p.messages.unshift(reverse)
  p.issues = peerGuardIssues({
    ...p,
    peerGuards: [{ from: asked.from, to: asked.to, hold: { id: 'pair', at: 5 } }],
  })
  assert.deepEqual(p.issues[0].deliveries, ['ask', 'reverse'])
  await show(p, 'work')
  const holds = page.locator('.record .receipt').filter({ hasText: 'On hold' })
  assert.equal(await holds.count(), 2)
  for (const m of [asked, reverse]) {
    await show(p, { kind: 'message', id: m.id })
    assert.match(await page.locator('.rd-track').innerText(), /On hold/)
    await page.getByRole('button', { name: /Review exchange/ }).press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
      [p.id, { kind: 'issue', id: 'pair' }],
    ])
  }
  p.issues[0].closed = 'Allowed'
  await show(p, 'work')
  assert.equal(await holds.count(), 0)
  assert.deepEqual(errors, [])
})
