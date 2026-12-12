import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolveTurnPlan } from '../server/turn-settings.mjs'

test('launch preview separates effort holds from account status and clears them on refresh', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission preview checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(3000)
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import Preview from './src/missions/LaunchPreview'
      const root=createRoot(document.body.appendChild(document.createElement('div')))
      const steps=['owner','lead'].map(worker=>({id:worker,worker,title:worker,files:worker,deps:[],codeDeps:[]}))
      window.preview=({p,snapshot})=>flushSync(()=>root.render(<Preview p={p} snapshot={snapshot} steps={steps} ready />))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const primary = { id: 'default', name: 'Default', online: true, signedIn: true }
  async function show(multiple, levels, stale = false) {
    const models = [{ id: 'A', efforts: levels }]
    const snapshot = { ...primary, models }
    if (multiple)
      snapshot.accounts = [
        { ...primary, models: [{ id: 'A', efforts: ['high'] }] },
        { ...primary, id: 'work', name: 'Studio', models },
      ]
    const p = {
      effortPolicy: 'medium',
      activityStale: stale,
      cwd: '/fixture',
      tasks: [],
      issues: [],
      messages: [],
    }
    const workers = ['owner', 'lead'].map((id) => {
      const w = { id, name: id, model: 'A', lead: id === 'lead', accountId: multiple ? 'work' : undefined }
      const { settings, hold } = resolveTurnPlan(p, w, snapshot)
      return { ...w, nextSettings: settings, effortHold: hold }
    })
    const usage = {
      limits: { concurrent: 2 },
      workers: workers.map(({ id }) => ({ worker: id, active: false })),
    }
    await page.evaluate((data) => window.preview(data), { p: { ...p, workers, usage }, snapshot })
    return workers[0].effortHold
  }
  const blocked = ['low', 'xhigh']
  await show(false, blocked)
  await page.getByRole('button', { name: 'Launch preview' }).press('Enter')
  const summary = page.locator('.ms-accounts summary')
  await summary.press('Space')
  const rows = page.getByRole('list', { name: 'Selected owners and accounts' }).getByRole('listitem')
  const forecast = page.getByRole('list', { name: 'Stage estimates' }).getByRole('listitem')
  for (const multiple of [false, true]) {
    const reason = await show(multiple, blocked)
    const text = await rows.first().innerText()
    assert.ok(text.includes((multiple ? 'Studio' : 'Default') + ' · Signed in'))
    assert.match(text, /Reasoning unknown/)
    assert.ok(reason && text.includes(reason))
    assert.match(await summary.innerText(), /1 held by effort policy/)
    assert.ok((await forecast.first().innerText()).includes(reason))
    assert.match(await rows.last().innerText(), /xhigh reasoning · Listed/)
    assert.match(await forecast.last().innerText(), /Could start/)
  }
  await show(true, blocked, true)
  assert.match(await rows.first().innerText(), /Stale snapshot/)
  assert.doesNotMatch(await summary.innerText(), /held by effort policy/)
  await show(true, [...blocked, 'high'])
  assert.doesNotMatch(await summary.innerText(), /held by effort policy/)
  assert.match(await rows.first().innerText(), /high reasoning · Listed/)
  assert.match(await forecast.first().innerText(), /Could start/)
})
