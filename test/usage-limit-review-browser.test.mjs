import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageGate } from '../server/usage/index.mjs'

async function bundle() {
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
        import Usage from './src/usage/Usage'
        const root=createRoot(document.querySelector('.modal'))
        window.show=(p,id)=>flushSync(()=>root.render(<Usage p={p} panel={{kind:'usage',id}}
          open={()=>{}} close={()=>{}} act={window.submitLimit}/>))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div class="app"><div class="shade panel-usage"><div class="modal"></div></div></div><script>${code('.js')}</script>`
}

// A delegated task and peer delivery share the same denial. Raising only
// the total must not suggest that the peer allowance has been renewed.
function setup(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Review limits', '/fixture', 'main')
  p.paused = true
  p.workers = ['Lead', 'QA', 'API'].map((name, skin) => ({ id: name, name, skin, chat: [], role: 'Dev' }))
  p.tasks = [
    { id: 'root', worker: 'Lead', title: 'Release', status: 'completed', deps: [] },
    { id: 'child', parent: 'root', worker: 'QA', title: 'Check', status: 'queued', deps: [] },
  ]
  p.messages = [
    {
      id: 'm',
      from: 'Lead',
      to: 'API',
      kind: 'message',
      state: 'sent',
      text: 'Review',
      usageRoot: 'task:root',
    },
  ]
  p.usage = {
    limits: { concurrent: 3, turns: 2, peer: 1 },
    roots: { 'task:root': { turns: 2, peer: 1, total: 12 } },
    workers: { 'worker:Lead': { turns: 12, elapsedMs: 42_000 } },
    waits: {},
  }
  usageGate(p, p.workers[1], p.tasks[1])
  usageGate(p, p.workers[2], undefined, p.messages[0])
  db.save(p)
  return new Coordinator(db, new EventEmitter())
}

async function launch(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for Usage checks')
  }
  t.after(() => browser.close())
  return browser
}

test('two editors review a shared budget through lost refresh, stale save, ABA and separate renewal', async (t) => {
  const browser = await launch(t)
  if (!browser) return
  const c = setup(t)
  const view = () => c.snapshot().projects[0]
  const project = view().id
  const html = await bundle()
  const calls = []
  const errors = []
  async function editor(width) {
    const page = await browser.newPage({ offline: true, viewport: { width, height: 800 }, locale: 'en-US' })
    page.setDefaultTimeout(4000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.exposeFunction('submitLimit', (type, data) => {
      calls.push({ type, ...data })
      return c.action({ type, project, key: id(), ...data })
    })
    await page.setContent(html)
    if (width < 500) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    const refresh = (p = view()) => page.evaluate((p) => window.show(p), p)
    await refresh()
    const form = page.getByRole('form', { name: 'Project limits' })
    const field = (name) => form.locator('input[name="' + name + '"]')
    const save = form.getByRole('button', { name: 'Save limits' })
    const review = form.getByRole('button', { name: 'Review against current' })
    const confirm = async () => {
      await save.press('Enter')
      await form.getByText(/Waiting for current usage/).waitFor()
      assert.ok(await save.isDisabled())
      await refresh()
      await form.getByText('Limits saved', { exact: true }).waitFor()
    }
    return { page, form, field, refresh, save, review, confirm }
  }
  const a = await editor(360),
    b = await editor(1160)
  await a.field('turns').fill('3')
  const impact = a.form.getByRole('region', { name: 'Estimated effect' })
  assert.equal(await impact.getByRole('listitem').count(), 1)
  assert.match(await impact.innerText(), /QA · Eligible by budget/)
  assert.match(await impact.innerText(), /API · Held by peer limit/)
  assert.match(await impact.innerText(), /project is paused/)
  await b.field('concurrent').fill('1')
  await b.field('turns').fill('4')
  await b.confirm()
  // The other editor has not received the newer snapshot yet.
  await a.save.press('Enter')
  await a.form.getByText(/Project limits or allowances changed/).waitFor()
  assert.equal(view().usage.limits.turns, 4)
  await a.refresh()
  assert.ok(await a.save.isDisabled())
  assert.equal(await a.field('turns').inputValue(), '3')
  assert.equal(await a.field('concurrent').inputValue(), '1')
  assert.match(await a.form.innerText(), /Started at 2 · Current 4 → 3/)
  await a.review.press('Space')
  assert.ok(await a.field('concurrent').evaluate((el) => el.matches(':focus-visible')))
  await a.confirm()
  assert.deepEqual(calls.at(-1), {
    type: 'usageLimits',
    expectedRevision: 1,
    turns: 3,
  })
  assert.deepEqual(view().usage.limits, { concurrent: 1, turns: 3, peer: 1 })

  await a.field('peer').fill('0')
  await b.refresh()
  for (const n of ['2', '1']) {
    await b.field('peer').fill(n)
    await b.confirm()
  }
  await a.refresh()
  assert.match(await a.form.innerText(), /limits are now the same/)
  assert.ok(await a.save.isDisabled())
  await a.review.press('Enter')
  assert.match(await impact.innerText(), /API · Eligible by budget/)
  await c.action({ project, key: id(), type: 'usageRenew', root: 'task:root', total: 12 })
  await a.refresh()
  assert.ok(await a.save.isDisabled())
  assert.equal(await a.field('peer').inputValue(), '0')
  await a.review.press('Enter')
  assert.doesNotMatch(await impact.innerText(), /API · Eligible/)
  await a.field('peer').fill('')
  assert.ok(await a.save.isDisabled())
  await a.form.getByRole('button', { name: 'Discard' }).press('Enter')
  assert.equal(await a.field('peer').inputValue(), '1')
  // A live counter refresh can change the estimate without replacing the draft.
  const busy = view()
  busy.workers[0].run = { key: 'binding', task: 'root' }
  busy.usage.workers[0].active = true
  busy.usage.roots[0].turns = 2
  busy.usage.waits = [
    { worker: 'QA', kind: 'capacity', root: 'task:root', task: 'child' },
    { worker: 'API', kind: 'capacity', root: 'message:new', workspace: true },
  ]
  await a.refresh(busy)
  await a.field('concurrent').fill('2')
  await a.field('turns').fill('2')
  assert.match(await impact.innerText(), /Waiting for slots now · QA\n/)
  assert.match(await impact.innerText(), /Connecting · Lead/)
  assert.match(await impact.innerText(), /QA · Held by turn limit/)
  busy.usage.roots[0].turns = 1
  await a.refresh(busy)
  assert.doesNotMatch(await impact.innerText(), /Held by turn limit/)
  assert.ok(await a.save.isEnabled())
  assert.equal(await a.field('turns').inputValue(), '2')
  busy.usage.limitRevision++
  busy.usage.limits.turns = 2
  await a.refresh(busy)
  await a.review.press('Enter')
  busy.usage.limitRevision++
  busy.usage.limits.turns = 5
  await a.refresh(busy)
  assert.equal(await a.field('turns').inputValue(), '5', 'already satisfied edit must follow live values')
  assert.equal(await a.field('concurrent').inputValue(), '2')
  assert.equal(calls.length, 5)
  assert.ok(
    await a.form.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  assert.deepEqual(errors, [])
})

test('one reviewed ceiling covers the held child and peer without replacing the renewable decision', async (t) => {
  const browser = await launch(t)
  if (!browser) return
  const c = setup(t)
  const project = c.projects[0].id
  c.projects[0].tasks.push({ ...c.projects[0].tasks[0], id: 'second', status: 'queued' })
  const view = () => c.snapshot().projects[0]
  const calls = []
  const errors = []
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 360, height: 800 },
    locale: 'en-US',
  })
  page.setDefaultTimeout(4300)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.exposeFunction('submitLimit', (type, data) => {
    calls.push({ type, ...data })
    return c.action({ type, project, key: id(), ...data })
  })
  await page.setContent(await bundle())
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const refresh = (id) => page.evaluate(([p, id]) => window.show(p, id), [view(), id])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const form = page.getByRole('form', { name: 'Assignment ceiling' })
  const field = form.getByRole('textbox', { name: 'Lifetime turn ceiling' })
  const fits = (element) =>
    element.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    )
  await refresh()
  const toggle = page.getByRole('button', { name: /Assignment ceilings/ })
  await toggle.press('Enter')
  const select = page.getByRole('combobox', { name: 'Root assignment' })
  assert.deepEqual(await select.locator('option').allTextContents(), [
    'Choose an assignment',
    'Release · Lead · root',
    'Release · Lead · second',
  ])
  await select.selectOption('second')
  await button('Set ceiling').press('Space')
  await field.fill('0')
  assert.ok(await button('Review ceiling').isDisabled())
  await field.fill('12')
  await field.press('Enter')
  assert.match(await form.innerText(), /Task second/)
  assert.match(await form.innerText(), /12 starts left/)
  await page.keyboard.press('Escape')
  assert.equal(await field.inputValue(), '12')
  await page.keyboard.press('Escape')
  assert.ok(await toggle.evaluate((el) => el.matches(':focus-visible')))
  await select.selectOption('root')
  await button('Set ceiling').press('Space')
  await field.fill('12')
  await field.press('Enter')
  assert.match(await form.innerText(), /Further starts would be held/)
  assert.match(await form.innerText(), /Project task limit reached/)
  assert.ok(await fits(form))
  // Another editor changes the peer limit, then restores its original value.
  for (const [expectedRevision, peer] of [
    [0, 2],
    [1, 1],
  ])
    await c.action({ project, type: 'usageLimits', key: id(), peer, expectedRevision })
  await refresh()
  assert.equal(await button('Confirm ceiling').count(), 0)
  await button('Review latest').press('Space')
  assert.equal(calls.length, 0)
  await button('Confirm ceiling').press('Enter')
  await form.getByText(/Ceiling saved/).waitFor()
  assert.deepEqual(calls, [
    {
      type: 'usageCeiling',
      root: 'task:root',
      expectedRevision: 2,
      expectedWorker: 'Lead',
      expectedAssignmentVersion: view().tasks[0].assignmentVersion,
      turnLimit: 0,
      total: 12,
      nextLimit: 12,
    },
  ])
  await refresh()
  await button('Done').press('Enter')
  await refresh('budget:task:root')
  const hold = page.getByRole('group', { name: 'Budget decision for Release' })
  assert.ok(await hold.evaluate((el) => el === document.activeElement))
  assert.ok(await fits(hold))
  assert.match(await hold.innerText(), /Lifetime starts[\s\S]*12 \/ 12/)
  assert.match(await hold.innerText(), /QA, API/)
  assert.equal(await button('Renew budget').count(), 0)
  const limits = page.getByRole('form', { name: 'Project limits' })
  await limits.locator('input[name=turns]').fill('3')
  const impact = limits.getByRole('region', { name: 'Estimated effect' })
  assert.match(await impact.innerText(), /QA · Assignment ceiling still applies/)
  assert.doesNotMatch(await impact.innerText(), /Eligible by budget/)
  await button('Discard').press('Space')
  await button('Change ceiling').press('Enter')
  assert.equal(await field.inputValue(), '12')
  await field.fill('13')
  await field.press('Enter')
  await button('Confirm ceiling').press('Space')
  await form.getByText(/Ceiling saved/).waitFor()
  await refresh('budget:task:root')
  await button('Done').press('Enter')
  assert.deepEqual(calls[1], { ...calls[0], expectedRevision: 3, turnLimit: 12, nextLimit: 13 })
  assert.equal(await button('Change ceiling').count(), 0)
  await button('Renew budget').press('Enter')
  await button('Renew budget').waitFor()
  await refresh('budget:task:root')
  assert.equal(await hold.count(), 0)
  assert.equal(view().usage.ceilings['task:root'], 13)
  assert.equal(view().usage.roots[0].turns, 0)
  await page.setViewportSize({ width: 1120, height: 800 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await button('Edit ceiling').press('Enter')
  await button('Remove ceiling').press('Enter')
  assert.match(await form.innerText(), /13 → No ceiling/)
  assert.equal(calls.length, 3)
  await button('Confirm removal').press('Space')
  await form.getByText(/Ceiling removed/).waitFor()
  await refresh('budget:task:root')
  await button('Done').press('Enter')
  assert.equal(await button('Renew budget').count(), 0)
  assert.deepEqual(calls[3], { ...calls[0], expectedRevision: 5, turnLimit: 13, nextLimit: 0 })
  assert.equal(view().usage.roots[0].total, 12)
  assert.deepEqual(errors, [])
})

test('a held retry is explicitly confirmed, bound to the latest Resume, and separate from renewing a limit', async (t) => {
  const browser = await launch(t)
  if (!browser) return
  const c = setup(t)
  const project = c.snapshot().projects[0]
  const wait = project.usage.waits.find((w) => w.message === 'm')
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4500)
  const actions = []
  await page.exposeFunction('submitLimit', (type, data) => {
    actions.push({ type, ...data })
    if (actions.length === 1) throw new Error('Storage is unavailable.')
  })
  await page.setContent(await bundle())
  const refresh = async () => page.evaluate((p) => window.show(p, 'task:root'), project)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await refresh()
  assert.equal(await button('Dismiss retry').count(), 0)
  wait.retryIssue = 'resume-1'
  project.messages[0].kind = 'question'
  project.messages[0].receivedAt = 300
  project.messages[0].text = 'Long question '.repeat(100)
  await refresh()
  await button('Dismiss retry').click()
  await page.getByText(/may interrupt the assignment/).waitFor()
  assert.equal(await button('Keep retry').evaluate((el) => document.activeElement === el), true)
  await button('Keep retry').click()
  await button('Dismiss retry').click()
  await button('Confirm dismissal').focus()
  await page.keyboard.down('Space')
  wait.retryIssue = 'resume-2'
  await refresh()
  await page.keyboard.up('Space')
  assert.equal(await button('Confirm dismissal').count(), 0)
  assert.equal(actions.length, 0)
  await button('Dismiss retry').click()
  assert.ok(await page.locator('.usage-retry').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Confirm dismissal').click()
  await page.getByText(/Storage is unavailable/).waitFor()
  await button('Confirm dismissal').click()
  await button('Dismissing…').waitFor()
  assert.equal(actions.length, 2)
  assert.deepEqual(actions[0], {
    type: 'dismissRetry',
    id: 'm',
    expectedIssue: 'resume-2',
    key: actions[0].key,
  })
  assert.ok(actions[0].key)
  assert.deepEqual(actions[0], actions[1])
  project.usage.waits = project.usage.waits.filter((w) => w !== wait)
  await refresh()
  assert.equal(await page.locator('.usage-retry').count(), 0)
  assert.equal(await button('Renew budget').count(), 1)
})
