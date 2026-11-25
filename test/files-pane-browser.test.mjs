import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Keep one Files instance mounted at a desktop viewport. Only its container
// changes size, and an adjacent text field remains live while Files is docked.
test('Files keeps unsubmitted excerpts across placement changes and leaves adjacent keyboard input alone', async (t) => {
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
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Files from './src/files/Files'
        const project = {id:'app', name:'Garden', cwd:'/fixture', workers:[{ id:'qa', name:'Nova', cwd:'/worktree'}]}
        const checkoutId='a'.repeat(43)
        const paths=['garden.ts','handbook.md']
        window.reads=[]
        window.opened=[]
        async function act(type,data) {
          window.reads.push([type, data.worker, data.path])
          if(type==='listFiles') return {files:paths.map(path=>({path})),total:2,branch:'feature/plan',checkoutId}
          if(type!=='readFile'||data.checkoutId!==checkoutId) throw Error('Unexpected request')
          if(window.hold)await new Promise(resolve => window.resume=resolve)
          const text=Array.from({length:60},(_,i)=>'Sample '+(i+1)).join('\\n')
          return {text, size:text.length,path:data.path,truncated:false,binary:false}
        }
        function Viewer(){
          const [docked,setDocked]=useState(false)
          const [width,setWidth]=useState(310)
          const [p,setProject]=useState(project)
          window.resizePane=setWidth
          window.replaceCheckout=()=>setProject({...project, workers:[{...project.workers[0],cwd:'/replacement'}]})
          return <div style={{display:'flex',gap:20}}>
            <div className={docked?'files-docked':'host'} style={{display:'flex',width:docked?width:1000,height:560}}>
              <Files p={p} panel={{kind:'files',worker:'qa'}} act={act} foreground filesDocked={docked}
                open={panel=>window.opened.push(panel.kind)} dockFiles={()=>setDocked(!docked)}/>
            </div>
            <input aria-label="Chat draft" style={{alignSelf:'start'}}/>
          </div>
        }
        createRoot(document.querySelector('#root')).render(<Viewer/>)
      `,
    },
    jsx: 'automatic',
    loader: { '.woff2': 'dataurl' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  page.setDefaultTimeout(3500)
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }),
  )
  await page.goto('https://relay.invalid/')
  const asset = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: asset('.css') })
  await page.addScriptTag({ content: asset('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const draft = field('Chat draft')
  const filter = field('Filter files')
  const find = field('Find in file')
  const line = field('Line or range')
  const search = field('Search file contents')
  const pane = page.locator('.files-view')
  const focused = (el) => el.and(page.locator(':focus')).waitFor()
  const reads = () => page.evaluate(() => window.reads)
  const leaveWhileChecking = async (name) => {
    await page.evaluate(() => (window.hold = true))
    await button(name).click()
    await page.waitForFunction(() => !!window.resume)
    await draft.focus()
    await page.evaluate(() => {
      window.hold = false
      window.resume()
      window.resume = undefined
    })
    await button(name).and(page.locator(':enabled')).waitFor()
    await focused(draft)
    assert.deepEqual(await page.evaluate(() => window.opened), [])
  }
  const size = async (width) => {
    await page.evaluate((value) => window.resizePane(value), width)
    await page.waitForFunction((value) => document.querySelector('.files-view').clientWidth === value, width)
  }
  const fits = async () => {
    const overflow = await pane.evaluate((el) =>
      [
        el,
        ...el.querySelectorAll(
          '.files-head,.files-collection,.files-toolbar,.files-footer,.files-review,.files-nav,.files-body',
        ),
      ]
        .filter((row) => row.scrollWidth > row.clientWidth + 1 || row.scrollHeight > row.clientHeight + 1)
        .map((row) => row.className),
    )
    assert.deepEqual(overflow, [])
  }
  await button('garden.ts').click()
  await button('Line 2').click()
  await button('Line 4').click({ modifiers: ['Shift'] })
  await button('Dock files').click()
  await leaveWhileChecking('New task')
  await button('Undock files').click()
  await button('Add excerpt').click()
  await button('Review excerpts').waitFor()
  const firstReads = await reads()
  await button('Dock files').click()
  await button('Back to files').waitFor()
  await fits()
  for (const width of [820, 540, 310]) {
    await size(width)
    assert.equal(await filter.isVisible(), width > 740)
    assert.equal(await field('Start line').inputValue(), '2')
    assert.equal(await field('End line').inputValue(), '4')
    await fits()
  }
  assert.deepEqual(await reads(), firstReads)
  await button('Review excerpts').click()
  const citation = field('Task context preview')
  await citation.waitFor()
  assert.match(await citation.innerText(), /garden.ts#L2-L4/)
  await fits()
  const verified = await reads()
  await button('Undock files').click()
  await button('Dock files').click()
  await fits()
  assert.match(await citation.innerText(), /Sample 2\nSample 3\nSample 4/)
  assert.deepEqual(await reads(), verified)
  await leaveWhileChecking('New task from excerpts')
  // The selection is still there and can be used on an explicit retry.
  await button('New task from excerpts').click()
  await page.waitForFunction(() => window.opened.length === 1)
  assert.deepEqual(await page.evaluate(() => window.opened), ['task'])
  await button('Continue browsing').click()
  await draft.fill('Private draft')
  for (const key of ['f', 'g', 'Shift+f']) {
    await draft.press('ControlOrMeta+' + key)
    await focused(draft)
    assert.equal(await line.count(), 0)
    assert.equal(await search.isVisible(), false)
  }
  await button('Line 3').press('ControlOrMeta+f')
  await focused(find)
  await find.fill('Sample')
  await find.press('ControlOrMeta+g')
  await focused(line)
  await line.fill('48')
  await line.press('Enter')
  await focused(button('Line 48'))
  await button('Line 48').press('ControlOrMeta+Shift+f')
  await focused(search)
  await button('Files').click()
  await page.evaluate(() => (window.hold = true))
  await filter.fill('handbook.md:9')
  await filter.press('Enter')
  await page.waitForFunction(() => !!window.resume)
  await draft.focus()
  await page.evaluate(() => window.resume())
  await button('Line 9').waitFor()
  await focused(draft)
  assert.equal(await draft.inputValue(), 'Private draft')
  await fits()
  const before = await reads()
  await page.evaluate(() => window.replaceCheckout())
  await page
    .getByRole('alert')
    .filter({ hasText: /checkout changed/ })
    .waitFor()
  assert.deepEqual(await reads(), before)
})
