import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { quietThread } from '../src/attention/signals.mjs'

// Same record IDs in both repositories, including the source check run.
function fixture(name) {
  const at = Date.now() - 60_000
  const worker = 'qa'
  const task = { worker, at, deps: [], context: '', expected: '' }
  const result = 'Publish ' + name + ' manual'
  const hold = 'Restore ' + name + ' checkout'
  const check = {
    id: 'run',
    name: 'lint',
    source: 'package.json',
    worker,
    branch: 'main',
    cwd: '/fixtures/' + name,
    revision: 'a'.repeat(40),
    startedAt: at,
    endedAt: at + 1,
    status: 'passed',
    code: 0,
    stdout: { bytes: 32, digest: 'b'.repeat(64) },
    stderr: { bytes: 0, digest: 'c'.repeat(64) },
  }
  return {
    id: name.toLowerCase(),
    name,
    branch: 'main',
    messages: [],
    workers: [{ id: worker, name: 'Nova', role: 'QA', skin: 1, chat: [] }],
    tasks: [
      { ...task, id: 'done', title: result, status: 'completed' },
      { ...task, id: 'lint', title: 'Lint ' + name + ' source', status: 'working', checkRuns: [check] },
      { ...task, id: 'hold', title: hold, status: 'waiting', waitReason: 'Commit unavailable.' },
    ],
    issues: [{ id: 'grant', worker, at, kind: 'permission', title: 'Allow ' + name + ' checks?' }],
    notes: [
      { id: 'policy', worker, at, decision: true, text: 'Keep ' + name + ' links valid.' },
      { id: 'note', worker, at, text: 'Artifact ' + 'Z'.repeat(125) },
    ],
    events: [
      { id: 'event', worker, at: at + 2, kind: 'task', ref: 'done', text: 'Completed “' + result + '”' },
    ],
  }
}

