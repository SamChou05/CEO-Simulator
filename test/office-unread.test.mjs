import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project(id) {
  return {
    id,
    demo: id === 'demo',
    name: 'Private project',
    cwd: '/private/path',
    workers: Array.from({ length: 9 }, (_, i) => ({
      id: 'w' + i,
      name: i ? 'Worker ' + i : 'Ari',
      role: 'Engineer',
      skin: i % 5,
      chat: [{ id: 'old', at: 1, role: 'agent', text: 'Private history' }],
    })),
    events: [{ id: 'e0', at: 1, kind: 'reply', ref: 'old', worker: 'w0' }],
    messages: [],
    tasks: [],
    issues: [],
  }
}

async function fixture(t, shell = false) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: shell
        ? "import './src/main'"
        : `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Office} from './src/Office'
        import {Work} from './src/Work'
        import {useSettings} from './src/preferences'
        import {markRepliesRead, useReplyTracking} from './src/office/unread'
        const root = createRoot(document.getElementById('root'))
        function App({projects,index,list}){
          const ui = useSettings()
          useReplyTracking(projects)
          const p = projects[index]
          const go = panel => window.opened = panel
          return list ? <Work key={p.id} p={p} projects={projects} page="list" ui={ui}
            go={go} history={{}} nav={()=>{}}/> : <Office key={p.id} p={p} ui={ui}
            open={go} act={()=>{}} focusMode={false} toggleFocus={()=>{}}/>
        }
        window.show = data => flushSync(()=>root.render(<App {...data}/>))
        window.read = p => markRepliesRead(p,p.workers[0])
      `,
    },
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const context = await browser.newContext({
    offline: true,
    reducedMotion: 'reduce',
    viewport: { width: 390, height: 844 },
  })
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await context.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path !== '/') return route.abort()
    return route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><style>' +
        output('.css') +
        '#root{display:flex;height:100dvh}</style><div id="root"></div><script src="/app.js"></script>',
    })
  })
  return async function tab() {
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => {
      if (['warning', 'error'].includes(msg.type())) errors.push(msg.text())
    })
    page.setDefaultTimeout(3500)
    if (shell)
      await page.addInitScript(() => {
        localStorage.setItem('relay:view', 'list')
        window.EventSource = class {
          constructor() {
            window.show = ({ projects }) =>
              this.onmessage({ data: JSON.stringify({ projects, online: true, signedIn: true }) })
          }
          close() {}
        }
      })
    await page.goto('https://relay.invalid/')
    if (shell) await page.waitForFunction(() => !!window.show)
    const render = (projects, index = 0, list = true) =>
      page.evaluate((data) => window.show(data), { projects, index, list })
    const read = (p) => page.evaluate((p) => window.read(p), p)
    return { page, render, read, marker: page.locator('.reply-marker') }
  }
}

test('only a matched completion marks a reply, independently of list filters, project and keyboard navigation', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const { page, render, marker, read } = await tab()
  const p = project('one')
  const projects = [p, project('demo')]
  const w = p.workers[0]
  await render(projects)
  assert.equal(await marker.count(), 0)
  w.run = { turn: 'active' }
  w.chat.push(
    { id: 'send', role: 'user', text: 'Private request', at: 2 },
    { id: 'peer', role: 'peer', text: 'Private handoff', at: 3 },
    { id: 'draft', role: 'agent', text: 'Private partial', at: 4 },
  )
  p.events.unshift(
    { id: 'peer', kind: 'reply', worker: w.id, ref: 'peer', at: 3 },
    { id: 'other', kind: 'reply', worker: 'w1', ref: 'draft', at: 2 },
  )
  await render(projects)
  assert.equal(await marker.count(), 0)
  await render(projects, 1)
  w.chat.at(-1).text = 'Private result'
  p.events.unshift({ id: 'e1', kind: 'reply', worker: w.id, ref: 'draft', at: 5 })
  await render(projects, 1)
  assert.equal(await marker.count(), 0)
  await render(projects)
  await marker.waitFor()
  const search = page.getByRole('searchbox')
  await search.fill('Worker 5')
  assert.equal(await marker.count(), 0)
  await search.fill('unread')
  assert.equal(await page.locator('.thread-item').count(), 1)
  for (const list of [true, false]) {
    await render(projects, 0, list)
    const owner = page.getByRole('button', {
      name: list ? 'Ari Engineer' : 'Open Ari · Engineer',
      exact: true,
    })
    assert.match(await owner.getAttribute('aria-description'), /Working · New reply/)
    assert.equal(
      await marker.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return (
          r.width > 0 &&
          r.left >= 0 &&
          r.right <= innerWidth &&
          !el.getAnimations().length &&
          el.closest('button').contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        )
      }),
      true,
    )
    await owner.focus()
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'thread', id: w.id })
    assert.equal(await marker.count(), 1)
  }
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /private|Ari|Engineer/i)
  await read(p)
  await marker.waitFor({ state: 'detached' })
  await page.reload()
  await render(projects)
  assert.equal(await marker.count(), 0)
})

