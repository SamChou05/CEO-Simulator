import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

test('Connection shows affected agents and task counts by exact saved profile and project', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for connection recovery checks')
  }
  t.after(() => browser.close())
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
        import {PreferencesPanel} from './src/PreferencesPanel'
        import {defaults} from './src/preferences'
        const root = createRoot(document.querySelector('.modal'))
        window.events = []
        const act = async (...args) => window.events.push(['action', ...args])
        const open = panel => window.events.push(panel)
        const cross = (...ids) => window.events.push(ids)
        window.show = ([s, linked]) => flushSync(() => root.render(
          <PreferencesPanel p={s.projects.find(p => p.id === 'here')} s={s} snapshot={s}
            ui={{prefs:defaults}} initial="account" originalName="Garden" act={act}
            open={open} openProjectThread={linked ? cross : undefined} close={()=>{}}/>
        ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => errors.push(request.url()))
  await page.setContent(
    '<div class="app"><div class="shade panel-settings"><div class="modal"></div></div></div>',
  )
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const agent = { id: 'shared', name: 'Indigo', role: 'Dev', chat: [] }
  const missing = 'codex_' + 'a'.repeat(24)
  const here = { ...makeProject('Garden', '/one/garden', 'main'), id: 'here', workers: [agent] }
  const other = {
    ...makeProject('Garden', '/two/garden', 'main'),
    id: 'there',
    workers: [{ ...agent, accountId: missing, archived: true }],
  }
  const state = { online: true, signedIn: true, projects: [here, { ...other, demo: true, id: 'demo' }] }
  const render = (linked = true) => page.evaluate((data) => window.show(data), [state, linked])
  const recovery = page.getByRole('region', { name: 'Affected agents' })
  const threads = recovery.getByRole('button')
  const events = () => page.evaluate(() => window.events)
  await render()
  assert.equal(await recovery.count(), 0)
  state.projects.push(other)
  here.workers.push({
    ...agent,
    accountId: missing,
    id: 'second',
    queuePaused: true,
    run: { task: 'active' },
    cwd: '/worktrees/' + 'x'.repeat(100),
  })
  here.tasks = [
    'queued',
    'queued',
    'waiting',
    'blocked',
    'failed',
    'cancelled',
    'completed',
    'interrupted',
    'working',
  ].map((status, index) => ({ id: 't' + index, worker: 'second', status }))
  here.tasks.push({ id: 'active', worker: 'second', status: 'waiting' })
  here.tasks.push({ id: 'other', worker: 'shared', status: 'queued' })
  here.messages = [
    {},
    { attempt: 'active' },
    { dismissed: true },
    { failed: true },
    { defer: true },
    { state: 'received' },
    { to: 'shared' },
  ].map((fields, i) => ({ id: 'm' + i, to: 'second', state: 'sent', ...fields }))
  await render(false)
  assert.match(await recovery.innerText(), /Missing profile/)
  assert.ok((await recovery.textContent()).includes(missing))
  assert.match(await recovery.innerText(), /original Codex home path/)
  assert.match(await recovery.innerText(), /Archived/)
  assert.match(await recovery.innerText(), /Queue paused/)
  assert.match(await recovery.innerText(), /2 queued · 1 waiting · 1 pending message/)
  assert.match(await recovery.innerText(), /0 queued · 0 waiting/)
  assert.equal(await threads.count(), 1)
  await threads.press('Enter')
  await render()
  assert.equal(await threads.count(), 2)
  const remote = recovery.getByRole('button', { name: /Indigo in Garden · \/two\/garden/ })
  await remote.focus()
  state.projects.reverse()
  await render()
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: 'second' }, ['there', 'shared']])
  assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
  const work = { ...primary, id: missing, name: 'Work', online: false }
  state.accounts = [primary]
  await render()
  assert.match(await recovery.innerText(), /Missing profile/)
  state.accounts.push(work)
  here.activityStale = true
  await render()
  await page.getByText(/last known and may be stale/).waitFor()
  assert.match(await recovery.innerText(), /Work · Offline/)
  assert.doesNotMatch(await recovery.innerText(), /Missing profile|Default/)
  work.online = true
  primary.signedIn = false
  here.activityStale = false
  await render()
  assert.match(await recovery.innerText(), /Default · Signed out or unconfirmed/)
  assert.match(await recovery.innerText(), /1 queued · 0 waiting · 1 pending message/)
  assert.equal(await page.getByText(/may be stale/).count(), 0)
  assert.equal(await threads.count(), 1)
  delete primary.signedIn
  await render()
  assert.match(await recovery.innerText(), /Default · Unknown/)
  state.accounts = [primary]
  await render()
  await page.getByText(/Codex status unknown/).waitFor()
  assert.match(await recovery.innerText(), /Missing profile/)
  state.accounts.push(work)
  here.workers.push({ ...agent, name: 'Ambiguous' })
  await render()
  assert.match(await recovery.innerText(), /Counts unavailable/)
  assert.equal(await threads.count(), 0)
  primary.signedIn = true
  await render()
  assert.equal(await recovery.count(), 0)
  assert.deepEqual(await events(), [{ kind: 'thread', id: 'second' }, ['there', 'shared']])
  assert.deepEqual(errors, [])
})
