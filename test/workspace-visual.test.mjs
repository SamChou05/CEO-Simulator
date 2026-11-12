import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { build } from 'vite'

// Exercise the real renderer, browser layout and embedded JS worker. Routing
// the Vite output in memory avoids touching dist or starting a provider.
async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { output } = await build({
    configFile: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      cssCodeSplit: false,
      rollupOptions: { input: 'src/design/visual.tsx', preserveEntrySignatures: 'strict' },
    },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 850 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const origin = 'https://relay.invalid/'
  await page.context().route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><body style="margin:0"><div id="root"><div class="app">
    <aside class="sidebar"><div class="brand">Relay</div><nav><button>Workspace</button></nav></aside>
    <main><header><h1>Private project name</h1></header>
      <div class="design-slot"><div style="background:red">Private generated view</div></div>
      <div class="office"><canvas></canvas><form class="first-assignment"><textarea>Private</textarea></form></div>
    </main>
    <div class="panel-settings" style="position:fixed;inset:0;background:purple"><input value="PRIVATE"><button>Secret settings</button></div>
   </div></div></body>`,
      })
    const asset = output.find((item) => origin + item.fileName === url)
    if (!asset) {
      errors.push(url)
      return route.abort()
    }
    return route.fulfill({ contentType: 'text/javascript', body: asset.code ?? asset.source })
  })
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(origin)
  await page.addStyleTag({ content: '*{transition:none!important}' })
  for (const file of ['src/style.css', 'src/themes.css', 'src/design/design.css'])
    await page.addStyleTag({ content: await readFile(file, 'utf8') })
  await page.addStyleTag({ content: output.find((file) => file.fileName.endsWith('.css')).source })
  await page.evaluate(
    async (entry) => {
      window.visual = await import('./' + entry)
    },
    output.find((file) => file.isEntry).fileName,
  )
  return page
}

test('workspace image preserves placement and palette without copying text, settings, media or component output', async (t) => {
  const page = await fixture(t)
  if (!page) return
  const capture = () => page.evaluate(() => window.visual.captureWorkspace())
  const before = await capture()
  assert.match(before, /^data:image\/png;base64,/)
  assert.ok(before.length < 530000)
  await page.evaluate(() => {
    document.querySelector('.panel-settings').style.background = 'green'
    document.querySelector('.panel-settings input').value = 'CHANGED'
    document.querySelector('.design-slot div').style.background = 'blue'
    document.querySelector('textarea').value = 'CHANGED'
    document.querySelector('header h1').textContent = 'CHANGED'
    const canvas = document.querySelector('canvas')
    canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height)
  })
  assert.ok((await capture()) === before)
  await page.evaluate(() => (document.querySelector('.sidebar').style.background = '#badbed'))
  const changed = await capture()
  assert.ok(changed !== before)
  await page.evaluate(() => (document.querySelector('.sidebar').style.width = '280px'))
  assert.ok((await capture()) !== changed)
  await page.evaluate(
    () =>
      (HTMLCanvasElement.prototype.toDataURL = () => {
        throw Error('Unavailable')
      }),
  )
  assert.equal(await capture(), undefined)
})

test('isolated layout probe checks narrow width, accepts scrolling and uses synthetic data for repair', async (t) => {
  const page = await fixture(t)
  if (!page) return
  const status = await page.evaluate(async () => {
    const { checkVisual, captureCandidate, VisualCheckError } = window.visual
    const controller = new AbortController()
    const { signal } = controller
    const field = document.querySelector('.panel-settings input')
    field.focus()
    const button = (i) => ({ type: 'button', id: String(i), text: 'Control ' + i })
    for (const slot of ['workspace', 'sidebar', 'chat', 'abovePrompt']) {
      await checkVisual(
        { type: 'column', children: Array.from({ length: 90 }, (_, i) => button(i)) },
        slot,
        signal,
      )
      await checkVisual(
        {
          type: 'row',
          children: [
            button(1),
            { type: 'input', id: 'text', label: 'Name', value: 'private '.repeat(80) },
            button(3),
          ],
        },
        slot,
        signal,
      )
    }
    const source = `function render({project,state}) {
   if(project.name!=='Example'||project.tasks.length||Object.keys(state).length)throw Error()
   return {state,view:{type:'button',id:'probe',text:'Demo'}}
  }`
    const diagnostic = async (color) => {
      const view = {
        type: 'row',
        css: 'display:grid;grid-template-columns:repeat(5,100px);background:' + color,
        children: Array.from({ length: 5 }, (_, i) => button(i)),
      }
      try {
        await checkVisual(view, 'workspace', signal, source)
      } catch (e) {
        return { visual: e instanceof VisualCheckError, message: e.message, image: e.image }
      }
    }
    const candidate = await captureCandidate(source, 'sidebar', signal)
    const first = await diagnostic('red')
    const second = await diagnostic('blue')
    controller.abort()
    let aborted = false
    try {
      await checkVisual(button(1), 'chat', signal)
    } catch (e) {
      aborted = e.name === 'AbortError'
    }
    return {
      candidate,
      aborted,
      first,
      second,
      leftover: document.querySelectorAll('body > .design-slot').length,
      focused: document.activeElement === field,
    }
  })
  assert.match(status.candidate, /^data:image\/png;base64,/)
  assert.ok(status.first?.visual)
  assert.match(status.first.message, /workspace at 320px/)
  assert.match(status.first.image, /^data:image\/png;base64,/)
  assert.equal(status.first.image, status.second.image)
  assert.equal(status.leftover, 0)
  assert.ok(status.focused)
  assert.ok(status.aborted)
})
