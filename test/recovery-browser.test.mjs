import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('turn recovery checks only on demand, renders inert evidence and drops stale results', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {StrictMode} from 'react'
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/details.css'
        import Recovery from './src/recovery/Recovery'
        const root=createRoot(document.querySelector('.rd-body'))
        window.show=(id,delivery=false,turn='turn-'+id)=>{
          const scope=delivery?{message:'delivery'}:{task:'assignment'}
          root.render(<StrictMode>
            <Recovery {...scope} onHold={held=>{window.held=held}} act={window.read} attempt={{id,turn,status:'interrupted'}} worker="agent"/>
          </StrictMode>)
        }
        window.show('first')
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 700 } })
  page.setDefaultTimeout(5000)
  const errors = [],
    calls = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => errors.push(request.url()))
  await page.route('**/*', (route) => route.abort())
  const pending = Promise.withResolvers()
  let response
  await page.exposeFunction('read', async (action, args) => {
    calls.push([action, args])
    if (response instanceof Error) throw response
    return response ?? pending.promise
  })
  await page.setContent('<form class="rd"><div class="rd-body"></div></form>')
  const text = (extension) => outputFiles.find((file) => file.path.endsWith(extension)).text
  await page.addStyleTag({ content: text('.css') })
  await page.addScriptTag({ content: text('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Check turn').waitFor()
  assert.equal(calls.length, 0)
  const held = () => page.evaluate(() => window.held)
  assert.equal(await held(), false)
  await button('Check turn').click()
  assert.ok(await button('Checking…').isDisabled())
  assert.equal(await held(), true)
  assert.deepEqual(calls, [['readRecovery', { worker: 'agent', attempt: 'first', task: 'assignment' }]])
  await page.evaluate(() => window.show('second', true))
  await button('Check turn').waitFor()
  const result = {
    state: 'completed',
    summary: 'Check the checkout before repeating work.',
    checkedAt: Date.now(),
    turn: 'turn-second',
    attempt: 'second',
    files: ['src/session.ts', 'app/' + 'x'.repeat(200)],
    reply: '<img src="https://example.invalid/test"> **literal text** ' + 'x'.repeat(240),
    truncated: true,
  }
  pending.resolve({ ...result, attempt: 'first', turn: 'turn-first', summary: 'Obsolete turn' })
  response = result
  await button('Check turn').click()
  await page.getByText('Turn completed', { exact: true }).waitFor()
  assert.equal(await held(), false)
  assert.deepEqual(calls[1], ['readRecovery', { worker: 'agent', attempt: 'second', message: 'delivery' }])
  assert.equal(await page.getByText('Obsolete turn').count(), 0)
  assert.equal(await page.locator('img, a').count(), 0)
  assert.equal(await page.getByRole('region', { name: 'Last Codex reply' }).textContent(), result.reply)
  await page.getByText('Files changed (2)').click()
  await page.getByText('src/session.ts').waitFor()
  assert.equal(await page.locator('.rd-recovery').evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  response = { ...result, state: 'active', summary: 'Wait for it to finish.', files: [], reply: undefined }
  await button('Check again').click()
  await page.getByText('Still running', { exact: true }).waitFor()
  assert.equal(await held(), true)
  assert.equal(await page.locator('.recovery-reply').count(), 0)
  response = new Error('Thread unavailable')
  await button('Check again').click()
  await page.getByRole('alert').waitFor()
  assert.match(await page.getByRole('alert').textContent(), /Thread unavailable/)
  await page.evaluate(() => window.show('lost', false, null))
  await page.getByText(/No turn ID/).waitFor()
  assert.equal(await page.getByRole('button').count(), 0)
  assert.equal(calls.length, 4)
  assert.deepEqual(errors, [])
})
