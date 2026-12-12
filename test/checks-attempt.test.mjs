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
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  await page.setContent('<main></main>')
  await page.addScriptTag({ content: outputFiles[0].text })

  const scope = { worker: 'Nova', cwd: '/checkout/nova' }
  const run = {
    ...scope,
    id: 'before-reassignment',
    revision: 'a'.repeat(40),
    name: 'verify-api',
    status: 'passed',
    startedAt: 1000,
    endedAt: 2000,
    code: 0,
  }
  const attempts = [run.id, undefined, 'missing', 'failed', 'elsewhere', 'duplicate'].map(
    (checkRunId, i) => ({
      ...scope,
      checkRunId,
      id: 'attempt-' + i,
      turn: 'turn-' + i,
      startedAt: 3000 + i,
      status: 'completed',
      before: { revision: run.revision },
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
  const evidence = row(0).getByRole('button', { name: /Passed verify-api · aaaaaaaa/ })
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
})
