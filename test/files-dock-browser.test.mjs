import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const placement = 'relay:files-dock:v1'
const layouts = 'relay:workspace-layouts:v1'

test('Files keeps a preferred size across temporary caps, side changes and named layouts', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {useState} from 'react'
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {defaults} from './src/preferences'
        import {WorkspaceLayouts} from './src/workspaceLayouts'
        import {applyLayout} from './src/workspaceLayoutsStore'
        import {FilesDivider, useFilesDock} from './src/FilesDock'
        const workspace = {page:'office', sidebar:true, focusMode:false, mapKey:'test',
          restore: (row) => !!applyLayout(row, 'test')}
        function Fixture() {
          const [open, toggle] = useState(true)
          const [max, limit] = useState(820)
          const dock = useFilesDock()
          return <div className="app">
            <aside className="sidebar">Sidebar</aside>
            <main>
              <header>
                <button onClick={()=>toggle(!open)}>Toggle files</button>
                <button onClick={()=>limit(max === 820 ? 385 : 820)}>Toggle cap</button>
              </header>
              <WorkspaceLayouts prefs={defaults} workspace={workspace} keepSettings />
            </main>
            {open && <div className="files-docked" data-side={dock.side}
              style={{display:'flex',width:Math.min(dock.width,max)}}>
              <div className="modal" role="region" aria-label="Files">
                <FilesDivider dock={dock} max={max}/>
                <input aria-label="Path" />
              </div>
            </div>}
            <div className="chat" style={{width:350}}>Chat</div>
          </div>
        }
        createRoot(document.getElementById('root')).render(<Fixture/>)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1980, height: 800 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="root">' }),
  )
  const mount = async () => {
    await page.goto('https://fixture.invalid/')
    const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('.files-docked').waitFor()
  }
  await mount()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const get = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  const divider = page.getByRole('separator', { name: 'Resize files' })
  const check = async (side, width) => {
    const box = await page.locator('.files-docked').boundingBox()
    const main = await page.locator('main').boundingBox()
    const sidebar = await page.locator('.sidebar').boundingBox()
    assert.equal(sidebar.x, 0)
    assert.equal(box.width, width)
    assert.equal(box.height, 800)
    assert.equal(box.x, side === 'left' ? sidebar.width : main.x + main.width)
    assert.equal(main.x, side === 'left' ? box.x + box.width : sidebar.width)
    assert.equal((await page.locator('.chat').boundingBox()).x, 1630)
    assert.equal(Number(await divider.getAttribute('aria-valuenow')), width)
  }
  const drag = async (dx) => {
    const { x, y, width, height } = await divider.boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + dx, y + height / 2, { steps: 5 })
  }
  await check('right', 410)
  await drag(-115)
  await check('right', 525)
  assert.equal(await get(placement), null)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await check('right', 410)
  await drag(-115)
  await page.mouse.up()
  await check('right', 525)
  await divider.press('Shift+ArrowRight')
  await check('right', 485)
  await divider.dblclick()
  await check('right', 410)
  await page.getByLabel('Path').fill('private-file')
  await button('Move files left').click()
  await divider.press('ArrowRight')
  await drag(110)
  await page.mouse.up()
  await check('left', 530)
  await button('Toggle cap').click()
  await check('left', 385)
  await divider.press('End')
  await page.getByLabel('Layout name').fill('Wide')
  await button('Save layout').click()
  const [saved] = await get(layouts)
  const prefs = { side: 'left', width: 530 }
  assert.deepEqual(saved.files, prefs)
  assert.ok(!JSON.stringify(saved).includes('private-file'))
  await button('Move files right').click()
  await button('Toggle cap').click()
  await check('right', 530)
  await divider.press('Home')
  await check('right', 310)
  await divider.press('End')
  await check('right', 820)
  await divider.press('Enter')
  await check('right', 410)
  await button('Restore layout Wide').click()
  await check('left', 530)
  assert.equal(await page.getByLabel('Path').inputValue(), 'private-file')
  await page.evaluate(
    ([key, row]) => {
      localStorage.setItem(
        key,
        JSON.stringify([
          row,
          { ...row, id: 'old', name: 'Old', files: undefined },
          { ...row, id: 'open', name: 'Bad', files: { ...row.files, open: true } },
          { ...row, id: 'width', name: 'Bad', files: { ...row.files, width: 900 } },
        ]),
      )
    },
    [layouts, saved],
  )
  await mount()
  await check('left', 530)
  await button('Move files right').click()
  assert.equal(await button('Restore layout Bad').count(), 0)
  await button('Restore layout Old').click()
  await check('right', 530)
  await button('Toggle files').click()
  await button('Restore layout Wide').click()
  assert.equal(await divider.count(), 0)
  assert.deepEqual(await get(placement), prefs)
  assert.deepEqual(errors, [])
})
