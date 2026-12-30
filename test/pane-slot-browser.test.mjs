import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { useReducer, useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/design/design.css'
        import './src/desks/desks.css'
        import './src/routines/relay-chat.css'
        import WorkspaceSlot from './src/panes/WorkspaceSlot'
        import PaneFrame from './src/panes/PaneFrame'
        import { applyCommand, freshLayout } from './src/panes/layout'
        window.widths = []
        function App() {
          const [layout, dispatch] = useReducer(applyCommand, 'today', freshLayout)
          const [enabled, enable] = useState(false)
          const [coding, setCoding] = useState(false)
          Object.assign(window, { enable, dispatch, tree: layout.projects[0].root, setCoding })
          return <>
            {enabled && <PaneFrame layout={layout} dispatch={dispatch} exit={() => enable(false)}
              render={tab => tab.kind === 'workspace' ? <div data-workspace-slot="" /> : <input />}/>}
            <WorkspaceSlot enabled={enabled} onWidth={n => widths.push(n)}>
              {coding && <>
                <div className="design-review banner">Review</div>
                <div className="app">
                  <div className="nav-shade" />
                  <aside className="sidebar">Projects</aside>
                  <main>Code</main>
                </div>
              </>}
              <div className="desk-home" hidden={coding}>
                <aside className="desk-side"><nav className="space-links"><button>Today</button></nav></aside>
                <div className="desk-stage">
                  <div className="relay-mobile-history">History</div>
                  <textarea />
                  <iframe title="Preview" srcDoc="<p>Preview</p>" />
                </div>
              </div>
            </WorkspaceSlot>
          </>
        }
        createRoot(document.getElementById('root')).render(<App />)
      `,
    },
  })
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div>',
    }),
  )
  await page.goto('http://127.0.0.1:23378/')
  await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
}

async function aligned(page) {
  await page.waitForFunction(() => {
    const slot = document.querySelector('[data-workspace-slot]')?.getBoundingClientRect()
    const desk = document.querySelector('.desk-home').getBoundingClientRect()
    return (
      slot?.width &&
      ['x', 'y', 'width', 'height'].every((key) => slot[key] === desk[key]) &&
      widths.at(-1) === Math.floor(slot.width)
    )
  })
}

test('workspace survives pane moves, hidden tabs and full-window transitions in offline Chromium', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const host = page.locator('[data-workspace-host]')
  const input = page.locator('textarea')
  await page.frameLocator('iframe').getByText('Preview').waitFor()
  await input.fill('Unfinished report')
  await input.evaluate((node) => {
    window.original = node
    window.preview = document.querySelector('iframe').contentDocument
    node.setSelectionRange(2, 9)
    window.enable(true)
  })
  await aligned(page)
  assert.equal(await page.evaluate(() => widths[0]), 1320)
  await page.evaluate(() => dispatch({ type: 'split', pane: tree.id, axis: 'row', kind: 'chat' }))
  await page.getByRole('separator').waitFor()
  await aligned(page)
  assert.equal(await page.locator('.relay-mobile-history').isVisible(), true)
  // Change geometry via a stylesheet outside the observed layout tree.
  const shrink = await page.addStyleTag({ content: '[data-workspace-slot] { width: 87.5% }' })
  await aligned(page)
  await shrink.evaluate((node) => node.remove())
  await aligned(page)
  await page.evaluate(() => dispatch({ type: 'resize', split: tree.id, ratio: 0.7 }))
  await page.locator('[role="separator"][aria-valuenow="70"]').waitFor()
  await aligned(page)
  assert.equal(await input.evaluate((node) => node === document.activeElement), true)

  await page.evaluate(() => dispatch({ type: 'maximize', pane: tree.second.id }))
  await host.waitFor({ state: 'hidden' })
  assert.equal(await host.evaluate((node) => node.hidden && node.inert), true)
  await page.evaluate(() => dispatch({ type: 'maximize', pane: tree.second.id }))
  await aligned(page)
  assert.equal(await input.evaluate((node) => node === document.activeElement), true)

  await page.evaluate(() => dispatch({ type: 'move', pane: tree.second.id, tab: tree.first.active }))
  await page.getByRole('separator').waitFor({ state: 'detached' })
  await aligned(page)
  await page.evaluate(() => dispatch({ type: 'activate', tab: tree.tabs.find((t) => t.kind === 'chat').id }))
  await host.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Collapse sidebar' }).focus()
  await page.evaluate(() =>
    dispatch({ type: 'activate', tab: tree.tabs.find((t) => t.kind === 'workspace').id }),
  )
  await aligned(page)
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    'Collapse sidebar',
  )

  await page.evaluate(() => {
    document.getElementById('root').style.marginTop = '80px'
  })
  await aligned(page)
  await page.evaluate(() => window.scrollTo(0, 40))
  await page.waitForFunction(() => scrollY === 40)
  await aligned(page)
  await page.evaluate(() => {
    document.getElementById('root').style.marginTop = ''
    window.enable(false)
  })
  await page.locator('.pane-frame').waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1200, height: 760 })
  await page.waitForFunction(() => widths.at(-1) === 1200)
  assert.deepEqual(await page.locator('.desk-home').boundingBox(), { x: 0, y: 0, width: 1200, height: 760 })
  assert.equal(await input.inputValue(), 'Unfinished report')
  assert.deepEqual(
    await input.evaluate((node) => [
      node === original,
      node.selectionStart,
      node.selectionEnd,
      document.querySelector('iframe').contentDocument === preview,
      widths.includes(0),
    ]),
    [true, 2, 9, true, false],
  )

  // A wide desktop with a narrow coding pane still needs its navigation local to that pane.
  await page.evaluate(() => {
    setCoding(true)
    enable(true)
  })
  await page.locator('.pane-frame').waitFor()
  await page.evaluate(() => dispatch({ type: 'split', pane: tree.id, axis: 'row', kind: 'chat' }))
  await page.locator('.nav-shade').waitFor()
  const app = await page.locator('.app').boundingBox()
  assert.deepEqual(await page.locator('.nav-shade').boundingBox(), app)
  assert.deepEqual(await page.locator('.sidebar').boundingBox(), { ...app, width: 240 })
  await page.getByRole('button', { name: 'Return to workspace' }).click()
  await page.locator('.pane-frame').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.nav-shade').isVisible(), false)
  const full = await page.locator('.app').boundingBox()
  assert.equal(full.y + full.height, 760)
  assert.equal(full.width, 1200)
  assert.deepEqual(errors, [])
})
