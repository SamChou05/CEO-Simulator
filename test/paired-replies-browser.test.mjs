import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Keep real message, attempt and recovery records. Lose the confirmation
// for the return trip only, then retry the asking assignment once.
async function conversation(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Atlas', '/fixture', 'main')
  project.workers = ['Ari', 'Bo'].map((name, skin) => ({
    id: name,
    codex: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
  }))
  store.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  let starts = 0
  client.rpc = async (method) => {
    if (method === 'turn/start' && ++starts === 3) throw new Error('Lost confirmation')
    return { turn: { id: id() } }
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b] = p.workers
  const view = () => structuredClone(c.snapshot().projects[0])
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const finish = async (w, text) => {
    w.run.output = text
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const pause = (w, paused) =>
    act('pauseWorker', { worker: w.id, paused, expectedRevision: w.queueRevision ?? 0 })
  await pause(b, true)
  const task = await act('task', { worker: a.id, title: 'Hydrate profile' })
  c.agent(p, a, 'relay_send', { to: b.id, kind: 'question', text: 'Which field?' })
  await flush()
  const questionHeld = view()
  await finish(a)
  await pause(b, false)
  await pause(a, true)
  await finish(b, 'Use displayName.')
  const replyHeld = view()
  await pause(a, false)
  const failed = view()
  const [reply, question] = failed.messages
  assert.equal(reply.failed, true)
  assert.equal(reply.resume, task)
  assert.equal(question.state, 'acted')
  await act('resume', { id: task })
  const received = view()
  c.agent(p, a, 'relay_ack', { id: reply.id, result: 'İ 🔍 '.repeat(2000) + 'Mapped field Zircon99' })
  await finish(a, 'Profile ready')
  const acted = view()
  assert.equal(starts, 4)
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  const next = await act('task', { worker: a.id, title: 'Build dashboard' })
  c.agent(p, a, 'relay_send', { to: b.id, kind: 'question', text: 'Second question' })
  await flush()
  await act('interrupt', { id: next, worker: a.id, expectedTurnId: a.run.turn })
  const stopping = view()
  c.recover('Offline')
  const held = view()
  return { failed, received, acted, task, question, reply, stopping, held, questionHeld, replyHeld }
}

async function mount(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the paired reply test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    write: false,
    bundle: true,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {defaults} from './src/preferences'
      import {Work} from './src/Work'
      import {QuickOpen} from './src/QuickOpen'
      import {Details} from './src/Details'
      const root=createRoot(document.querySelector('.app'))
      window.events=[]
      window.show=([mode,p,...others])=>{
        const projects=[p,...others]
        const jump=(project,panel)=>window.events.push([project.id,panel])
        const open=panel=>jump(p,panel)
        const act=()=>{throw Error('Unexpected action')}
        flushSync(()=>root.render(mode==='quick'?
          <QuickOpen projects={projects} active={p} prefs={defaults} jump={jump}/>:
          mode==='list'? <main><div className="desk-space"><Work p={p} projects={projects} page="messages" history={{}} ui={{prefs:defaults}} go={(panel,project)=>jump(project,panel)}/></div></main>:
          <div className="shade panel-message"><div className="modal">
            <Details p={p} panel={{kind:'message',...(typeof mode==='object'?mode:{id:mode})}} open={open} act={act}/>
          </div></div>
        ))
      }
    `,
    },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 760 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent('<!doctype html><div class="app"></div>')
  const out = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: out('.css') })
  await page.addScriptTag({ content: out('.js') })
  return { page, errors }
}

async function visibleHit(page, row) {
  const match = row.locator('.message-match')
  await match.waitFor()
  for (const width of [1200, 320]) {
    await page.setViewportSize({ width, height: 760 })
    const visible = await match.evaluate((el) => {
      const node = el.firstChild
      const start = node.textContent.indexOf('Zircon99')
      if (start < 0) return false
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + 8)
      const hit = range.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return (
        hit.width > 0 &&
        hit.left >= box.left - 1 &&
        hit.right <= Math.min(innerWidth, box.right) + 1 &&
        hit.top >= box.top - 1 &&
        hit.bottom <= box.bottom + 1
      )
    })
    assert.ok(visible, 'Matched text clipped at ' + width)
  }
}

test('question and answer retain independent receipts, task and exact review through loss and resume', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, errors } = ui
  const { failed, received, acted, task, question, reply, stopping, held } = await conversation(t)
  const show = (...args) => page.evaluate((data) => window.show(data), args)
  const button = (name) => page.getByRole('button', { name })
  const events = async (kind, id) =>
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [[failed.id, { kind, id }]])
  const text = () => page.locator('.rd-body').innerText()
  const issue = failed.issues[0]
  const other = structuredClone(failed)
  other.name = 'Other'
  other.id = 'elsewhere'
  other.messages[1].text = 'Unrelated question'
  other.tasks[0].title = 'Unrelated task'
  await show('list', failed, other)
  const search = page.getByRole('searchbox')
  const rows = page.locator('.record')
  await button('Awaiting action').click()
  for (const query of ['which field', 'hydrate profile']) {
    await search.fill(query)
    assert.equal(await rows.count(), 1)
    assert.match(await rows.innerText(), /Atlas.*Reply/s)
    await rows.press('Enter')
    await events('message', reply.id)
  }
  await button('Questions').click()
  await search.fill('reply failed')
  assert.equal(await rows.count(), 2)
  await show(question.id, failed)
  assert.match(await text(), /Use displayName\.[\s\S]*Reply to Ari · Failed/)
  await button(/Review delivery/).click()
  await events('issue', issue.id)
  await button('View reply').click()
  await events('message', reply.id)
  await show(reply.id, failed)
  assert.match(await text(), /Question from Ari[\s\S]*Which field/)
  await button(/Hydrate profile/).click()
  await events('task', task)
  await button(/Review delivery/).click()
  await events('issue', issue.id)
  await button('View original question').click()
  await events('message', question.id)
  await show(question.id, received)
  assert.match(await text(), /Reply to Ari · Received/)
  assert.equal(await button(/Review delivery/).count(), 0)
  await page.getByText('Delivery history (1)').click()
  await button(/Turn failed · Resumed/).click()
  await events('issue', issue.id)
  await show(question.id, acted)
  assert.match(await text(), /Reply to Ari · Acted on[\s\S]*Action reported by Ari[\s\S]*Zircon99/)
  await show('list', acted, other)
  await button('Questions').click()
  await search.fill('zircon99')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Reply action · .*Zircon99/)
  await visibleHit(page, rows)
  await rows.click()
  await events('message', question.id)
  await show('quick', acted, other)
  await button('Messages').click()
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('zircon99')
  const match = page.getByRole('option').filter({ hasText: 'Reply action' })
  await visibleHit(page, match)
  await match.click()
  await events('message', question.id)
  await show(stopping.messages[0].id, stopping)
  assert.match(await text(), /Delivery is on hold/)
  await show(held.messages[0].id, held)
  await button(/Review stop/).click()
  await events('issue', held.issues[0].id)

  // A malformed snapshot cannot direct the user to a different message,
  // a different recovery or another owner's unrelated assignment.
  for (const messages of [
    [question, reply, { ...reply }],
    [question, reply, { ...reply, id: 'parallel' }],
    [question, { ...reply, to: 'Bo' }],
    [question, { ...reply, resume: 'other' }],
    [question, { ...reply, text: 'A conflicting answer' }],
  ]) {
    await show(question.id, { ...failed, messages })
    assert.equal(await button('View reply').count(), 0)
    assert.equal(await button(/Review delivery/).count(), 0)
  }
  await show(reply.id, { ...failed, messages: [question, reply, { ...question }] })
  assert.equal(await button('View original question').count(), 0)
  await show(reply.id, { ...failed, tasks: [...failed.tasks, ...failed.tasks], issues: [issue, issue] })
  assert.equal(await button(/Hydrate profile/).count(), 0)
  assert.equal(await button(/Review delivery/).count(), 0)
  const alternate = { ...failed.tasks[0], id: 'other', worker: 'Bo', title: 'Other work' }
  const handoff = {
    ...reply,
    kind: 'handoff',
    task: alternate.id,
    files: 'schema.ts',
    remaining: 'Inspect migration',
  }
  await show(reply.id, { ...failed, messages: [question, handoff], tasks: [...failed.tasks, alternate] })
  assert.match(await text(), /Requesting task[\s\S]*Hydrate profile[\s\S]*Sender’s task[\s\S]*Other work/)
  await button(/Hydrate profile/).click()
  await events('task', task)
  await show(question.id, { ...failed, issues: [{ ...issue, task: 'other' }] })
  assert.equal(await button(/Review delivery/).count(), 0)
  await show(question.id, { ...failed, issues: [{ ...issue, worker: 'Bo' }] })
  assert.equal(await button(/Review delivery/).count(), 0)
  await show(question.id, {
    ...failed,
    issues: [{ ...issue, message: 'other', deliveries: ['other', reply.id] }],
  })
  await button(/Review delivery/).click()
  await events('issue', issue.id)
  assert.deepEqual(errors, [])
})

test('pause links follow each leg of the exchange and never send or resume', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, errors } = ui
  const { questionHeld, replyHeld, question, reply, failed, stopping, held } = await conversation(t)
  const show = (mode, p) => page.evaluate((data) => window.show(data), [mode, p])
  const button = (name) => page.getByRole('button', { name })
  const pauseLink = button(/^Open .*’s thread$/)
  const follow = async (id) => {
    assert.equal(await pauseLink.innerText(), 'Open ' + id + '’s thread')
    assert.ok(await pauseLink.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
    await pauseLink.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [
      [questionHeld.id, { kind: 'thread', id }],
    ])
  }
  await page.setViewportSize({ width: 320, height: 660 })
  await show({ worker: 'Ari', source: 'Bo' }, questionHeld)
  const body = page.locator('textarea[name=text]')
  await body.fill('Save this draft')
  await follow('Bo')
  await page.getByRole('checkbox').check()
  assert.equal(await pauseLink.count(), 0)
  await button('Question').first().click()
  await follow('Bo')
  assert.equal(await body.inputValue(), 'Save this draft')
  await button('Handoff').first().click()
  assert.equal(await pauseLink.count(), 0)
  await page.getByRole('checkbox').uncheck()
  await follow('Bo')
  await show('list', questionHeld)
  await page.getByRole('searchbox').fill('queue paused')
  assert.equal(await page.locator('.record').count(), 1)
  await show(question.id, questionHeld)
  await follow('Bo')
  await show(question.id, replyHeld)
  assert.match(await page.locator('.rd-body').innerText(), /Reply to Ari · Sent/)
  await follow('Ari')
  await show(reply.id, replyHeld)
  await follow('Ari')
  for (const p of [failed, stopping, held]) {
    p.workers.forEach((w) => (w.queuePaused = true))
    await show(p.messages[0].id, p)
    assert.equal(await pauseLink.count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('a resumed handoff preserves the prior receipt until Docs confirms the retry', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, errors } = ui
  const p = makeProject('Atlas', '/fixture', 'main')
  p.workers = ['Ben', 'Docs'].map((name, skin) => ({ id: name, name, skin, role: 'Developer', chat: [] }))
  const receivedAt = Date.now() - 90_000
  const m = {
    id: 'hand',
    kind: 'handoff',
    from: 'Ben',
    to: 'Docs',
    text: 'Check links',
    at: receivedAt - 60_000,
    state: 'received',
    receivedAt,
    attempt: 'first',
  }
  p.messages = [m]
  const show = (mode = m.id, change = {}) =>
    page.evaluate((data) => window.show(data), [mode, { ...p, messages: [{ ...m, ...change }] }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const track = page.locator('.rd-track')
  const targets = () => page.evaluate(() => window.events.splice(0))
  const message = [[p.id, { kind: 'message', id: m.id }]]
  await page.setViewportSize({ width: 320, height: 680 })
  await show()
  const original = await track.locator('small').nth(1).innerText()
  assert.ok(original)
  await button('Record action').press('Enter')
  const draft = page.locator('textarea[name=result]')
  await draft.fill('Only the original attempt')

  // Another tab resumes a failed recipient turn while the agent queue is paused.
  p.workers[1].queuePaused = true
  Object.assign(m, { state: 'sent', failed: false, attempt: null })
  await show()
  assert.match(await track.innerText(), /Prior receipt[\s\S]*Retry pending/)
  assert.equal(await track.locator('[data-reached=true]').count(), 2)
  assert.equal(await track.locator('small').nth(1).innerText(), original)
  assert.equal(await track.locator('small').last().innerText(), '')
  assert.ok(await button('Record action').isDisabled())
  assert.equal(await draft.inputValue(), 'Only the original attempt')
  assert.ok(!(await draft.isEditable()))
  await show(m.id, { state: 'received', attempt: 'second', receivedAt: Date.now() })
  assert.ok(await button('Record action').isDisabled())
  await button('Cancel').press('Enter')
  assert.ok(await button('Record action').isEnabled())
  assert.equal(await track.getByText('Retry pending').count(), 0)
  await show()
  await button('Open Docs’s thread').press('Enter')
  assert.deepEqual(await targets(), [[p.id, { kind: 'thread', id: 'Docs' }]])
  for (const extra of [
    {},
    { attempt: 'binding' },
    { defer: true },
    { canWithdraw: true, withdrawalVersion: 'old' },
  ]) {
    await show(m.id, extra)
    assert.match(await track.innerText(), /Retry pending/)
    assert.equal(
      await page
        .getByRole('button', { name: /Withdraw|Dismiss delivery|Prepare assignment|Record action/ })
        .count(),
      0,
    )
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  p.workers[1].queuePaused = false
  p.usage = {
    waits: [
      { worker: 'Docs', message: 'other', kind: 'turns', root: 'message:other', reason: 'Other work' },
      { worker: 'Docs', message: m.id, kind: 'turns', root: 'task:api', reason: 'Turn budget reached' },
    ],
  }
  await show()
  await button('Usage & limits').press('Enter')
  assert.deepEqual(await targets(), [[p.id, { kind: 'usage', id: 'budget:task:api' }]])
  await show(m.id, { attempt: 'binding' })
  assert.equal(await button('Usage & limits').count(), 0)
  for (const [change, status] of [
    [{ failed: true }, 'Failed'],
    [{ failed: true, dismissed: true }, 'Dismissed'],
  ]) {
    await show(m.id, change)
    assert.equal(await track.locator('small').nth(1).innerText(), original)
    assert.doesNotMatch(await track.innerText(), /Retry pending/)
    await show('list', change)
    assert.equal(await page.locator('.receipt').innerText(), status)
    await show('quick', change)
    await button('Messages').press('Enter')
    assert.match(await page.getByRole('option').innerText(), new RegExp(status))
  }
  await show('list')
  await button('Awaiting action').press('Enter')
  await page.getByRole('searchbox').fill('retry pending')
  assert.ok(
    await page.locator('.record .grow > strong').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  assert.equal(await page.locator('.receipt').innerText(), 'Retry pending')
  await page.locator('.record').press('Enter')
  assert.deepEqual(await targets(), message)
  await show('quick')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('retry pending')
  await page.getByRole('option', { selected: true }).filter({ hasText: 'Retry pending' }).waitFor()
  await search.press('Enter')
  assert.deepEqual(await targets(), message)
  assert.deepEqual(errors, [])
})
