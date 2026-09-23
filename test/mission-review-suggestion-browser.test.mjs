import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('reviewing unpinned stages is a local edit bound to one suggestion', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test draft owner switches')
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
        import './src/missions/missions.css'
        import './src/missions/preflight.css'
        import './src/missions/AccountReadiness.css'
        import {ReviewSuggestion} from './src/missions/ReviewSuggestion'
        const root=createRoot(document.querySelector('.ms-account-advice'))
        window.changes=[]
        window.locks=[]
        window.show=props=>flushSync(()=>root.render(props && <ReviewSuggestion {...props}
          onReviewing={open=>window.locks.push(open)}
          apply={s=>{window.changes.push(s);return props.accept}} />))
      `,
    },
    write: false,
    bundle: true,
    jsx: 'automatic',
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.setContent(`<!doctype html><div class="app"><div class="shade panel-missions"><div class="modal">
    <div class="missions"><div class="ms-footer ms-preflight"><div class="ms-preview-details">
    <details open class="ms-accounts"><summary>Accounts</summary><ul><li><div class="ms-account-advice"></div></li></ul></details>
    </div></div></div></div></div></div>`)
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const from = {
    id: 'old',
    name: 'Alex',
    role: 'Writer',
    missionVersion: 'private-key',
    nextSettings: { model: 'Alpha', effort: 'medium' },
  }
  const to = {
    ...from,
    id: 'new',
    role: 'Reviewer',
    cwd: '/repo/' + 'x'.repeat(100),
    branch: 'feature',
    nextSettings: { model: 'Alpha', effort: 'high' },
  }
  const p = { id: 'docs', cwd: '/repo', branch: 'main', workers: [from, to] }
  const steps = ['Check API', 'Pinned review', 'Update ' + 'y'.repeat(100)].map((title, i) => ({
    id: 'stage' + i,
    worker: from.id,
    title,
  }))
  const suggestion = {
    from,
    to,
    fromAccount: 'Default',
    toAccount: 'Studio',
    stamp: 'private-stamp',
    stages: [1, 3],
  }
  const show = (extra = {}) => page.evaluate((args) => window.show(args), { p, steps, suggestion, ...extra })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const review = button('Review switch')
  const apply = button('Apply to draft')
  const keep = button('Keep owner')
  const region = page.getByRole('region', { name: 'Draft owner switch' })
  const locks = () => page.evaluate(() => window.locks.splice(0))
  const changes = () => page.evaluate(() => window.changes.splice(0))
  await show()
  assert.equal(await apply.count(), 0)
  await review.press('Enter')
  await show()
  assert.deepEqual(await locks(), [true])
  const text = await region.textContent()
  for (const field of [
    'Stage 1 · Check API',
    'Stage 3 · ' + steps[2].title,
    'Pinned stage 2',
    'Alex (old)',
    'Alex (new)',
    'Writer',
    'Reviewer',
    'Default',
    'Studio',
    'Alpha',
    'medium reasoning',
    'high reasoning',
    '/repo',
    'main',
    to.cwd,
    'feature',
  ])
    assert.ok(text.includes(field), field)
  assert.doesNotMatch(text, /private-|Pinned review/)
  assert.ok(await page.locator('.ms-preview-details').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.keyboard.press('Tab')
  assert.ok(await keep.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  assert.ok(await review.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await locks(), [false])
  await review.press('Enter')
  await apply.press('Escape')
  assert.deepEqual(await locks(), [true, false])

  // Releasing a key on the new snapshot must not confirm either choice.
  await review.press('Enter')
  await apply.focus()
  await page.keyboard.down('Space')
  await show({ suggestion: { ...suggestion, stamp: 'replacement', stages: [1] } })
  await page.keyboard.up('Space')
  await show()
  assert.equal(await apply.count(), 0)
  assert.deepEqual(await locks(), [true, false])
  assert.deepEqual(await changes(), [])

  await review.press('Enter')
  await apply.press('Enter')
  await page.getByText(/Switch not applied/).waitFor()
  assert.deepEqual(await changes(), [suggestion])
  assert.deepEqual(await locks(), [true, false])
  assert.equal(await apply.count(), 0)
  await show({ accept: true })
  await review.press('Space')
  await apply.press('Enter')
  assert.deepEqual(await changes(), [suggestion])
  assert.deepEqual(await locks(), [true, false])
  await review.press('Enter')
  const accounts = page.locator('.ms-accounts > summary')
  await accounts.press('Enter')
  await page.waitForFunction(() => window.locks.at(-1) === false)
  await accounts.press('Enter')
  assert.equal(await apply.count(), 0)
  assert.deepEqual(await locks(), [true, false])
  await review.press('Enter')
  await page.evaluate(() => window.show(null))
  assert.deepEqual(await locks(), [true, false])
  await show({ disabled: true })
  assert.ok(await review.isDisabled())
  await show({ p: { ...p, activityStale: true } })
  assert.equal(await review.count(), 0)
  assert.deepEqual(await errors, [])
})
