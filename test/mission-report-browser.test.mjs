import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Render real Missions, including its enclosing focus trap and Escape handler.
// The only network response is this in-memory page.
async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { useModalFocus } from './src/ModalFocus'
        import Missions from './src/missions/Missions'
        const panel = { kind:'missions' }
        const root = createRoot(document.getElementById('root'))
        const close = () => root.unmount()
        const unexpected = () => { throw Error('Unexpected workspace action') }
        function Shell({p}) {
          const focus = useModalFocus('panel', panel)
          return <div {...focus} className="app">
            <div className="shade panel-missions">
              <div className="modal" data-active-layer="panel" tabIndex={-1} role="dialog">
                <Missions p={p} panel={panel} close={close} open={unexpected} act={unexpected}
                  snapshot={{online:true, signedIn:true, projects:[p]}} />
              </div>
            </div>
          </div>
        }
        window.render = p => flushSync(() => root.render(<Shell p={p}/>))
        window.addEventListener('keydown',e=>{ if(e.key==='Escape'&&!e.defaultPrevented)close() })
        window.copied = []
        Object.defineProperty(navigator, 'clipboard', {value:{
          async writeText(text) {
            if(window.delay) await new Promise((_,reject)=>window.rejectCopy=()=>reject(Error('Denied')))
            if(window.deny) throw Error('Private clipboard error')
            window.copied.push(text)
          }
        }})
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const body = '<!doctype html><style>' + output('.css') + '</style><div id="root"></div>'
  await page.route('https://relay.invalid/', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://relay.invalid/')
  await page.addScriptTag({ content: output('.js') })
}

const at = Date.UTC(2024, 3, 1)
const github = { repo: 'Orbit/Frontend', kind: 'pr', number: 88 }
const excerpt = 'Published 🧭'
const result = excerpt + '\nPrivate tail <img src="https://never.invalid/"> ' + 'X'.repeat(1200)
const steps = ['build', 'check'].map((id) => ({ id, task: 'mission:run:' + id }))
const source = { stepId: 'build', github }
const attempt = { id: 'a', worker: 'ada', turn: 't', status: 'completed', cwd: '/Users/private/repo' }
const base = { mission: 'run', worker: 'ada', at, title: 'Private task', context: 'Private', deps: [] }
const tasks = steps.map(({ id: step, task: id }) => ({ ...base, id, step }))
const assignmentVersion = 'a'.repeat(32)
const project = {
  id: 'orbit',
  name: 'Private project',
  cwd: attempt.cwd,
  missions: [{ id: 'run', goal: 'Private goal', at, source, steps }],
  tasks: [
    { ...tasks[0], status: 'completed', assignmentVersion, github, result, attempts: [attempt] },
    { ...tasks[1], status: 'waiting', waitReason: 'Private reason', result: 'Private unfinished response' },
  ],
  issues: [],
  messages: [],
  workers: [{ id: 'ada', name: 'Ada', role: 'Engineer', chat: [], skin: 0 }],
}

