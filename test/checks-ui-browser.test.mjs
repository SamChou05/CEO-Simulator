import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const at = Date.now() - 60_000
const workers = ['Nova', 'Pip'].map((name, skin) => ({
  id: name,
  name,
  skin,
  role: 'Engineer',
  chat: [],
  cwd: '/fixtures/' + name,
  branch: 'topic/' + name,
}))
const project = {
  id: 'repo',
  name: 'Garden',
  cwd: '/fixtures/repo',
  branch: 'main',
  workers,
  issues: [],
  events: [],
  messages: [],
  notes: [],
}
const waiting = {
  id: 'test',
  worker: 'Nova',
  title: 'Check redirects',
  at,
  status: 'waiting',
  requireCheck: true,
  deps: [],
  checkReason: 'Run the required check.',
}
const check = {
  source: 'package.json',
  name: 'verify',
  fingerprint: 'f'.repeat(64),
  launch: 'npm run verify',
  steps: [
    { name: 'preverify', command: 'printf "<start>"\nnode prepare.mjs' },
    { name: 'verify', command: 'node verify.mjs --label "A & B"' },
    { name: 'postverify', command: 'node cleanup.mjs\nprintf "finished"' },
  ],
}
const alternate = {
  name: 'lint',
  source: 'relay.json',
  launch: 'node lint.mjs',
  fingerprint: 'b'.repeat(64),
  steps: [{ name: 'lint', command: 'node lint.mjs' }],
}
const checkout = ({ id: worker, cwd, branch }) => ({ worker, cwd, branch, revision: 'a'.repeat(40) })
function preview(owner, review) {
  return { review, ...checkout(owner), actions: [alternate, check], warnings: [] }
}

