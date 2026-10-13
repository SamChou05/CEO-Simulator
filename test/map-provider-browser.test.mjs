import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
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
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, accounts]) => flushSync(() => root.render(
          <TeamMap p={p} accounts={accounts} motion={false} open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 760 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (...args) =>
    page.evaluate(async (args) => {
      window.show(args)
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, args)
  return { page, show }
}

test('Map identifies the saved provider in cards, peers, Files and keyboard search', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = makeProject('Mixed', '/fixture', 'main')
  const primary = {
    id: 'default',
    name: 'Default',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [],
  }
  const secondary = { ...primary, id: 'claude_demo', provider: 'claude', name: 'Studio' }
  const other = { ...primary, id: 'work', name: 'Studio' }
  const analyst = {
    id: 'a',
    name: 'Analyst',
    role: 'Explain',
    branch: 'PRIVATE_BRANCH',
    cwd: '/private-home',
    skin: 2,
    chat: [],
    accountId: secondary.id,
    provider: 'claude',
    receiveDelegation: false,
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    codex: 'acct:claude_demo:' + Buffer.from('private-thread').toString('base64url'),
  }
  p.workers.push({ id: 'w', name: 'Writer', role: 'Docs', skin: 1, chat: [] }, analyst, {
    id: 'e',
    name: 'Editor',
    role: 'Check',
    skin: 3,
    chat: [],
    accountId: other.id,
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const finder = button('Find agents by account')
  const query = page.getByRole('searchbox', { name: 'Search accounts and agents' })
  const focus = button('Focus Analyst')
  const inspector = page.getByRole('complementary', { name: 'Map inspector' })
  const account = focus.locator('.map-card-account')
  const accounts = [primary, secondary, other]
  for (const width of [1100, 320]) {
    await page.setViewportSize({ width, height: 650 })
    await show(p, accounts)
    assert.match(await focus.getAttribute('aria-description'), /Claude account · Studio/)
    assert.match(await account.innerText(), /Claude · Studio/)
    assert.match(await button('Focus Editor').getAttribute('aria-description'), /Codex account · Studio/)
    await button('Focus Writer').press('Enter')
    assert.equal(
      await button('Focus checkout peer Editor').getAttribute('aria-description'),
      'Codex account · Studio',
    )
    assert.equal(await button('Focus checkout peer Analyst').count(), 0)
    assert.match(await focus.getAttribute('aria-description'), /Text only · No checkout/)
    assert.doesNotMatch(
      await focus.evaluate((el) => el.outerHTML),
      /PRIVATE_BRANCH|private-home|isolated|shared ×/,
    )
    await finder.press('Enter')
    await query.fill('studio CLAUDE')
    const results = page.locator('.map-account-results button')
    assert.equal(await results.count(), 1)
    assert.match(await results.innerText(), /Analyst\s+Claude · Studio/)
    await query.press('Enter')
    assert.equal(await focus.getAttribute('aria-pressed'), 'true')
    assert.equal(await inspector.locator('.mi-account').innerText(), 'Claude account · Studio')
    assert.match(await inspector.innerText(), /No checkout or tools/)
    assert.doesNotMatch(
      await inspector.evaluate((el) => el.outerHTML),
      /PRIVATE_BRANCH|private-home|Shared checkout/,
    )
    await button('Open thread').press('Enter')
    await button('Files').press('Enter')
    assert.match(await focus.getAttribute('title'), /Text only · No checkout/)
    assert.doesNotMatch(
      await focus.evaluate((el) => el.outerHTML),
      /PRIVATE_BRANCH|private-home|isolated|shared ×/,
    )
    assert.equal(await account.getAttribute('title'), 'Claude account · Studio')
    assert.ok(
      await focus.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
      ),
    )
    await button('All').press('Enter')
  }
  assert.deepEqual(
    await page.evaluate(() => window.opened),
    Array(2).fill({ kind: 'thread', id: analyst.id }),
  )

  await show(p, [primary, { ...secondary, online: false }])
  assert.match(await focus.getAttribute('aria-description'), /Claude account · Studio · Offline/)
  await finder.press('Enter')
  await query.fill('claude')
  const recycled = { ...secondary, provider: 'codex', name: 'Replacement', models: [{ id: 'Wrong' }] }
  analyst.nextSettings = { model: 'Wrong' }
  await show(p, [primary, recycled])
  await page.getByText('No matching agents on this map.').waitFor()
  await query.press('Enter')
  assert.ok(await query.isVisible())
  await query.press('Escape')
  for (const [profiles, warning] of [
    [[primary, recycled], 'Mismatch'],
    [[primary], 'Unavailable'],
    [[primary, secondary, secondary], 'Unavailable'],
  ]) {
    await show(p, profiles)
    assert.equal(await account.innerText(), warning)
    assert.equal(await focus.locator('.model-hint').count(), 0)
    assert.doesNotMatch(
      await focus.getAttribute('aria-description'),
      /Replacement|Studio|Default|acct:|Wrong/,
    )
  }
  // The reverse mismatch must also fail closed for workers saved before providers.
  await show(p, [primary, secondary, { ...other, provider: 'claude' }])
  assert.equal(await button('Focus Editor').locator('.map-card-account').innerText(), 'Mismatch')
  await show(p, [primary, { ...secondary, provider: '/private/unsupported' }])
  assert.equal(await account.innerText(), 'Mismatch')
  assert.doesNotMatch(await page.locator('#root').innerHTML(), /private\/unsupported/)
  analyst.threadAccountMismatch = true
  analyst.run = { turn: 'current', settings: { model: analyst.model, effort: analyst.effort } }
  await show(p, accounts)
  assert.equal(await account.innerText(), 'Mismatch')
  assert.match(
    await focus.getAttribute('aria-description'),
    /Current turn · claude-sonnet-4-6 · medium reasoning/,
  )
  assert.doesNotMatch(await page.locator('#root').innerHTML(), /acct:|claude_demo|private-thread/)
})
