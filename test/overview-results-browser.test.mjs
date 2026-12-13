import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function fixture() {
  // Project, worker, and task names can repeat. Resolve links by ID.
  const projects = ['api', 'web', 'ios'].map((id, i) => ({
    id,
    name: i ? 'Client' : 'Platform',
    branch: 'main',
    cwd: '/work/' + id,
    issues: [],
    notes: [],
    events: [],
    messages: [],
    tasks: [],
    workers: [{ id: 'same', name: i ? 'Ari' : 'Nia', skin: i, archived: !i }],
  }))
  const [api, web, ios] = projects
  const base = { id: 'task', worker: 'same', deps: [], at: Date.now() }
  const result = 'Unshared preface, secret excerpt'
  const text = 'secret excerpt'
  const source = {
    project: api.id,
    task: 'task',
    worker: 'same',
    attempt: 'a',
    version: 'version',
    start: result.length - text.length,
    end: result.length,
    digest: createHash('sha256').update(JSON.stringify(result)).digest('hex'),
  }
  api.tasks.push({
    ...base,
    title: 'Set session lifetime',
    assignmentVersion: 'version',
    status: 'completed',
    result,
    attempts: [{ id: 'a', status: 'completed', turn: 'turn', worker: 'same' }],
  })
  const assignment = (id, title, status, delta = 0) => ({
    ...base,
    id,
    title,
    status,
    at: base.at + delta,
    evidence: { kind: 'result', text, edited: false },
    handoff: { to: 'same', source, at: base.at + delta },
  })
  web.tasks.push(assignment('task', 'Update the session indicator', 'queued', -5000))
  web.issues.push({
    id: 'q',
    worker: 'same',
    task: 'task',
    title: 'Confirm deployment window',
    kind: 'question',
    at: base.at,
  })
  ios.tasks.push(
    assignment('task', 'Test expired sessions', 'queued'),
    assignment('done', 'Update docs', 'completed', 2000),
    assignment('stopped', 'Remove legacy redirects', 'cancelled', 1000),
  )
  return projects
}

