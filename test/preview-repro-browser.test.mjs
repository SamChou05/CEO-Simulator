import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49300/'
const start = 'http://127.0.0.1:49301/orders?mode=edit#details'
const label = 'Save button'
const note = 'Edit the address and tap Save.'
const steps = '1. Open the order editor.\n2. Save changes and return to order details.'
const expected = 'The new address appears.'
const actual = 'The old address remains.'

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Preview from './src/preview/Preview'
        const root = createRoot(document.querySelector('.modal'))
        window.render = (id, archived = false) => {
          const workers = [{id:'a',name:'Ari'}, {id:'b',name:'Bo',archived}]
          root.render(<Preview p={{id, name:id, workers}}
            panel={{kind:'preview', worker:'a'}}
            act={() => { throw new Error('Unexpected submission') }}
            open={panel => window.opened = panel} close={() => root.unmount()} />)
        }
        window.render('Garden')
      `,
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style>
    <div class="app"><div class="shade panel-preview"><div class="modal" role="dialog"></div></div></div>
    <script>${output('.js')}</script>`
}

test('manual preview checks', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview check tests')
  }
  t.after(() => browser.close())
  const html = await harness()

  async function setup(t) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 810 } })
    const errors = []
    const requests = []
    page.on('pageerror', (error) => errors.push(error.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.context().route('**/*', (route) => {
      const url = route.request().url()
      if (url === relay) return route.fulfill({ contentType: 'text/html', body: html })
      requests.push(url)
      if (url === start.split('#')[0]) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Order details</h1>' })
      }
      errors.push('Unexpected request ' + url)
      return route.abort()
    })
    page.setDefaultTimeout(5000)
    await page.goto(relay)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const app = page.frameLocator('iframe').frameLocator('iframe').getByText('Order details')
    const retest = button('Retest ' + label)
    async function assertNoCheck() {
      await page.getByLabel('Dev server URL').waitFor()
      const checks = button('Checks')
      if ((await checks.isVisible()) && (await checks.isEnabled())) await checks.click()
      assert.equal(await retest.count(), 0)
      assert.equal(await page.getByText(label, { exact: true }).count(), 0)
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, 1)
    }
    async function saveCheck() {
      await page.getByLabel('Dev server URL').fill(start)
      await button('Load').click()
      await app.waitFor()
      await button('Mobile').click()
      await button('Annotate').click()
      await button('Enter coordinates').click()
      await page.getByLabel('Label', { exact: true }).fill(label)
      await page.getByLabel('Reproduction notes').fill(note)
      await button('Save note').click()
      await page.getByLabel('Assign to').selectOption('b')
      await button('Save check for ' + label).click()
      const reproduction = page.getByLabel('Steps to reproduce')
      assert.equal(await reproduction.inputValue(), note)
      await reproduction.fill(steps)
      await page.getByLabel('Expected result').fill(expected)
      await page.getByLabel('Actual result').fill(actual)
      await button('Save check').click()
      await retest.waitFor()
      assert.equal(requests.length, 1)
    }
    return { page, button, app, requests, retest, saveCheck, assertNoCheck }
  }

  await t.test('isolates checks, requires consent for each retest and drafts unsent feedback', async (t) => {
    const { page, button, app, requests, retest, saveCheck, assertNoCheck } = await setup(t)
    await saveCheck()
    await page.evaluate(() => window.render('Orchard'))
    await page.getByText('Orchard', { exact: true }).waitFor()
    await assertNoCheck()

    async function reopen(count) {
      await page.reload()
      await button('Checks').click()
      await retest.waitFor()
      assert.equal(await page.getByLabel('Dev server URL').inputValue(), '')
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, count)
    }
    async function record(result, notes, count) {
      await retest.click()
      await button('Open preview').waitFor()
      await page.getByText(start).first().waitFor()
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, count)
      await button('Open preview').click()
      await app.waitFor()
      assert.equal(requests.length, count + 1)
      assert.deepEqual(await app.evaluate(() => [window.innerWidth, window.innerHeight]), [390, 844])
      await page.getByLabel('Retest notes').fill(notes)
      await button(result).click()
      const status = page.getByText(result === 'Fail' ? 'Failed' : 'Passed', { exact: true }).first()
      await status.waitFor()
      await reopen(count + 1)
      await status.waitFor()
    }
    await reopen(1)
    const failed = 'Still stale after refreshing.'
    await record('Fail', failed, 1)
    assert.equal(await page.evaluate(() => window.opened), undefined)
    await button('Draft feedback for ' + label).click()
    const panel = await page.evaluate(() => window.opened)
    assert.equal(panel.kind, 'task')
    assert.equal(panel.worker, 'b')
    for (const item of [
      label,
      start,
      '390 × 844',
      'x=0, y=0, width=120, height=60',
      note,
      steps,
      expected,
      actual,
      'FAIL',
      failed,
    ]) {
      assert.ok(panel.contextDraft.includes(item), 'Missing draft context: ' + item)
    }
    await record('Pass', 'Updated address survives reload.', 2)
  })

  await t.test('keeps an archived annotation owner unassigned until a replacement is chosen', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    await button('Annotate (1)').click()
    const owner = page.getByLabel('Assign to')
    assert.equal(await owner.inputValue(), 'b')
    await page.evaluate(() => window.render('Garden', true))
    await page.getByRole('option', { name: 'Choose an active agent' }).waitFor({ state: 'attached' })
    assert.equal(await owner.inputValue(), '')
    assert.equal(await button('Draft task (1)').isDisabled(), true)
    await button('Save check for ' + label).click()
    await page.getByLabel('Steps to reproduce').waitFor()
    assert.equal(await owner.inputValue(), '')
    await button('Cancel').click()
    await owner.selectOption('a')
    await button('Draft task (1)').click()
    assert.equal(await page.evaluate(() => window.opened.worker), 'a')
  })

  await t.test('lets the reviewer remove the original observation before drafting', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    await button('Edit check ' + label).click()
    await page.getByLabel('Include original note in feedback').uncheck()
    await button('Save check').click()
    await page.reload()
    await button('Checks').click()
    await button('Draft feedback for ' + label).click()
    const context = await page.evaluate(() => window.opened.contextDraft)
    assert.ok(context.includes(steps))
    assert.ok(!context.includes(note))
  })

  await t.test('requires explicit reassignment after the saved owner is archived', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    const draft = button('Draft feedback for ' + label)
    assert.equal(await draft.isEnabled(), true)
    await page.evaluate(() => window.render('Garden', true))
    await page.getByText(/choose an active agent/).waitFor()
    assert.equal(await draft.isDisabled(), true)
    await button('Edit check ' + label).click()
    await page.getByLabel('Assign to').selectOption('a')
    await button('Save check').click()
    await draft.click()
    const panel = await page.evaluate(() => window.opened)
    assert.equal(panel.kind, 'task')
    assert.equal(panel.worker, 'a')
    assert.ok(panel.contextDraft.includes(steps))
  })

  await t.test('keeps results per item and clears a verdict when the steps change', async (t) => {
    const { page, button, app, requests, retest, saveCheck } = await setup(t)
    await saveCheck()
    await button('Annotate (1)').click()
    await button('Enter coordinates').click()
    const second = '<b>Billing</b>'
    await page.getByLabel('Label', { exact: true }).fill(second)
    await page.getByLabel('Reproduction notes').fill('Open billing')
    await button('Save note').click()
    await button('Save check for ' + second).click()
    await page.getByLabel('Expected result').fill('Show address')
    await page.getByLabel('Actual result').fill('No address')
    await button('Save check').click()
    await page.reload()
    await button('Checks').click()
    await page.getByText(second, { exact: true }).waitFor()
    await retest.click()
    await button('Cancel').click()
    assert.equal(await page.locator('iframe').count(), 0)
    assert.equal(requests.length, 1)
    await retest.click()
    await button('Open preview').click()
    await app.waitFor()
    await button('Pass').click()
    const untouched = page.getByText('Not retested', { exact: true })
    assert.equal(await untouched.count(), 1)
    await button('Draft feedback for ' + second).click()
    assert.doesNotMatch(await page.evaluate(() => window.opened.contextDraft), /PASS|Save button/)
    await button('Edit check ' + label).click()
    await page.getByLabel('Steps to reproduce').fill('Edit the name instead.')
    await button('Save check').click()
    assert.equal(await untouched.count(), 2)
    await button('Delete check ' + second).click()
    await button('Delete').click()
    await page.reload()
    await button('Checks').click()
    await retest.waitFor()
    assert.equal(await button('Retest ' + second).count(), 0)
    assert.equal(requests.length, 2)
  })

  await t.test('shows a visible warning when a saved check is only in memory', async (t) => {
    const { page, saveCheck, assertNoCheck } = await setup(t)
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
    })
    await saveCheck()
    await page.getByText(/Checks are in memory/).waitFor()
    await page.reload()
    await assertNoCheck()
  })
})
