import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { githubAction } from '../server/github/index.mjs'

const base = 'http://127.0.0.1:49183'
const key = (id, repo) => 'relay:github-watch:v1:' + encodeURIComponent(id) + ':' + repo
const repo = 'team/site'
const north = key('north', repo)
const other = key('north:other', repo)
const south = key('south', 'fork/site')
const issue = {
  kind: 'issue',
  number: 42,
  worker: 'a',
  baseline: { state: 'OPEN' },
  current: { state: 'CLOSED' },
}
const oid = 'a'.repeat(40)
const pr = {
  ...issue,
  kind: 'pr',
  baseline: { state: 'OPEN', checksState: 'SUCCESS' },
  current: { state: 'OPEN', checksState: 'FAILURE' },
  reviewed: { oid, at: Date.now() },
}

function project(id, cwd, demo = false) {
  return {
    id,
    cwd,
    demo,
    name: id === 'north:other' ? 'Orchard' : 'Site',
    branch: 'main',
    workers: [{ id: 'a', name: 'Ari', role: 'Engineer', skin: 1, chat: [] }],
    brief: { goals: '', constraints: '', conventions: '' },
    notes: [],
    messages: [],
    events: [],
    issues: [],
    tasks: [],
  }
}

// Keep the real Overview, project-scoped panel router, watch store and gh
// reader. Nothing leaves this browser context or reaches a checkout.
test('Overview shows only local GitHub changes and opens exact verified details', async (t) => {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for GitHub Overview checks')
  }
  t.after(() => browser.close())
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const projects = [
    project('north', '/a/site'),
    project('north:other', '/a/site'),
    project('south', '/b/site'),
    project('gone'),
    project('demo', '/demo', true),
  ]
  const calls = [],
    errors = [],
    reads = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  let fork = 'elsewhere/site'
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = request.url().slice(base.length)
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
          output('.css') +
          '</style><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/blank') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: { online: true, signedIn: true, projects } })
    const action = path === '/api/action' && request.postDataJSON()
    if (action.type === 'history') return route.fulfill({ json: { result: [] } })
    if (action.type !== 'githubDetail') {
      errors.push(action || path)
      return route.abort()
    }
    const { key, ...payload } = action
    calls.push(payload)
    const p = projects.find((p) => p.id === action.project)
    const origin = p.id === 'south' ? fork : 'Team/Site'
    try {
      const result = await githubAction(p, action, async (file, args, options) => {
        if (file === 'git')
          return { stdout: args.includes('rev-parse') ? options.cwd : 'git@github.com:' + origin + '.git' }
        reads.push(origin)
        const item = {
          number: 42,
          title: 'Private title',
          body: 'Private description',
          state: 'OPEN',
          updatedAt: '2026-02-01T12:00:00Z',
        }
        const commit = { oid, statusCheckRollup: { state: 'FAILURE' } }
        const repository = {
          nameWithOwner: origin,
          issue: item,
          pullRequest: { ...item, headRefOid: oid, commits: { nodes: [{ commit }] } },
        }
        return { stdout: JSON.stringify({ data: { repository } }) }
      })
      return route.fulfill({ json: { result } })
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.addInitScript(
    (watches) => {
      localStorage.setItem(
        'relay:prefs',
        JSON.stringify({
          theme: 'dark',
          start: 'overview',
          projectViews: { 'north:other': { label: 'Site' } },
        }),
      )
      localStorage.setItem('relay:project', 'south')
      for (const [k, rows] of Object.entries(watches)) localStorage.setItem(k, JSON.stringify(rows))
      window.EventSource = class {
        constructor() {
          window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
        }
        close() {}
      }
    },
    {
      [north]: [
        { ...pr, observedAt: Date.now() - 3600000 },
        { ...issue, current: undefined, number: 2 },
      ],
      [other]: [issue],
      [south]: [
        {
          ...pr,
          baseline: { ...pr.baseline, state: 'DRAFT', mergeState: 'CLEAN' },
          current: { ...pr.current, mergeState: 'DIRTY' },
        },
      ],
      [key('north', 'old/site')]: [{ ...issue, number: 7, worker: 'archived' }],
      [key('gone', repo)]: [{ ...issue, number: 8, observedAt: Date.now() + 3600000 }],
      [key('demo', repo)]: [pr],
      [key('removed', repo)]: [issue],
      [key('north', 'bad/../origin')]: [issue],
      [key('north', 'bad/watch')]: [{ ...issue, number: -1 }],
    },
  )
  await page.goto(base)
  await page.waitForFunction(() => !!window.publish)
  await page.evaluate((projects) => window.publish({ online: true, signedIn: true, projects }), projects)
  await page.locator('.ov').waitFor()
  const card = page.getByRole('region', { name: 'Tracked GitHub changes' })
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const row = (name) => card.getByRole('button', { name })
  const back = () => button('Back to overview').press('Enter')
  const fit = async () =>
    assert.ok(
      await card.evaluate((el) =>
        [el, ...el.querySelectorAll('button')].every(
          (b) => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= innerWidth + 1,
        ),
      ),
    )
  await button(/GitHub changes.*5 pending/).press('Enter')
  assert.equal(await card.locator('.ov-gh-item').count(), 3)
  await page.keyboard.press('Tab')
  assert.equal(await card.locator('.ov-gh-item:focus').count(), 1)
  await button('Show all 5 changes').tap()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  assert.match(await row(/fork\/site/).innerText(), /Checks · Passed → Failed/)
  assert.match(await card.innerText(), /Seen 1h ago/)
  assert.match(await card.innerText(), /Age unknown/)
  assert.match(await card.innerText(), /Owner unavailable/)
  assert.ok(await row(/Issue #8/).isDisabled())
  await fit()
  await page.setViewportSize({ width: 320, height: 660 })
  await fit()
  assert.deepEqual(calls, [])

  const detail = { type: 'githubDetail', kind: 'pr', number: 42 }
  await row(/north · .*team\/site · PR #42/).press('Enter')
  await button('Acknowledge').waitFor()
  assert.deepEqual(calls, [{ ...detail, project: 'north', repo }])
  assert.equal(await page.locator('.gh-checkout').innerText(), 'Site · /a/site · north')
  await back()
  await row(/old\/site/).waitFor({ state: 'hidden' })
  await card.getByText('Seen just now').waitFor()
  const saved = await page.evaluate((k) => localStorage.getItem(k), north)
  assert.doesNotMatch(saved, /Private/)
  assert.ok(JSON.parse(saved)[0].reviewed)
  assert.ok(JSON.parse(saved)[0].current)
  await row(/north · .*team\/site · PR #42/).tap()
  await button('Acknowledge').press('Space')
  await back()
  await row(/north · .*team\/site · PR #42/).waitFor({ state: 'hidden' })
  assert.deepEqual(reads, ['Team/Site', 'Team/Site'])

  // A stale key cannot redirect to another owner's pull request.
  await row(/fork\/site · PR #42/).press('Enter')
  await page.getByText(/The GitHub origin changed/).waitFor()
  assert.deepEqual(calls.at(-1), { ...detail, project: 'south', repo: 'fork/site' })
  assert.equal(reads.length, 2)
  await back()
  await row(/fork\/site.*Origin unverified/).waitFor()
  fork = ''
  await row(/fork\/site/).press('Enter')
  await page.getByText(/Use a GitHub.com origin/).waitFor()
  assert.equal(reads.length, 2)
  fork = 'fork/site'
  await button('Try again').press('Enter')
  await button('Stop tracking').click()
  await back()
  await row(/fork\/site/).waitFor({ state: 'hidden' })
  assert.equal(reads.at(-1), fork)

  // The other project has the same name, path, repository and number.
  await page.setViewportSize({ width: 1280, height: 880 })
  await fit()
  const second = await context.newPage()
  await second.goto(base + '/blank')
  await second.evaluate(
    ([key, other]) => {
      localStorage.removeItem(key)
      localStorage.removeItem(other)
    },
    [key('gone', repo), other],
  )
  await card.waitFor({ state: 'hidden' })
  // Another tab can refresh a new origin for a project already read here.
  await second.evaluate(({ k, issue }) => localStorage.setItem(k, JSON.stringify([issue])), {
    k: key('south', 'new/site'),
    issue,
  })
  await row(/new\/site · Issue #42/).waitFor()
  await second.evaluate((k) => localStorage.removeItem(k), key('south', 'new/site'))
  await card.waitFor({ state: 'hidden' })
  await second.evaluate(({ k, issue }) => localStorage.setItem(k, JSON.stringify([issue])), {
    k: other,
    issue,
  })
  await row(/Site · .*north:other.*Issue #42/).waitFor()
  await page.evaluate((k) => {
    const read = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (key === k) throw new DOMException('Denied', 'SecurityError')
      return read.call(this, key)
    }
    window.restore = () => {
      Storage.prototype.getItem = read
      window.dispatchEvent(new Event('focus'))
    }
    window.dispatchEvent(new Event('focus'))
  }, other)
  await card.getByText(/Saved tracking is unavailable/).waitFor()
  assert.equal(await row(/Issue #42/).count(), 0)
  await page.evaluate(() => window.restore())
  await page.evaluate((k) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === k) throw new DOMException('Full', 'QuotaExceededError')
      write.call(this, key, value)
    }
  }, other)
  await row(/north:other.*Issue #42/).press('Enter')
  await button('Acknowledge').waitFor()
  assert.deepEqual(calls.at(-1), { ...detail, project: 'north:other', kind: 'issue', repo })
  await back()
  await row(/This tab only.*Returned to acknowledged state/).waitFor()
  await second.evaluate((k) => localStorage.removeItem(k), other)
  await card.getByText(/Tracking differs between tabs/).waitFor()
  assert.equal(await row(/Issue #/).count(), 0)
  const count = calls.length
  await second.evaluate(({ k, issue }) => localStorage.setItem(k, JSON.stringify([issue])), {
    k: south,
    issue,
  })
  const added = row(/fork\/site · Issue #42/)
  await added.waitFor()
  // Same-frame removal can precede a storage event. Re-check before opening.
  await added.evaluate((b, key) => {
    localStorage.removeItem(key)
    b.click()
  }, south)
  await added.waitFor({ state: 'hidden' })
  assert.equal(calls.length, count)
})