test('overview keeps handoffs compact and only exposes verified source routes', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for overview handoff tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import '@fontsource-variable/inter/index.css'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import { colors } from './src/preferences'
      import { Overview } from './src/overview/Overview'
      const root=createRoot(document.querySelector('.work-inner'))
      window.mode = theme => {
        document.documentElement.dataset.theme = theme
        document.documentElement.style.setProperty('--accent', colors.Violet[theme==='dark' ? 1 : 0])
      }
      window.calls=[]
      window.hashes=0
      const digest=crypto.subtle.digest.bind(crypto.subtle)
      crypto.subtle.digest=(...args)=>{window.hashes++;return digest(...args)}
      const go=(panel,p)=>window.calls.push([p.id,panel])
      window.show=(projects,snapshot)=>flushSync(()=>root.render(<Overview projects={projects} snapshot={snapshot} go={go} />))
    `,
    },
    jsx: 'automatic',
    loader: { '.woff2': 'dataurl' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(3500)
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body style="margin:0"><div class="app"><main><section class="work"><div class="work-inner"></div></section></main></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (projects, accounts) =>
    page.evaluate(
      ([rows, profiles]) =>
        window.show(rows, profiles && { accounts: profiles, online: true, signedIn: true }),
      [projects, accounts],
    )
  const area = page.getByRole('region', { name: 'Cross-project handoffs' })
  const action = (name) => area.getByRole('button', { name })
  const toggle = action(/^Cross-project handoffs/)
  const original = action(/^Open original task/)
  const target = action(/^Open destination task/)
  const hashes = () => page.evaluate(() => window.hashes)
  const projects = fixture()
  const [api, web, ios] = projects
  await show([api, { ...web, demo: true }])
  assert.equal(await area.count(), 0)
  await show(projects)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.match(await toggle.innerText(), /1 to check/)
  assert.equal(await target.count(), 0)
  assert.equal(await hashes(), 0)
  await toggle.press('Enter')
  await original.nth(2).waitFor()
  assert.equal(await target.count(), 3)
  assert.match(await target.first().innerText(), /Question/)
  assert.match(await target.first().innerText(), /\/work\/web/)
  assert.match(await original.first().innerText(), /Archived/)
  await target.first().press('Enter')
  await original.first().press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['web', { kind: 'task', id: 'task' }],
    ['api', { kind: 'task', id: 'task' }],
  ])
  await action('Show 1 more').click()
  await original.nth(3).waitFor()
  assert.doesNotMatch(await area.evaluate((el) => el.outerHTML), /secret excerpt|Unshared preface/)
  const used = await hashes()
  assert.ok(used > 0)
  ios.tasks[0].status = 'working'
  await show(projects)
  await action(/Open destination task.*Starting/).waitFor()
  ios.tasks[0].attempts = [{ id: 'now', status: 'working', turn: 'confirmed', worker: 'same' }]
  await show(projects)
  await action(/Open destination task.*Working/).waitFor()
  assert.equal(await hashes(), used)
  const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
  await show(projects, [primary])
  assert.doesNotMatch(await area.innerText(), /Current profile|Default|Codex/)
  const accounts = [
    primary,
    { ...primary, id: 'work', name: 'Studio' },
    { ...primary, id: 'lab', name: 'Studio' },
    { ...primary, id: 'hidden', name: 'Studio' },
  ]
  const mixed = structuredClone(projects)
  const [source, destination] = mixed
  source.workers[0].accountId = 'work'
  destination.workers[0].accountId = 'lab'
  // Names and nicknames also collide outside the visible handoff rows.
  source.workers.push({ ...source.workers[0], id: 'peer', archived: false })
  destination.workers.push({ ...destination.workers[0], id: 'alternate', accountId: 'work' })
  await show(mixed, accounts)
  const toWeb = action(/^Open destination task.*session indicator/)
  const fromApi = original.first()
  assert.match(await toWeb.innerText(), /Ari · same · Current profile · Codex · Studio #2/)
  assert.match(await fromApi.innerText(), /Nia · same · Archived · Current profile · Codex · Studio #3/)
  assert.match(await fromApi.innerText(), /Result profile differs from current profile/)
  assert.equal(await hashes(), used)
  for (const width of [1440, 320]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 900 })
      await page.evaluate((mode) => window.mode(mode), theme)
      await page.evaluate(() => document.fonts.ready)
      assert.equal(
        await area
          .locator('button')
          .evaluateAll((els) =>
            els.every(
              (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
            ),
          ),
        true,
      )
    }
  }
  assert.ok(
    await area
      .locator('.ov-handoff-identity')
      .evaluateAll((els) => els.every((el) => el.scrollHeight <= el.clientHeight + 1)),
  )
  await action(/^Open destination task.*Ari · same.*Studio #2/).press('Enter')
  await action(/^Open original task.*Nia · same.*Studio #3/)
    .first()
    .press('Space')
  assert.deepEqual(await page.evaluate(() => window.calls.slice(-2)), [
    ['web', { kind: 'task', id: 'task' }],
    ['api', { kind: 'task', id: 'task' }],
  ])
  destination.workers[0].name = 'Renamed'
  accounts[2].accountChanged = true
  await show(mixed, accounts)
  assert.match(await toWeb.innerText(), /Renamed.*Studio #2 · Sign-in changed/)
  destination.activityStale = true
  await show(mixed, accounts)
  assert.match(await toWeb.innerText(), /Studio #2 · Last known/)
  assert.doesNotMatch(await toWeb.innerText(), /Current profile|Sign-in changed/)
  delete destination.activityStale
  await show(
    mixed,
    accounts.filter((a) => a.id !== 'lab'),
  )
  assert.match(await toWeb.innerText(), /Account unavailable/)
  assert.doesNotMatch(await toWeb.innerText(), /Studio|Default/)
  accounts[2].provider = 'claude'
  accounts[2].name = 'Replacement'
  await show(mixed, accounts)
  assert.match(await toWeb.innerText(), /Codex · Account mismatch/)
  assert.doesNotMatch(await toWeb.innerText(), /Claude|Replacement/)
  destination.tasks[0].worker = 'alternate'
  accounts[1].name = 'private@example.invalid'
  await show(mixed, accounts)
  assert.match(await toWeb.innerText(), /Reassigned · Ari.*Unnamed profile/)
  assert.equal(await original.count(), 3)
  assert.doesNotMatch(
    await area.evaluate((el) => el.outerHTML),
    /example.invalid|secret excerpt|Unshared preface|Renamed/,
  )
  await toWeb.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['web', { kind: 'task', id: 'task' }])
  destination.workers.push({ ...destination.workers[1], name: 'Ambiguous' })
  await show(mixed, accounts)
  assert.match(await toWeb.innerText(), /Agent unavailable/)
  assert.doesNotMatch(await toWeb.innerText(), /Ambiguous|Ari|Current profile/)

  api.tasks[0].result += ' changed'
  await show(projects)
  assert.equal(await original.count(), 0)
  await area.getByText('Original unavailable or changed').nth(3).waitFor()
  await show([web, ios])
  assert.equal(await target.count(), 4)
  assert.equal(await original.count(), 0)
  await show([{ ...api, tasks: [api.tasks[0], api.tasks[0]] }, web, ios])
  assert.equal(await original.count(), 0)
  await show([api, web, { ...ios, tasks: [ios.tasks[1], ios.tasks[1]] }])
  assert.equal(await target.count(), 1)
  await toggle.press('Space')
  assert.equal(await target.count(), 0)
  assert.deepEqual(errors, [])
})