// All requests terminate here. Resolve each action separately to exercise snapshot races.
async function harness() {
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/details.css'
        import {TaskChecks} from './src/checks/TaskChecks'
        const root = createRoot(document.querySelector('.rd-body'))
        window.calls = []
        const pending = []
        const act = (type, payload) => new Promise((resolve, reject) => {
          window.calls.push([type,payload])
          pending.push({resolve,reject})
        })
        window.reply = async ({value,error}) => {
          const {resolve,reject} = pending.shift()
          if (error) reject(new Error(error))
          else resolve(value)
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
        }
        window.render = p => flushSync(() => root.render(<TaskChecks p={p} task={p.tasks[0]} act={act} focusRun={p.focusRun}/>))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style><body style="margin:0">
    <div class="shade panel-task"><div class="modal"><div class="rd"><div class="rd-body"></div></div></div></div>
    <script>${output('.js')}</script>`
}

test('task check review, ownership races and run history', { timeout: 20_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for task check UI tests')
  }
  t.after(() => browser.close())
  const html = await harness()
  const origin = 'http://127.0.0.1:49197/'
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

  const render = (patch = {}, scope = {}) =>
    page.evaluate((p) => window.render(p), { ...project, ...scope, tasks: [{ ...waiting, ...patch }] })
  const reply = (value, error) => page.evaluate((data) => window.reply(data), { value, error })
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const review = button('Review checks')
  const run = button('Run check')
  const stop = button('Stop check')
  const selector = page.getByRole('combobox', { name: 'Check to run' })
  async function request() {
    await review.dblclick()
    assert.deepEqual(await calls(), [['checkPreview', { task: waiting.id }]])
  }
  async function select(token) {
    await reply(preview(workers[0], token))
    assert.equal(await selector.inputValue(), '')
    assert.equal(await page.getByRole('button', { name: 'Run check', disabled: false }).count(), 0)
    await selector.selectOption(check.fingerprint)
    assert.ok(await run.isEnabled())
    assert.deepEqual(await calls(), [])
  }
  async function start(token) {
    await request()
    await select(token)
    await run.dblclick()
    assert.deepEqual(await calls(), [
      ['runCheck', { task: waiting.id, review: token, fingerprint: check.fingerprint }],
    ])
  }

  const latest = {
    id: 'current',
    ...checkout(workers[0]),
    name: check.name,
    source: check.source,
    status: 'running',
    startedAt: at + 10,
  }
  const earlier = {
    ...latest,
    id: 'older',
    status: 'failed',
    name: 'lint',
    startedAt: at,
    endedAt: at + 5,
    code: 1,
  }
  const passed = { ...latest, status: 'passed', code: 0, endedAt: at + 20 }

  const scenario = (title, exercise) =>
    t.test(title, async () => {
      await page.goto(origin)
      await render()
      assert.deepEqual(await calls(), [])
      await exercise()
      assert.deepEqual(await calls(), [])
      assert.deepEqual(errors, [])
    })

  await scenario(
    'only explicit reviews read commands and ambiguous or stale previews cannot run',
    async () => {
      await render({ requireCheck: false })
      assert.equal(await review.count(), 0)
      await render()
      await review.waitFor()
      assert.deepEqual(await calls(), [])

      await request()
      const warning = 'Could not read relay.json.'
      await reply({ ...preview(workers[0], 'empty'), actions: [], warnings: [warning] })
      await page.getByText(warning).waitFor()
      await page.getByText(/No checks found/).waitFor()
      assert.equal(await run.count(), 0)
      await button('Close review').click()

      // Commands with an ambiguous fingerprint cannot be reviewed safely.
      await request()
      await reply({
        ...preview(workers[0], 'duplicate'),
        actions: [check, { ...alternate, fingerprint: check.fingerprint }],
      })
      await page
        .getByRole('alert')
        .filter({ hasText: /ambiguous/ })
        .waitFor()
      assert.equal(await selector.count(), 0)

      // A stale preview must be rejected even when the checkout path is shared.
      await request()
      await reply({ ...preview(workers[0], 'stale'), worker: workers[1].id })
      await page
        .getByRole('alert')
        .filter({ hasText: /assigned checkout changed/ })
        .waitFor()
      assert.equal(await selector.count(), 0)
    },
  )

  await scenario('waiting for delegated work retires an open check preview and keeps history', async () => {
    const lead = { checkAfterDelegation: true, checkRuns: [earlier] }
    await render(lead)
    await request()
    await select('before-another-delegate')
    await render({ ...lead, checkWaitingForReports: true })
    await page.getByText(/Waiting for delegated work to finish/).waitFor()
    assert.equal(await run.count(), 0)
    assert.equal(await review.count(), 0)
    assert.match(await page.locator('.rd-body').innerText(), /lint/)
    await render(lead)
    await review.waitFor()
    assert.equal(await run.count(), 0)
  })

  await scenario('exact command review expires on assignment, project or generation changes', async () => {
    await request()
    await select('old-review')
    const visible = await page.locator('.rd-body').innerText()
    assert.match(visible, /runs on your host and may change files or other data/i)
    assert.match(visible, /Dependencies and ignored files are unverified/)
    assert.match(visible, /A pass can start work/)
    for (const field of Object.values(checkout(workers[0]))) assert.ok(visible.includes(field))
    assert.deepEqual(await page.locator('.tc-commands code').allInnerTexts(), [
      check.launch,
      ...check.steps.map((step) => step.command),
    ])

    // An edit can invalidate a review even with the same agent and path.
    await render({ checkGeneration: 'edited' })
    assert.equal(await run.count(), 0)
    await request()
    await select('second-review')

    // Reassign both with an open review and while the next preview is pending.
    await render({ worker: 'Pip' })
    assert.equal(await run.count(), 0)
    assert.equal(await selector.count(), 0)
    await request()
    await render()
    await reply(preview(workers[1], 'wrong-owner'))
    assert.equal(await selector.count(), 0)
    assert.deepEqual(await calls(), [])

    await request()
    await select('same-task-id')
    await render({}, { id: 'other-project' })
    assert.equal(await run.count(), 0)
  })

  await scenario('a single action still needs selection and its full launch fits on a phone', async () => {
    await page.setViewportSize({ width: 375, height: 760 })
    const launch = 'node ' + 'test/'.repeat(35) + 'smoke.mjs'
    const name = 'lint'.repeat(20)
    const only = { ...alternate, name, launch, steps: [{ name, command: launch }] }
    await request()
    await reply({ ...preview(workers[0], 'direct'), actions: [only] })
    assert.equal(await selector.inputValue(), '')
    assert.equal(await run.count(), 0)
    await selector.selectOption({ label: name + ' · relay.json' })
    assert.ok((await page.locator('.tc-commands').innerText()).includes(name))
    assert.deepEqual(await page.locator('.tc-commands code').allTextContents(), [launch])
    assert.equal(await page.locator('.modal').evaluate((el) => el.scrollWidth > el.clientWidth + 1), false)
    await button('Close review').click()
    assert.equal(await run.count(), 0)
  })

  await scenario('failed starts require a fresh review and accepted starts await a snapshot', async () => {
    await start('rejected-review')
    const failure = 'The checkout changed since your review.'
    await reply(undefined, failure)
    await page.getByRole('alert').filter({ hasText: failure }).waitFor()
    assert.equal(await run.count(), 0)
    assert.equal(await selector.count(), 0)
    assert.deepEqual(await calls(), [])
    await start('fresh-review')

    await reply(latest.id)
    await page.getByText(/Check requested/).waitFor()
    assert.equal(await run.count(), 0)
    assert.equal(await review.count(), 0)
    assert.equal(await stop.count(), 0)
  })

  await scenario(
    'a snapshot can arrive before the run reply and only its latest run can be stopped',
    async () => {
      await start('ready')
      await render({ checkRuns: [earlier, latest] })
      await reply(latest.id)
      assert.equal(await stop.count(), 1)
      assert.equal(
        await page.getByRole('button', { name: /Review checks|Run check/, disabled: false }).count(),
        0,
      )
      await stop.dblclick()
      assert.deepEqual(await calls(), [['stopCheck', { task: waiting.id, run: latest.id }]])
      await reply(latest.id)
      await page.getByText(/Stop requested/).waitFor()
      assert.equal(await stop.count(), 0)
      await render({ checkRuns: [{ ...earlier, status: 'running' }, passed] })
      assert.equal(await stop.count(), 0)
    },
  )

  await scenario('an attempt link reveals and focuses exactly the referenced check once', async () => {
    await page.setViewportSize({ width: 375, height: 360 })
    const patch = {
      checkRuns: [earlier, ...Array.from({ length: 8 }, (_, i) => ({ ...passed, id: 'other-' + i })), passed],
    }
    const scope = { focusRun: earlier.id }
    await render(patch, scope)
    const history = page.getByRole('region', { name: 'Check run history' })
    const summary = history.locator('summary:focus')
    assert.match(await summary.innerText(), /lint/)
    await history.getByText(earlier.id, { exact: true }).waitFor()
    assert.equal(await history.locator('.tc-run[open]').count(), 1)
    assert.ok(
      await summary.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= innerHeight
      }),
    )
    await summary.click()
    await review.focus()
    await render(patch, scope)
    assert.equal(await history.locator('.tc-run[open]').count(), 0)
    assert.ok(await review.evaluate((el) => el === document.activeElement))
    await render(patch, { focusRun: passed.id })
    await history.getByText(passed.id, { exact: true }).waitFor()
    assert.match(await summary.innerText(), /verify/)
    await render(patch, { focusRun: 'missing' })
    assert.equal(await history.locator('details[open]').count(), 0)
  })

  await scenario('history remains inspectable on demo, ended and reassigned tasks', async () => {
    const history = page.getByRole('region', { name: 'Check run history' })
    for (const [status, demo] of [
      ['waiting', true],
      ['working', false],
      ['queued', false],
      ['blocked', false],
      ['completed', false],
      ['cancelled', false],
    ]) {
      await render({ status, checkRuns: [earlier, passed] }, { demo })
      await history.getByText('Passed', { exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: /Review checks|Run check|Stop check/ }).count(), 0)
    }
    await history.getByText('Earlier runs (1)').click()
    await history.getByText('Failed', { exact: true }).waitFor()

    // Same-clock runs must follow append order and retain their original checkout.
    await page.setViewportSize({ width: 340, height: 700 })
    const digest = '32'.repeat(32)
    const recorded = { ...passed, id: 'last', stdout: { bytes: 0, digest } }
    await render({
      worker: 'Pip',
      requireCheck: false,
      checkRuns: [{ ...earlier, startedAt: passed.startedAt }, recorded],
    })
    const last = history.locator('.tc-run').first()
    await last.getByText('Passed', { exact: true }).click()
    const evidence = await last.locator('dl').innerText()
    for (const text of [recorded.cwd, recorded.revision, 'Nova', '0 bytes', digest])
      assert.ok(evidence.includes(text))
    assert.equal(await last.locator('dt', { hasText: 'Exit code' }).locator('+ dd').textContent(), '0')
    assert.equal(await page.locator('.modal').evaluate((el) => el.scrollWidth > el.clientWidth + 1), false)
  })
})
