import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('inspect dedicated peer runs, reporting coverage and the exact source offline', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Usage checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 720 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/usage/usage.css'
        import ModelUsage from './src/usage/ModelUsage'
        const root = createRoot(document.querySelector('.usage-monitor'))
        window.events = []
        window.show = p => root.render(<ModelUsage p={p} open={panel=>window.events.push(panel)} />)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent('<div class="app"><div class="usage"><div class="usage-monitor"></div></div></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const run = (id, meter) => ({ id, worker: 'B', status: 'completed', turn: id, startedAt: 1, meter })
  const breakdown = { inputTokens: 80, cachedInputTokens: 50, outputTokens: 20, reasoningTokens: 5 }
  const message = { from: 'A', to: 'B', text: 'Inspect release' }
  const p = {
    workers: [
      { id: 'A', name: 'Writer' },
      { id: 'B', name: 'Reviewer' },
    ],
    tasks: [],
    messages: [
      { ...message, id: 'peer', attempts: [run('first', { tokens: 100, breakdown }), run('retry')] },
      { ...message, id: 'chosen', separateDeliveryAt: 1, attempts: [run('separate', { tokens: 0 })] },
    ],
  }
  const show = () => page.evaluate((p) => window.show(p), p)
  await show()
  await page.getByText('Usage by model').press('Enter')
  const shortcut = page.getByRole('button', { name: 'Inspect 2 peer message runs' })
  await shortcut.press('Enter')
  const list = page.getByRole('region', { name: 'Confirmed runs' })
  const source = list.getByRole('combobox', { name: 'Run source' })
  assert.equal(await source.inputValue(), 'peer')
  assert.match(await list.innerText(), /Writer → Reviewer/)
  assert.match(await list.innerText(), /100 reported tokens \(partial\)/)
  assert.match(await list.innerText(), /Token reports from 1 of 2 matching runs/)
  const mix = list.getByRole('region', { name: 'Matching run token breakdown' })
  assert.match(await mix.innerText(), /Input\s+80\s+incl. 50 cached/)
  assert.match(await mix.innerText(), /Output\s+20\s+incl. 5 reasoning/)
  await list.getByRole('button', { name: 'Open message · Inspect release · Run 2' }).press('Enter')
  p.messages[0].attempts[1].meter = { tokens: 9 }
  await show()
  await list.getByText('109 reported tokens', { exact: true }).waitFor()
  assert.match(await mix.innerText(), /100 of 109 reported tokens/)
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await source.selectOption({ label: 'Requested separate update' })
  assert.match(await list.innerText(), /0 reported tokens/)
  assert.equal(await list.getByRole('listitem').count(), 1)
  await list.getByRole('button', { name: 'Model summary' }).press('Enter')
  assert.ok(await shortcut.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'message', id: 'peer' }])
  assert.deepEqual(errors, [])
})