test('unread replies survive reload and event eviction; stale tabs cannot clear or replay them', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  const b = await tab()
  const p = project('two')
  await a.render([p])
  const complete = (id) => {
    p.workers[0].chat.push({ id, role: 'agent', text: 'Private answer', at: 10 })
    p.events.unshift({ id, kind: 'reply', worker: 'w0', ref: id, at: 10 })
  }
  complete('first')
  await a.render([p])
  const stale = structuredClone(p)
  complete('second')
  await a.render([p])
  await b.render([stale])
  await b.read(stale)
  await b.render([stale])
  assert.equal(await b.marker.count(), 1)
  await a.page.reload()
  await a.render([p])
  await a.marker.waitFor()
  p.events = Array.from({ length: 200 }, (_, i) => ({ id: String(i), kind: 'task', at: 300 - i }))
  await a.render([p])
  await b.render([p])
  await b.marker.waitFor()
  await a.read(p)
  await b.marker.waitFor({ state: 'detached' })
  await b.render([stale])
  assert.equal(await b.marker.count(), 0)
})

test('only the visible end of Chat acknowledges a reply, even with stacked panels or unavailable storage', async (t) => {
  const tab = await fixture(t, true)
  if (!tab) return
  const { page, render } = await tab()
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:reply:')) throw new DOMException('Quota exceeded', 'QuotaExceededError')
      original.call(this, key, value)
    }
  })
  const p = project('three')
  Object.assign(p, { brief: {}, branch: 'main', notes: [] })
  const w = p.workers[0]
  for (let i = 0; i < 24; i++)
    w.chat.push({ id: 'prior-' + i, role: 'user', text: 'Older message ' + i, at: 2 })
  const owner = page.getByRole('button', { name: 'Ari Engineer', exact: true })
  const marker = page.locator('.thread-item .reply-marker')
  const dialog = page.getByRole('dialog')
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click()
  async function complete(at) {
    const ref = String(at)
    w.chat.push({ id: ref, role: 'agent', text: 'Reply ' + at, at })
    p.events.unshift({ id: ref, kind: 'reply', worker: w.id, ref, at })
    await render([p])
    await marker.waitFor({ state: 'attached' })
  }
  await render([p])
  await owner.waitFor()
  await complete(3)
  await owner.press('Enter')
  await marker.waitFor({ state: 'detached' })
  await click('Tasks')
  await complete(4)
  await click('Chat')
  await marker.waitFor({ state: 'detached' })
  await dialog.getByTitle('New task').click()
  await complete(5)
  await click('Back')
  const area = dialog.locator('.rd-body')
  await marker.waitFor({ state: 'detached' })
  await area.evaluate((el) => {
    el.scrollTop = 0
    el.dispatchEvent(new Event('scroll'))
  })
  await complete(6)
  await dialog.getByTitle('New task').click()
  await complete(7)
  await click('Back')
  await area.getByText('Reply 7', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await area.evaluate((el) => el.scrollTop), 0)
  assert.equal(await marker.count(), 1)
  await area.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await marker.waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).waitFor()
  await complete(8)
  await page.keyboard.press('Escape')
  await marker.waitFor({ state: 'detached' })
})