async function tabTo(page, target) {
  for (let i = 0; i < 24; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  assert.fail('Tab did not reach ' + target)
}

async function checkLayout(dialog) {
  const clipped = await dialog.evaluate((el) =>
    [el, ...el.querySelectorAll('button, textarea')]
      .filter((node) => {
        const { left, right, top, bottom } = node.getBoundingClientRect()
        if (node === el && (top < 0 || bottom > innerHeight + 1)) return true
        return left < 0 || right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1
      })
      .map((node) => node.ariaLabel || node.textContent),
  )
  assert.deepEqual(clipped, [])
}

test('mission summary is opt-in, keyboard accessible and exports only the exact reviewed Markdown', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission summary checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  const errors = [],
    downloads = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('download', (item) => downloads.push(item.suggestedFilename()))
  await mount(page)
  page.on('request', (request) => {
    if (!request.url().startsWith('blob:')) errors.push(request.url())
  })
  const render = (p) => page.evaluate((data) => window.render(data), p)
  const copied = () => page.evaluate(() => window.copied)
  const open = page.getByRole('button', { name: 'Export summary', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Export summary', exact: true })
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const preview = dialog.getByRole('textbox', { name: 'Markdown preview', exact: true })
  const copy = button('Copy Markdown'),
    download = button('Download')
  const press = async (target, key = 'Enter') => {
    await tabTo(page, target)
    await page.keyboard.press(key)
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await render(project)
  await press(open)
  await dialog.waitFor()
  const initial = await preview.inputValue()
  assert.ok(initial.length > 0)
  assert.doesNotMatch(initial, /private|published|\bAda\b|github\.com/i)
  assert.ok(await preview.evaluate((el) => el.readOnly))
  await checkLayout(dialog)
  for (const key of ['Shift+Tab', 'Tab']) {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(key)
      assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)))
    }
  }
  await press(dialog.getByLabel('Include agent names'), 'Space')
  await press(dialog.getByLabel('Include GitHub source'), 'Space')
  await press(button('Review excerpts'))
  const stage = dialog.getByLabel('Stage result', { exact: true })
  await checkLayout(dialog)
  assert.equal(await stage.getAttribute('aria-readonly'), 'true')
  assert.doesNotMatch(await preview.inputValue(), /Published|Private tail/)
  const add = button('Add excerpt')
  const remove = button('Remove excerpt for stage 1')
  const include = async () => {
    await stage.press('ControlOrMeta+a')
    assert.ok(await add.isDisabled())
    await stage.press('ArrowLeft')
    for (const _ of excerpt) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.type('x')
    const pasted = await stage.evaluate((el) =>
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true })),
    )
    assert.equal(pasted, false)
    await page.keyboard.insertText('replacement')
    assert.equal(await stage.inputValue(), result)
    await press(add)
    await remove.waitFor()
  }
  await include()
  await press(remove)
  assert.doesNotMatch(await preview.inputValue(), /Published/)
  await press(button('Review excerpts'))
  await include()
  const reviewed = await preview.inputValue()
  assert.match(reviewed, /Ada/)
  assert.match(reviewed, /https:\/\/github\.com\/Orbit\/Frontend\/pull\/88/i)
  assert.ok(reviewed.includes(excerpt))
  assert.doesNotMatch(reviewed, /private|never\.invalid/i)
  await checkLayout(dialog)
  assert.deepEqual(await copied(), [])
  assert.deepEqual(downloads, [])

  await page.evaluate(() => (window.deny = true))
  await press(copy)
  await dialog.getByText(/clipboard unavailable/i).waitFor()
  assert.equal(await preview.evaluate((el) => el.selectionEnd - el.selectionStart), reviewed.length)
  assert.deepEqual(await copied(), [])
  await page.evaluate(() => (window.deny = false))
  await press(copy)
  assert.deepEqual(await copied(), [reviewed])
  const pending = page.waitForEvent('download')
  await press(download)
  const file = await pending
  assert.equal(await readFile(await file.path(), 'utf8'), reviewed)
  assert.deepEqual(downloads, ['relay-mission-summary.md'])

  // A live result can arrive between keydown and the browser's click on keyup.
  await tabTo(page, copy)
  await page.keyboard.down('Space')
  const changed = structuredClone(project)
  changed.tasks[0].result = 'Changed private reply'
  await render(changed)
  await page.keyboard.up('Space')
  assert.deepEqual(await copied(), [reviewed])
  await button('Refresh preview').waitFor()
  assert.ok((await copy.isDisabled()) && (await download.isDisabled()))
  await press(button('Refresh preview'))
  assert.doesNotMatch(await preview.inputValue(), /published|private/i)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(await open.evaluate((el) => el === document.activeElement))
  await page.setViewportSize({ width: 1200, height: 760 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await open.click()
  await checkLayout(dialog)
  assert.doesNotMatch(await preview.inputValue(), /private|published|\bAda\b|github\.com/i)
  // A late clipboard rejection cannot restore approval for the prior owner.
  await press(dialog.getByLabel('Include agent names'), 'Space')
  await page.evaluate(() => (window.delay = true))
  await press(copy)
  changed.workers[0].name = 'Ben'
  await render(changed)
  assert.ok(await button('Refresh preview').isDisabled())
  await page.evaluate(() => window.rejectCopy())
  // React enables Refresh after the clipboard promise settles. Until then
  // Tab correctly cycles through the single enabled Close button.
  await dialog.getByRole('button', { name: 'Refresh preview', exact: true, disabled: false }).waitFor()
  await press(button('Refresh preview'))
  assert.doesNotMatch(await preview.inputValue(), /Ada|Ben|private/i)
  await press(button('Close summary'))
  assert.deepEqual(await copied(), [reviewed])
  assert.equal(downloads.length, 1)
  assert.deepEqual(errors, [])
})
