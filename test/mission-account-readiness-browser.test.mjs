import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolveTurnSettings } from '../server/turn-settings.mjs'

const primary = {
  id: 'default',
  name: 'Default',
  provider: 'codex',
  online: true,
  signedIn: true,
  models: [{ id: 'A', name: 'A' }],
}
const studio = { ...primary, id: 'work', name: 'Studio', models: [] }
const offline = { ...primary, id: 'test', name: 'Testing', online: false, signedIn: false }
const plan = {
  missionId: 'draft',
  goal: 'Release checks',
  steps: ['Sam', 'Lee', 'Ari', 'Lee'].map((worker, i) => ({
    id: 's' + i,
    title: 'Check ' + i,
    worker,
    context: '',
    expected: '',
    files: 'part' + i,
    deps: [],
    codeDeps: [],
    review: false,
  })),
}

test('mission preview compares next models only against selected account catalogs', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission preview checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('.modal'))
      window.sent = []
      window.render = ({p, snapshot}) => flushSync(() => root.render(
        <Missions p={p} snapshot={snapshot} panel={{kind:'missions'}} close={()=>{}}
          open={v=>window.sent.push(v)} act={async type=>window.sent.push(type)} />
      ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html data-theme="dark"><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div></html>',
    }),
  )
  await page.goto('https://relay.test/')
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  await page.evaluate((plan) => localStorage.setItem('relay:missions:draft:one', JSON.stringify(plan)), plan)
  async function show(accounts, more = {}, studioSettings) {
    const snapshot = { online: true, signedIn: true, models: primary.models, accounts }
    const workers = ['Sam', 'Lee', 'Ari', 'Una'].map((name, skin) => {
      const w = {
        id: name,
        name,
        skin,
        role: 'Developer',
        chat: [],
        accountId: [undefined, 'work', 'test', 'work'][skin],
        model: 'A',
        effort: 'high',
      }
      return {
        ...w,
        nextSettings:
          name === 'Lee' && studioSettings ? studioSettings : resolveTurnSettings({}, w, snapshot),
      }
    })
    const p = {
      id: 'one',
      name: 'Release',
      cwd: '/fixture',
      workers,
      issues: [],
      tasks: [],
      messages: [],
      usage: {
        workers: workers.map((w) => ({ worker: w.id, active: false })),
        limits: { concurrent: 4, turns: 0, peer: 0 },
      },
      ...more,
    }
    await page.evaluate((input) => window.render(input), { p, snapshot })
  }
  await show([studio, offline, primary])
  assert.deepEqual(errors, [])
  const toggle = page.getByRole('button', { name: 'Launch preview' })
  const launch = page.getByRole('button', { name: 'Launch mission' })
  await toggle.press('Enter')
  const details = page.locator('.ms-accounts')
  const summary = details.locator('summary')
  const rows = details.getByRole('listitem')
  assert.equal(await rows.count(), 0)
  await summary.press('Space')
  assert.equal(await rows.count(), 3)
  assert.match(await rows.nth(0).innerText(), /Default · Signed in\s+A · Listed/)
  assert.match(await rows.nth(1).innerText(), /Lee · Stages 2, 4\s+Studio · Signed in\s+A · Support unknown/)
  assert.match(await rows.nth(1).innerText(), /high reasoning · Support unknown/)
  assert.match(await rows.nth(2).innerText(), /Testing · Offline\s+A · Support unknown/)
  assert.match(await details.innerText(), /Quota unchecked/)
  assert.equal(await launch.isEnabled(), true)
  const forecast = page.getByRole('list', { name: 'Stage estimates' })
  assert.match(await forecast.innerText(), /Testing · Offline/)
  assert.match(await forecast.getByRole('listitem').nth(1).innerText(), /Could start/)
  // A projected setting can disagree with a refreshed catalog. Keep the
  // intended model visible and flag only its incompatible effort.
  const catalog = [{ id: 'A', name: 'A', efforts: ['low'] }]
  await show([primary, { ...studio, models: catalog }, offline], {}, { model: 'A', effort: 'high' })
  assert.match(await rows.nth(1).innerText(), /A · Listed\s+high reasoning · Not listed/)
  assert.match(await rows.nth(1).locator('.ms-caution').innerText(), /high reasoning/)
  assert.equal(await launch.isEnabled(), true)
  await show([primary, { ...studio, models: catalog }, offline], {}, { model: 'A', effort: 'low' })
  assert.match(await rows.nth(1).innerText(), /low reasoning · Listed/)
  await show([primary, { ...studio, models: [{ id: 'B', name: 'B' }] }, offline])
  assert.match(await rows.nth(1).innerText(), /A · Not listed/)
  // Provider data can arrive before the server's explicit mismatch flag.
  await show([primary, { ...studio, provider: 'claude' }, offline], {
    accountRecommendations: { order: [{ id: 'work', name: 'Studio' }] },
  })
  const mismatch = rows.nth(1)
  assert.match(await mismatch.innerText(), /Thread and account do not match/)
  assert.doesNotMatch(await mismatch.innerText(), /Studio|Signed in|Keep |Consider /)
  const owner = page.locator('.ms-owner-line').filter({ hasText: 'Lee' })
  await owner.getByText('Owner settings', { exact: true }).press('Enter')
  assert.match(await owner.locator('details').innerText(), /Thread and account do not match/)
  assert.doesNotMatch(await owner.locator('details').innerText(), /Studio/)
  assert.match(await forecast.getByRole('listitem').nth(1).innerText(), /Thread and account do not match/)
  await show([primary, studio, offline], { activityStale: true })
  assert.equal(await rows.filter({ hasText: 'Stale snapshot' }).count(), 3)
  assert.doesNotMatch(await details.innerText(), /Signed in|Listed/)
  await show([primary, { ...studio, models: primary.models, accountChanged: true }, offline])
  assert.match(await rows.nth(1).innerText(), /Studio · Sign-in changed\s+A · Support unknown/)
  assert.match(await forecast.getByRole('listitem').nth(1).innerText(), /Studio · Sign-in changed/)
  assert.match(await forecast.getByRole('listitem').first().innerText(), /Could start/)
  await show([primary, { ...studio, signedIn: false }, offline])
  assert.match(await rows.nth(1).innerText(), /Signed out/)
  await show([primary, studio, studio, offline])
  assert.match(await rows.nth(1).innerText(), /Unavailable/)
  await show(undefined)
  assert.match(await rows.nth(0).innerText(), /A · Listed/)
  assert.match(await rows.nth(1).innerText(), /Unavailable/)
  await show([primary, { ...studio, name: 'verylongname'.repeat(8) }, offline])
  assert.ok(await page.locator('.ms-preview-details').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await summary.press('Escape')
  assert.ok(await toggle.evaluate((el) => el === document.activeElement))
  await show([primary, studio, offline], { demo: true })
  await toggle.press('Enter')
  assert.equal(await details.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.sent), [])
  assert.deepEqual(errors, [])
})
