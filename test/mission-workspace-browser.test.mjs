import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'

// Project-local IDs deliberately collide across all three projects. The delegated
// work and its message have no mission in their text or explicit mission fields.
function project(name, goal, lead, developer) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.id = name.toLowerCase()
  p.paused = true
  p.workers = [lead, developer, 'QA', 'Partner', 'Ops'].map((name, skin) => ({
    id: name === 'QA' ? 'qa' : p.id + '-' + skin,
    name,
    skin,
    role: 'Engineer',
    lead: !skin,
    chat: [],
  }))
  const at = Date.now()
  const task = (id, worker, title, deps = []) => ({
    id,
    title,
    context: '',
    expected: 'Report the result with evidence',
    worker: p.workers[worker].id,
    at,
    deps,
    status: deps.length ? 'waiting' : 'queued',
  })
  p.tasks = [
    task('contract', 0, 'Define token contract', ['delegate']),
    { ...task('delegate', 1, 'Verify link expiry'), parent: 'contract' },
    task('suite', 2, 'Run sign-in suite', ['contract']),
    task('links', 3, 'Update mobile links'),
    task('audit', 4, 'Passwordless support audit'),
  ]
  p.missions = [
    { id: 'launch', goal, at, steps: ['contract', 'suite', 'links'].map((task) => ({ id: task, task })) },
  ]
  if (name === 'Harbor') {
    p.missions.unshift({
      id: 'support',
      goal: 'Support backlog',
      at: at + 1,
      steps: [{ id: 'audit', task: 'audit' }],
    })
  }
  const delivery = {
    at,
    receivedAt: at,
    actedAt: at,
    state: 'acted',
    kind: 'message',
    from: p.workers[1].id,
    to: p.workers[0].id,
  }
  p.messages = [
    { ...delivery, id: 'expiry', task: 'delegate', usageRoot: 'task:delegate', text: 'Link expiry verified' },
    { ...delivery, id: 'other', usageRoot: 'message:other', text: 'Unrelated support rotation' },
  ]
  return p
}

