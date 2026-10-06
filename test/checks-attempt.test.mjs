import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('attempt evidence follows its own recorded check through retries and reassignments', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the check evidence test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {AttemptHistory} from './src/TaskEvidence'
        const root = createRoot(document.querySelector('main'))
        window.opened=[]
        window.render=p=>root.render(<AttemptHistory p={p} attempts={p.tasks[0].attempts}
          open={panel=>window.opened.push(panel)} />)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  await page.setContent('<main></main>')
  const code = (extension) => outputFiles.find((file) => file.path.endsWith(extension)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })

  const scope = { worker: 'Nova', cwd: '/checkout/nova' }
  const run = {
    ...scope,
    id: 'before-reassignment',
    revision: 'a'.repeat(40),
    branch: 'main',
    name: 'verify-api',
    source: 'relay.json',
    status: 'passed',
    startedAt: 1000,
    endedAt: 2000,
    code: 0,
    stdout: { bytes: 50, digest: 'c'.repeat(64) },
    stderr: { bytes: 0, digest: 'd'.repeat(64) },
  }
  const before = { revision: run.revision, branch: run.branch, dirty: false }
  const attempts = [run.id, undefined, 'missing', 'failed', 'elsewhere', 'duplicate'].map(
    (checkRunId, i) => ({
      ...scope,
      checkRunId,
      id: 'attempt-' + i,
      turn: 'turn-' + i,
      startedAt: 3000 + i,
      status: 'completed',
      before,
    }),
  )
  const checkRuns = [
    run,
    { ...run, id: 'failed', status: 'failed', code: 1 },
    { ...run, id: 'elsewhere', cwd: '/different' },
    { ...run, id: 'duplicate' },
    { ...run, id: 'duplicate' },
    { ...run, id: 'latest', name: 'newer-check', worker: 'Pip', revision: 'b'.repeat(40), endedAt: 6000 },
  ]
  await page.evaluate(
    (tasks) => window.render({ tasks, workers: [], notes: [] }),
    [
      { id: 'original', worker: 'Pip', attempts, checkRuns },
      { id: 'other', checkRuns: [{ ...run, id: 'missing' }] },
    ],
  )
  await page.getByText('Run history (6)').click()
  const row = (i) => page.getByRole('article').filter({ hasText: 'Turn turn-' + i })
  const evidence = row(0).getByRole('button', { name: /Before work · Passed verify-api · aaaaaaaa/ })
  assert.equal(await evidence.locator('time').getAttribute('datetime'), new Date(run.endedAt).toISOString())
  assert.ok((await evidence.getAttribute('title')).includes(run.revision))
  assert.equal(
    await row(1)
      .getByText(/Passed|Check record/)
      .count(),
    0,
  )
  assert.equal(await page.getByText('Check record unavailable').count(), 4)
  assert.equal(await page.getByText(/newer-check/).count(), 0)
  await evidence.click()
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'task', id: 'original', tab: 'checks', source: run.id },
  ])

  const invalid = [
    { code: undefined },
    { signal: 'SIGINT' },
    { reason: 'stale' },
    { source: undefined },
    { worker: 'Pip' },
    { branch: 'other' },
    { revision: 'b'.repeat(40) },
    { startedAt: 0 },
    { startedAt: 2100 },
    { endedAt: 9000 },
    { stdout: undefined },
    { stdout: { bytes: -1, digest: 'a'.repeat(64) } },
    { stderr: { bytes: 1, digest: 'bad' } },
  ]
  const unavailable = invalid.map((patch, i) => ({ ...run, ...patch, id: 'check-' + i }))
  const history = [
    ...unavailable.map((record) => ({ checkRunId: record.id })),
    { before: undefined },
    { before: { ...before, dirty: true } },
    { before: { ...before, error: 'Checkout unavailable' } },
    { before: { ...before, revision: undefined } },
  ].map((patch, i) => ({ ...attempts[0], ...patch, id: 'invalid-' + i }))
  await page.evaluate((task) => window.render({ tasks: [task], workers: [], notes: [] }), {
    id: 'original',
    attempts: history,
    checkRuns: [run, ...unavailable],
  })
  await page.getByText('Run history (' + history.length + ')').waitFor()
  assert.equal(await page.getByText('Check record unavailable').count(), history.length)
  assert.equal(await page.getByRole('button', { name: /Passed/ }).count(), 0)
})
