import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Office profile checks')
    return
  }
  t.after(() => browser.close())
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import '@fontsource-variable/inter/index.css'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {Office} from './src/Office'
      import {defaults} from './src/preferences'
      const root=createRoot(document.querySelector('#root'))
      window.actions=[]
      window.render=({p,accounts,labels})=>flushSync(()=>root.render(
        <Office p={p} accounts={accounts} open={panel=>actions.push(panel)}
          act={async type=>actions.push(type)}
          ui={{prefs:{...defaults,motion:false,labels},theme:'light',view:()=>{}}}/>
      ))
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
  const page = await browser.newPage({ offline: true, viewport: { width: 940, height: 760 } })
  page.setDefaultTimeout(3500)
  const faults = []
  page.on('pageerror', (e) => faults.push(e.message))
  page.on('request', (r) => faults.push(r.url()))
  await page.setContent('<!doctype html><div id="root"></div>')
  await page.addStyleTag({ content: output('.css') + '#root{display:flex;height:100dvh}' })
  await page.addScriptTag({ content: output('.js') })
  const show = (p, accounts, labels = 'task') =>
    page.evaluate(
      async (data) => {
        window.render(data)
        await document.fonts.ready
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      },
      { p, accounts, labels },
    )
  return { page, show, faults }
}

test('Office keeps agent and assignment primary while profiles refresh and keyboard search follows the exact desk', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show, faults } = app
  const base = { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: true }
  const lab = { ...base, id: 'internal-id', provider: 'claude', name: 'Lab', online: false }
  const accounts = [base, lab]
  const worker = { id: 'a', name: 'Ada', role: 'Engineer', skin: 0, chat: [] }
  const other = {
    ...worker,
    id: 'b',
    name: 'Bo',
    accountId: lab.id,
    provider: 'claude',
    cwd: '/private/path',
  }
  const p = {
    id: 'p',
    workers: [worker, other],
    tasks: [{ worker: 'b', id: 'task', title: 'Review', status: 'queued', deps: [] }],
    messages: [],
    issues: [],
    events: [],
  }
  const desk = page.getByRole('button', { name: 'Open Bo · Engineer', exact: true })
  const profile = desk.locator('.desk-profile')
  await show(p, accounts)
  assert.deepEqual(await page.locator('.desk-profile').allTextContents(), [
    'Codex · Default',
    'Claude · Lab · Offline',
  ])
  assert.match(await desk.getAttribute('aria-description'), /Claude · Lab · Offline · Text only/)
  assert.doesNotMatch(await desk.getAttribute('title'), /checkout|private|internal-id/i)
  lab.online = true
  await show(p, accounts)
  assert.equal(await profile.innerText(), 'Claude · Lab')
  await show({ ...p, activityStale: true }, accounts)
  assert.equal(await profile.innerText(), 'Claude · Lab · Last known')
  await show(p, [base])
  assert.equal(await profile.innerText(), 'Claude · Account unavailable')
  await show(p, [base, { ...lab, provider: 'codex' }])
  assert.equal(await profile.innerText(), 'Claude · Account mismatch')

  lab.name = 'Research' + 'Group'.repeat(10)
  for (const [width, height] of [
    [320, 568],
    [940, 760],
  ]) {
    await page.setViewportSize({ width, height })
    await show(p, accounts, 'both')
    assert.equal(await desk.locator('.desk-headline').innerText(), 'Review')
    assert.equal(await desk.locator('.desk-owner').innerText(), 'Bo')
    assert.equal(await desk.locator('.pill').innerText(), 'Queued')
    assert.ok(
      await desk.locator('.worker-tag').evaluate((tag) => {
        const nodes = ['.desk-headline', '.desk-owner > span', '.pill', '.desk-profile'].map((q) =>
          tag.querySelector(q),
        )
        const [headline, owner, pill, label] = nodes.map((el) => el.getBoundingClientRect())
        const box = tag.getBoundingClientRect()
        return (
          nodes.slice(0, 3).every((el) => el.scrollWidth <= el.clientWidth) &&
          headline.top >= box.top &&
          headline.bottom <= owner.top &&
          Math.max(pill.bottom, owner.bottom) <= label.top &&
          label.bottom <= box.bottom &&
          label.height >= 11 &&
          label.width > 65 &&
          label.right <= box.right &&
          box.right <= innerWidth
        )
      }),
      'Desk label fit at ' + width,
    )
  }
  await page.setViewportSize({ width: 320, height: 568 })
  const many = {
    ...p,
    workers: [
      ...p.workers,
      ...Array.from({ length: 10 }, (_, i) => ({ ...worker, id: 'other' + i, name: 'Test' + i })),
    ],
  }
  await show(many, accounts)
  assert.match(await desk.getAttribute('title'), /Claude · Research/)
  await desk.press('/')
  const search = page.getByRole('combobox')
  await search.fill('internal-id')
  assert.equal(await page.getByRole('option').count(), 0)
  // A matching nickname moving to another profile must not retarget Enter.
  await search.fill('research')
  await show(many, [
    { ...base, name: lab.name },
    { ...lab, name: 'Lab' },
  ])
  await search.press('Enter')
  assert.equal(await search.getAttribute('aria-activedescendant'), null)
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  await show(many, accounts)
  await search.fill('research claude')
  const result = page.getByRole('option')
  assert.match(await result.innerText(), /Claude · Research/)
  assert.ok(await result.evaluate((el) => el.scrollWidth <= el.clientWidth && el.offsetHeight < 180))
  await show({ ...many, workers: many.workers.toReversed() }, [lab, base])
  await search.press('Enter')
  await desk.locator('.desk-profile').waitFor()
  assert.ok(await desk.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions), [{ kind: 'thread', id: 'b' }])

  await show({ ...p, demo: true }, accounts)
  assert.equal(await page.locator('.desk-profile').count(), 0)
  await show({ ...p, workers: [worker, { ...worker, id: 'b', name: 'Bo' }] }, [base])
  assert.equal(await page.locator('.desk-profile').count(), 0)
  assert.doesNotMatch(await desk.getAttribute('aria-description'), /Codex|Claude/)
  assert.deepEqual(faults, [])
})