async function harness() {
  const result = await build({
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
        import { Overview } from './src/overview/Overview'
        const root = createRoot(document.querySelector('.work-inner'))
        window.links = []
        const go = (panel,p) => window.links.push([p.id,panel])
        window.render = projects => flushSync(() => root.render(<Overview projects={projects} go={go} nav={() => {}} />))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style><body style="margin:0">
    <div class="app"><main><section class="work"><div class="work-inner"></div></section></main></div>
    <script>${output('.js')}</script>`
}

function controls(page, name) {
  const card = page.getByRole('article', { name, exact: true })
  const toggle = card.getByRole('button', { name: 'Since last review for ' + name })
  const region = card.getByRole('region', { name: 'Review summary for ' + name })
  const row = (name) => region.getByRole('button', { name })
  const follow = async (title, panel) => {
    await row(title).click()
    assert.deepEqual(await page.evaluate(() => window.links.splice(0)), [[name.toLowerCase(), panel]])
  }
  return {
    region,
    row,
    follow,
    toggle,
    mark: row('Mark project reviewed'),
    mute: region.getByRole('checkbox', { name: 'Mute routine updates' }),
  }
}

async function checkWidths(page, region) {
  for (const width of [1180, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    for (const theme of ['light', 'dark']) {
      await page.evaluate(async (value) => {
        document.documentElement.dataset.theme = value
        await document.fonts.ready
      }, theme)
      const overflow = await region.evaluate((root) =>
        [root.closest('.work'), root, ...root.querySelectorAll('button,label,div')]
          .filter((el) => {
            const bounds = el.getBoundingClientRect()
            return bounds.left < -1 || bounds.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1
          })
          .map((el) => el.className || el.textContent),
      )
      assert.deepEqual(overflow, [], theme + ' at ' + width)
    }
  }
}

async function checkTiedReviews(page, render, reload, storage) {
  const p = fixture('Elm')
  const legacy = 'relay:recap:review:v1:' + JSON.stringify([!!p.demo, p.id])
  const cutoff = p.events[0].at
  const change = (id, decision = true) => ({ id, decision, at: cutoff + 1, text: 'Private wording ' + id })
  p.notes.push(change('first'))
  const other = { ...structuredClone(p), id: 'oak', name: 'Oak' }
  const elm = controls(page, p.name)
  const oak = controls(page, other.name)
  const risk = elm.row('Allow Elm checks?')
  const reviewed = elm.row(/Publish Elm|Private wording/)
  const mark = async () => {
    await elm.mark.click()
    assert.doesNotMatch(JSON.stringify(await storage()), /Private wording|Allow Elm checks|Publish Elm/)
    await risk.waitFor()
  }

  // Opening a legacy review keeps its exclusive cutoff and writes nothing.
  await page.evaluate(([key, at]) => localStorage.setItem(key, String(at)), [legacy, cutoff])
  const before = await storage()
  await reload([p, other])
  await elm.toggle.click()
  assert.equal(await elm.row(/Publish Elm|Keep Elm links/).count(), 0)
  await elm.row('Private wording first').waitFor()
  await risk.waitFor()
  assert.deepEqual(await storage(), before)
  await mark()
  assert.notDeepEqual(await storage(), before)
  assert.equal(await reviewed.count(), 0)

  // Two late rows share the exact millisecond of the already reviewed decision.
  await elm.mute.check()
  p.notes.unshift(change('second'), change('finding', false))
  await render([other, p])
  await elm.follow('Private wording second', { kind: 'brief', id: 'second' })
  assert.equal(await reviewed.count(), 1)
  assert.ok(await elm.mark.isDisabled())
  await elm.row('Include 1 hidden update to review').click()
  await elm.row('Private wording finding').waitFor()
  await mark()

  p.notes.reverse()
  await reload([p, other])
  await elm.toggle.click()
  await elm.mute.uncheck()
  assert.equal(await reviewed.count(), 0)
  assert.ok(await elm.mark.isDisabled())
  p.notes.push(change('third'))
  await render([other, p])
  await elm.row('Private wording third').waitFor()
  await mark()
  await reload([other, p])
  await elm.toggle.click()
  assert.equal(await reviewed.count(), 0)
  await risk.waitFor()
  await oak.toggle.click()
  await oak.row('Private wording first').waitFor()
  const after = await storage()
  for (const [key, value] of Object.entries(before)) if (key !== legacy) assert.equal(after[key], value)
}

test('per-project recap links, mute and review markers', { timeout: 20_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for recap checks')
  }
  t.after(() => browser.close())
  const html = await harness()
  const origin = 'http://127.0.0.1:49198/'
  const page = await browser.newPage()
  await page
    .context()
    .route('**/*', (route) =>
      route.request().url() === origin
        ? route.fulfill({ contentType: 'text/html', body: html })
        : route.abort(),
    )
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3000)
  const projects = [fixture('Garden'), fixture('Harbor')]
  const render = (snapshot = projects) => page.evaluate((p) => window.render(p), snapshot)
  const reload = async (snapshot = projects) => {
    await page.goto(origin)
    await render(snapshot)
  }
  await reload()
  const garden = controls(page, 'Garden')
  const harbor = controls(page, 'Harbor')
  const activity = page.getByRole('region', { name: 'Review activity' })
  const storage = () => page.evaluate(() => ({ ...localStorage }))
  const checkLink = { kind: 'task', id: 'lint', tab: 'checks', source: 'run' }
  const routine = garden.row(/Publish Garden|Lint Garden|Artifact/)
  const risk = garden.row('Restore Garden checkout')
  await garden.toggle.waitFor()
  assert.equal(await garden.region.count(), 0)
  const initial = await storage()
  await garden.toggle.click()
  await garden.region.getByText(/First review/).waitFor()
  await garden.region.getByRole('heading', { name: 'Still needs attention' }).waitFor()
  assert.equal(await harbor.region.count(), 0)
  assert.deepEqual(await storage(), initial)
  await garden.follow('Publish Garden manual', { kind: 'task', id: 'done' })
  await garden.follow('Lint Garden source', checkLink)
  await garden.follow('Keep Garden links', { kind: 'brief', id: 'policy' })
  await garden.follow('Restore Garden checkout', { kind: 'task', id: 'hold' })
  await checkWidths(page, garden.region)

  await garden.mute.check()
  assert.equal(await routine.count(), 0)
  assert.ok(await garden.mark.isDisabled())
  await garden.follow('Allow Garden checks?', { kind: 'issue', id: 'grant' })
  await garden.row('Include 3 hidden updates to review').click()
  assert.equal(await routine.count(), 3)
  assert.ok(await garden.mark.isEnabled())
  assert.ok(await garden.mute.isChecked())
  await reload()
  await garden.toggle.click()
  assert.ok(await garden.mute.isChecked())
  await garden.region.getByText(/First review/).waitFor()
  await garden.row('Keep Garden links').waitFor()
  await risk.waitFor()
  assert.equal(await routine.count(), 0)
  await harbor.toggle.click()
  assert.equal(await harbor.mute.isChecked(), false)
  await harbor.row('Lint Harbor source').waitFor()
  await harbor.toggle.click()
  await garden.mute.uncheck()
  assert.equal(await routine.count(), 3)

  await garden.mark.click()
  assert.equal(await routine.count(), 0)
  assert.equal(await garden.row('Keep Garden links').count(), 0)
  await risk.waitFor()
  assert.equal((await storage())['relay:read'], undefined)
  await activity.getByRole('button', { name: /Publish Garden/ }).waitFor()
  await activity.getByRole('button', { name: 'Mark reviewed' }).click()
  await reload()
  await garden.toggle.click()
  await risk.waitFor()
  assert.equal(await risk.locator('time').count(), 0)
  assert.ok(await garden.mark.isDisabled())
  await garden.row('Allow Garden checks?').waitFor()
  assert.equal(await routine.count(), 0)
  // The next snapshot can arrive after review with a record dated before the click.
  const at = projects[0].events[0].at + 1
  projects[0].notes.push({ id: 'update', at, text: 'Garden redirect verified.' })
  await render()
  await garden.follow('Garden redirect verified', { kind: 'brief', id: 'update' })

  // Neither project review nor the workspace activity marker consumes Harbor.
  await harbor.toggle.click()
  await harbor.region.getByText(/First review/).waitFor()
  assert.equal(await harbor.mute.isChecked(), false)
  await harbor.follow('Lint Harbor source', checkLink)
  const globalReview = (await storage())['relay:read']
  assert.ok(Number(globalReview) > 0)
  await harbor.mark.click()
  assert.equal((await storage())['relay:read'], globalReview)
  await garden.row('Garden redirect verified').waitFor()

  // A demo with an overlapping project ID still has its own first review.
  await render([{ ...fixture('Harbor'), demo: true }])
  await harbor.toggle.click()
  await harbor.region.getByText(/First review/).waitFor()
  await harbor.row('Publish Harbor manual').waitFor()

  await checkTiedReviews(page, render, reload, storage)

  const pine = fixture('Pine')
  const pending = pine.issues.pop()
  pine.tasks.pop()
  pine.events.push(
    ...Array.from({ length: 199 }, (_, i) => ({ id: 'log' + i, at, kind: 'command', text: 'ok' })),
  )
  const text = JSON.stringify([quietThread(pine, pine.workers[0], null, Date.now())])
  const key = 'relay:attention:threads:v1'
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, text])
  const quiet = controls(page, 'Pine')
  await render([pine])
  await quiet.toggle.click()
  await quiet.region.getByText(/Older changes may be missing/).waitFor()
  await quiet.row('Keep Pine links').waitFor()
  assert.equal(await quiet.row('Publish Pine manual').count(), 0)
  pine.issues.push(pending)
  await render([pine])
  await quiet.row('Allow Pine checks?').waitFor()
  await quiet.row('Publish Pine manual').waitFor()
  assert.equal((await storage())[key], text)

  // When browser storage is unavailable, the marker lasts only in memory.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error('Storage denied')
    }
  })
  await quiet.mark.click()
  await quiet.region.getByText(/Browser storage is unavailable/).waitFor()
  assert.equal(await quiet.row('Publish Pine manual').count(), 0)
  await quiet.row('Allow Pine checks?').waitFor()
  assert.deepEqual(await page.evaluate(() => window.links), [])
  assert.deepEqual(errors, [])
})
