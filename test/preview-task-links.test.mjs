import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const home = 'http://127.0.0.1:49302/'
const key = 'relay:preview:checks:cart'
const check = {
  id: 'mobile',
  worker: 'one',
  taskId: 'fix',
  actual: 'Clipped',
  expected: 'Visible',
  annotation: {
    id: 1,
    label: 'Save',
    note: 'Open the cart',
    url: 'http://127.0.0.1:49303/cart?token=private',
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 40, y: 60, width: 90, height: 40 },
  },
}

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { LinkedChecks } from './src/preview/LinkedChecks'
        import { captureTaskReceipt } from './src/preview/taskReceipt'
        import './src/style.css'
        import './src/details.css'
        import './src/themes.css'

        const root = createRoot(document.querySelector('main'))
        const attempt = { id: 'run', worker: 'two', status: 'completed', turn: 'turn' }
        const task = {
          id: 'fix', status: 'completed', assignmentVersion: 'v1', worker: 'two', attempts: [attempt]
        }
        const project = { id: 'cart', workers: [{ id: 'one' }, { id: 'two' }], tasks: [task] }
        window.opened = []
        window.receipt = check => captureTaskReceipt(project, check)
        window.paint = (change={}, duplicates=false) => {
          const current = { ...task, ...change }
          const p = { ...project, tasks: duplicates ? [current, task] : [current] }
          flushSync(() => root.render(
            <LinkedChecks p={p} task={current} open={panel => window.opened.push(panel)} />
          ))
        }
      `,
    },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style>
    <div class="rd rd-modal"><main class="rd-body"></main></div><script>${output('.js')}</script>`
}

test('Preview task links require an exact local check and report only manual results', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview task link tests')
  }
  t.after(() => browser.close())
  const html = await harness()
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === home) return route.fulfill({ contentType: 'text/html', body: html })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(home)
  const save = (rows) =>
    page.evaluate(
      ([key, rows]) => {
        localStorage.setItem(key, JSON.stringify(rows))
        window.paint()
      },
      [key, rows],
    )
  const links = page.getByRole('region', { name: 'Preview checks' })
  const buttons = page.getByRole('button', { name: 'Retest fix', exact: true })
  const opened = () => page.evaluate(() => window.opened)
  const unrelated = { ...check, taskId: 'other' }
  await page.evaluate((check) => {
    localStorage.setItem('relay:preview:checks:other', JSON.stringify([check]))
  }, check)
  await save([unrelated, { ...check, id: 'unlinked', taskId: undefined }])
  assert.equal(await links.count(), 0)
  await save([check, unrelated])
  assert.equal(await links.count(), 0, 'conflicting local check identity')
  await save([check, check])
  assert.equal(await buttons.count(), 1)
  await page.evaluate(() => window.paint({}, true))
  assert.equal(await links.count(), 0, 'ambiguous task identity')

  const receipt = await page.evaluate((item) => window.receipt(item), check)
  assert.ok(receipt)
  const current = { ...check, result: { status: 'pass', at: 1000, actual: 'Visible', receipt } }
  const prior = {
    ...check,
    id: 'old',
    annotation: { ...check.annotation, label: 'W'.repeat(80) },
    result: { status: 'fail', at: 1000, actual: 'Unchanged' },
  }
  const reissued = { ...unrelated, id: 'reissued', earlierTaskIds: ['fix'] }
  await save([current, prior, { ...check, id: 'new' }, reissued])
  assert.equal(await buttons.count(), 3)
  const text = await links.innerText()
  assert.match(text, /Manual pass · Latest run/)
  assert.match(text, /Prior manual fail/)
  assert.match(text, /Manual retest due/)
  assert.match(text, /Attempt 1 · Manual retests · 2 due · 1 passed/)
  assert.match(text, /Earlier feedback task/)
  assert.doesNotMatch(text, /token=|private/)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(await opened(), [])
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  assert.ok(await buttons.nth(1).evaluate((button) => button.matches(':focus-visible')))
  await page.keyboard.press('Enter')
  assert.deepEqual(await opened(), [
    {
      kind: 'preview',
      task: 'fix',
      target: 'old',
      reviewedEdit: 0,
      reviewTarget: await page.evaluate((item) => window.receipt(item), prior),
    },
  ])

  await page.evaluate(() => window.paint({ attempts: [] }))
  assert.match(await links.innerText(), /Manual fail · No verified current run/)
  assert.doesNotMatch(await links.innerText(), /[Rr]etest due|Latest run|Manual retests/)

  await page.evaluate(() =>
    window.paint({
      attempts: [
        { id: 'run', worker: 'two', status: 'completed', turn: 'turn' },
        { id: 'retry', worker: 'two', status: 'completed', turn: 'next' },
      ],
    }),
  )
  assert.match(await links.innerText(), /Attempt 2 · Manual retests · 3 due/)
  assert.match(await links.innerText(), /Retest due · Prior manual pass \(attempt 1\)/)

  await page.evaluate(() => window.paint({ assignmentVersion: 'v2' }))
  assert.match(await links.innerText(), /Prior manual pass/)
  assert.doesNotMatch(await links.innerText(), /Latest run/)
  // Simulate a relink before the storage event reaches this tab.
  await page.evaluate(
    ([key, newer]) => {
      localStorage.setItem(key, JSON.stringify([newer]))
      document.querySelector('button').click()
    },
    [key, unrelated],
  )
  assert.equal((await opened()).length, 1)
  assert.deepEqual(errors, [])
})
