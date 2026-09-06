import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'

test('Files separates checkouts by location and includes sharing outside the mission', async (t) => {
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
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { MapFiles } from './src/office/MapFiles'
        const root = createRoot(document.querySelector('.team-map-board'))
        window.actions=[]
        window.show=([p, ids, selected]) => {
          const scope=ids && {participants:new Set(ids),tasks:new Set(),prerequisites:new Set()}
          const workers=p.workers.filter(w=> !w.archived && (!ids || ids.includes(w.id)))
          flushSync(()=> root.render(<MapFiles p={p} workers={workers} scope={scope} selected={selected}
            focus={id=>window.actions.push(id)} open={panel=>window.actions.push(panel)}/>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1150, height: 540 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<!doctype html><body style="margin:0"><div class="team-map-board" style="display:flex;flex-direction:column;height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (...args) => page.evaluate((args) => window.show(args), args)
  const region = page.getByRole('region', { name: 'Agents by checkout' })
  const groups = region.locator('section')
  const p = demo()
  await show(p)
  assert.equal(await groups.count(), 1)
  assert.equal(await groups.locator('code').count(), 0)
  assert.match(await region.innerText(), /Example checkout/)
  p.demo = false
  p.cwd = '/repo'
  const [, nova, bolt, fern, pip] = p.workers
  const path = '/trees/' + 'very-long-name-'.repeat(8)
  for (const w of [nova, bolt, fern]) Object.assign(w, { cwd: path, branch: 'shared' })
  Object.assign(pip, { cwd: path + '2', branch: 'shared' })
  fern.archived = true
  const ids = ['Atlas', 'Nova', 'Pip']
  await show(p, ids)
  assert.deepEqual(await groups.locator('code').allTextContents(), [p.cwd, path, path + '2'])
  assert.equal(await region.locator('.map-card').count(), ids.length)
  assert.match(await groups.nth(1).innerText(), /Shared by 2/)
  assert.match(await groups.nth(1).innerText(), /Outside this mission · Bolt/)
  assert.doesNotMatch(await region.innerText(), /Fern/)
  await region.getByRole('button', { name: 'Focus Nova', exact: true }).press('Enter')
  await region.getByRole('button', { name: 'Open Nova conversation' }).press('Space')
  assert.deepEqual(await page.evaluate(() => window.actions), ['Nova', { kind: 'thread', id: 'Nova' }])
  await page.setViewportSize({ width: 320, height: 420 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await show(p, ids, 'Pip')
  assert.ok(await region.evaluate((el) => el.scrollTop > 0 && el.scrollWidth === el.clientWidth))
  const card = region.locator('.map-card[data-selected=true]')
  const rect = await card.boundingBox()
  assert.ok(
    rect.width >= 192 &&
      rect.width <= 226 &&
      rect.height === 150 &&
      rect.y >= 0 &&
      rect.y + rect.height <= 420,
  )
  pip.cwd = path
  await show(p, ids, 'Pip')
  assert.equal(await groups.count(), 2)
  assert.match(await groups.nth(1).innerText(), /Shared by 3/)
  assert.deepEqual(errors, [])
})