async function workspace(t, browser, output, phone) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.save(project('Atlas', 'Passwordless API', 'Ari', 'Backend'))
  store.save(project('Harbor', 'Passwordless client', 'Bea', 'Bolt'))
  store.save(project('Beacon', 'Passwordless rollout', 'Cora', 'Release'))
  const relay = new Coordinator(store, Object.assign(new EventEmitter(), { online: true, signedIn: true }))
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    hasTouch: phone,
    isMobile: phone,
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 940 },
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.hostname === 'relay.invalid') {
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
            <link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script src="/app.js"></script>`,
        })
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
      if (url.pathname === '/app.js')
        return route.fulfill({ contentType: 'application/javascript', body: output('.js') })
      if (url.pathname === '/relay.svg') return route.fulfill({ status: 204 })
      if (url.pathname === '/api/state') return route.fulfill({ json: relay.snapshot() })
      if (url.pathname === '/api/action') {
        const action = request.postDataJSON()
        if (action.type === 'reassign' && action.project === 'harbor' && action.id === 'suite') {
          const result = await relay.action(action)
          return route.fulfill({ json: { result } })
        }
      }
    }
    errors.push(request.url())
    return route.abort()
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      set onmessage(handler) {
        fetch('/api/state')
          .then((r) => r.text())
          .then((data) => handler({ data }))
      }
      close() {}
    }
  })
  await page.goto('https://relay.invalid/')
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const local = page.getByRole('combobox', { name: 'Mission filter' })
  const records = page.locator('.records > .record')
  const sidebar = async () => {
    if (phone) await page.getByTitle('Show sidebar').click()
  }
  const quick = async (query, option) => {
    await sidebar()
    await page.locator('.open-search').click()
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(query)
    await page.getByRole('option', { name: option }).click()
  }
  async function addHarbor() {
    await button('Filter by mission').click()
    await page.getByRole('checkbox', { name: /Harbor · Passwordless client/ }).check()
    await button('Close mission filter').click()
  }
  const saved = 'Launch review'
  async function save() {
    await button('Save view').click()
    await page.getByLabel('View name').fill(saved)
    await button('Save').click()
    await button(saved).waitFor()
  }
  async function reopen() {
    await sidebar()
    await page.locator('.project-name').filter({ hasText: 'Beacon' }).click()
    await page.getByRole('heading', { name: 'Beacon', exact: true }).waitFor()
    assert.equal(await local.inputValue(), '')
    await page.reload()
    await page.getByRole('heading', { name: 'Beacon', exact: true }).waitFor()
    await quick(saved, /Launch review.*Saved view/)
    await page.getByRole('button', { name: saved, exact: true, pressed: true }).waitFor()
  }
  return { page, button, records, local, addHarbor, save, reopen, quick }
}

test('mission focus across the workspace', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission workspace tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text

  await t.test('the sidebar and keyboard open the focused mission over a newer run', async (t) => {
    const { page, local } = await workspace(t, browser, output, false)
    await page.locator('.project-name').filter({ hasText: 'Harbor' }).click()
    await page.getByRole('heading', { name: 'Harbor', exact: true }).waitFor()
    await local.selectOption('launch')
    const selected = page.locator('.ms-goals select')
    await page.getByTitle('Missions in Harbor').click()
    assert.equal(await selected.inputValue(), 'launch')
    await page.keyboard.press('Escape')
    await selected.waitFor({ state: 'hidden' })
    await page.keyboard.press('Control+Shift+M')
    assert.equal(await selected.inputValue(), 'launch')
  })

  await t.test('desktop keeps both projects’ tasks when one QA assignment moves', async (t) => {
    const ui = await workspace(t, browser, output, false)
    const { page, button, records, local } = ui
    await local.selectOption('launch')
    await page.getByRole('region', { name: 'Mission · Passwordless API' }).waitFor()
    await page
      .locator('[data-mission-work="delegate"]')
      .getByRole('button', { name: /Open Backend/ })
      .waitFor()
    await page.getByTitle('List', { exact: true }).click()
    await page.locator('.thread-item').first().waitFor()
    assert.equal(await local.inputValue(), 'launch')
    assert.equal(await records.count(), 4)
    assert.equal(await records.filter({ hasText: 'Ops' }).count(), 0)
    await button('4 tasks').click()
    await button('Filter by mission').getByText('Passwordless API').waitFor()
    const forProject = (name) => records.filter({ hasText: name })
    const suite = (name) => forProject(name).filter({ hasText: 'Run sign-in suite' })
    assert.equal(await records.count(), 4)
    assert.equal(await forProject('Atlas').count(), 4)
    await ui.addHarbor()
    assert.equal(await records.count(), 8)
    assert.equal(await forProject('Harbor').count(), 4)
    await ui.save()
    // A detail jump changes the active project. It must not restore the
    // original Atlas-only request or broaden the selection to both QAs.
    const agent = page.getByLabel('Filter by agent')
    await agent.selectOption({ label: 'Harbor · QA' })
    assert.equal(await records.count(), 1)
    await ui.quick('Run sign-in suite', /Run sign-in suite.*Harbor · QA/)
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Harbor', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await records.count(), 1)
    await suite('Harbor').click()
    await button('Reassign', dialog).click()
    await dialog.getByRole('combobox', { name: 'Reassign to' }).selectOption({ label: 'Ops · Engineer' })
    await button('Reassign task', dialog).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await records.count(), 0)
    await agent.selectOption({ label: 'All agents' })
    const check = async () => {
      assert.equal(await records.count(), 8)
      assert.equal(await forProject('Beacon').count(), 0)
      assert.equal(await records.filter({ hasText: 'Passwordless support audit' }).count(), 0)
      assert.match(await suite('Harbor').innerText(), /Ops/)
      assert.match(await suite('Atlas').innerText(), /QA/)
    }
    await check()
    await ui.reopen()
    await check()
  })

  await t.test(
    'phone opens scoped delegated messages from Office and restores a cross-project view',
    async (t) => {
      const ui = await workspace(t, browser, output, true)
      const { page, button, records, local } = ui
      await local.selectOption('launch')
      await page.getByTitle('Office', { exact: true }).click()
      await page.getByRole('region', { name: 'Mission · Passwordless API' }).waitFor()
      assert.equal(await local.inputValue(), 'launch')
      await button('1 message').click()
      await records.filter({ hasText: 'Passwordless API' }).first().waitFor()
      assert.equal(await records.count(), 1)
      await ui.addHarbor()
      assert.equal(await records.count(), 2)
      await ui.save()
      await ui.reopen()
      assert.equal(await records.count(), 2)
      assert.equal(await records.filter({ hasText: 'Link expiry verified' }).count(), 2)
      const atlas = page.getByRole('button', {
        name: /Atlas · Passwordless API · message.*Link expiry verified/,
      })
      const harbor = page.getByRole('button', {
        name: /Harbor · Passwordless client · message.*Link expiry verified/,
      })
      assert.match(await atlas.innerText(), /Atlas · Passwordless API/)
      assert.match(await harbor.innerText(), /Harbor · Passwordless client/)
      await harbor.click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('button', { name: /Verify link expiry.*Bolt/ }).click()
      await dialog.getByText('Harbor', { exact: true }).waitFor()
      await dialog.getByText('Bolt', { exact: true }).first().waitFor()
    },
  )
})
