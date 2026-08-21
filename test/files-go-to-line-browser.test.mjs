import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function viewer(t, files) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for line navigation')
    return
  }
  t.after(() => browser.close())
  const cwd = temporaryRepository(t)
  const project = { id: 'atlas', name: 'Atlas', cwd, workers: [] }
  for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, path), text)
  const calls = []
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Files from './src/files/Files'
        window.drafts=[]
        createRoot(document.querySelector('.modal')).render(
          <Files p={window.project} act={window.action} panel={{kind:'files'}} foreground
            open={draft=>window.drafts.push(draft)} />
        )
        window.addEventListener('keydown', event => {
          if(event.key==='Escape' && !event.defaultPrevented) throw Error('Escape reached the workspace')
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.exposeFunction('action', (type, args) => {
    calls.push([type, args])
    return filesAction(project, { type, ...args })
  })
  const origin = 'https://relay.invalid/'
  await page.route(origin, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width"><div class="shade panel-files"><div class="modal" role="dialog" tabindex="-1"></div></div>',
    }),
  )
  await page.goto(origin)
  await page.evaluate((p) => {
    window.project = p
  }, project)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const code = page.getByRole('region', { name: 'Source code' })
  const input = page.getByRole('textbox', { name: 'Line or range' })
  const press = (key) => page.keyboard.press(key)
  return { page, button, code, input, press, calls, cwd }
}

test('line jumps select and focus virtual rows without rereading or losing the previous position', async (t) => {
  const large = 'large.ts'
  const small = 'short.ts'
  const fixture = await viewer(t, {
    [large]: Array.from({ length: 4000 }, (_, i) => 'Row ' + (i + 1) + ' ' + '0123456789'.repeat(5)).join(
      '\n',
    ),
    [small]: 'First short line\nFinal short line',
  })
  if (!fixture) return
  const { page, button, code, input, press, calls } = fixture
  const position = () => code.evaluate((el) => [el.scrollTop, el.scrollLeft])
  const selection = async (start, end = start) => {
    const cursor = code.locator('button:focus')
    await cursor.waitFor()
    assert.equal(await cursor.innerText(), String(end))
    assert.equal(await cursor.getAttribute('tabindex'), '0')
    const selected = await code.getByRole('button', { pressed: true }).allTextContents()
    assert.deepEqual(
      selected.map(Number),
      Array.from({ length: end - start + 1 }, (_, i) => start + i),
    )
    assert.equal(await page.getByLabel('Start line').inputValue(), String(start))
    assert.equal(await page.getByLabel('End line').inputValue(), String(end))
    const visible = await cursor.evaluate((line) => {
      const box = line.closest('[role="region"]').getBoundingClientRect()
      const rect = line.getBoundingClientRect()
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
    })
    assert.ok(visible, 'Destination is outside the visible source')
  }

  await button(large).tap()
  await button('Line 1').waitFor()
  assert.equal(await button('Line 3800').count(), 0)
  await button('Go to line').tap()
  await input.fill(' 3800 ')
  await input.press('Enter')
  await selection(3800)
  await press('Shift+ArrowDown')
  await selection(3800, 3801)

  // Capture a nonzero horizontal offset too. Restoring focus alone must not recenter the row.
  await code.evaluate((el) => {
    el.scrollLeft = 47
    el.scrollTop += 11
  })
  const before = await position()
  assert.ok(before.every((n) => n > 0))
  await press('Control+g')
  await input.and(page.locator(':focus')).waitFor()
  for (const bad of ['', '0', '3-2', '1.1', '2e2', '12..14', '4001', '5-4001']) {
    await input.fill(bad)
    await input.press('Enter')
    await page.getByRole('alert').waitFor()
    assert.equal(await input.getAttribute('aria-invalid'), 'true')
  }
  await page.getByRole('alert').click()
  await press('Escape')
  await selection(3800, 3801)
  assert.deepEqual(await position(), before)

  await press('Meta+g')
  await input.fill('3820-3822')
  const checkFit = async (...controls) => {
    for (const control of controls) {
      const fits = await control.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
      })
      assert.ok(fits, 'Jump controls clipped at 390px')
    }
  }
  await checkFit(input, button('Go'), button('Cancel'))
  await button('Go').tap()
  await selection(3820, 3822)
  await checkFit(page.getByLabel('Start line'), page.getByLabel('End line'))
  await press('Shift+ArrowDown')
  await selection(3820, 3823)

  await page.setViewportSize({ width: 1280, height: 850 })
  await press('Control+g')
  await input.fill('3000')
  await button(small).click()
  await code.getByText('First short line', { exact: true }).waitFor()
  assert.equal(await input.count(), 0)
  assert.equal(await code.getByRole('button', { pressed: true }).count(), 0)
  assert.deepEqual(await position(), [0, 0])
  await button('Go to line').press('Space')
  await input.fill('3')
  await input.press('Enter')
  await page.getByRole('alert').waitFor()
  await button('Cancel').click()
  await button('Go to line').and(page.locator(':focus')).waitFor()
  const { checkoutId } = calls[1][1]
  assert.ok(checkoutId)
  assert.deepEqual(calls, [
    ['listFiles', { worker: '', query: '' }],
    ['readFile', { worker: '', checkoutId, path: large }],
    ['readFile', { worker: '', checkoutId, path: small }],
  ])
})

test('Go respects Find, custom bindings, hidden previews and rendered Markdown', async (t) => {
  const fixture = await viewer(t, {
    'notes.md':
      Array.from({ length: 1000 }, (_, i) => '## Entry ' + (i + 1) + ' ' + '.'.repeat(12)).join('\r\n') +
      '\r\n',
  })
  if (!fixture) return
  const { page, button, code, input, press } = fixture
  const focused = (locator) => locator.and(page.locator(':focus')).waitFor()
  const find = page.getByLabel('Find in file')
  await button('notes.md').tap()
  await find.fill('.')
  await find.press('Shift+Enter')
  await code.locator('mark').waitFor()
  const hit = () =>
    code.evaluate((el) => [el.scrollTop, el.querySelector('mark').closest('code').textContent])
  const before = await hit()
  assert.ok(before[0] > 0)
  await press('Control+g')
  await focused(input)
  await input.fill('1001')
  await press('Enter')
  await page.getByRole('alert').waitFor()
  await press('Escape')
  await focused(find)
  assert.deepEqual(await hit(), before)

  await page.setViewportSize({ width: 320, height: 655 })
  assert.ok(
    await find.evaluate((el) => {
      const css = getComputedStyle(el)
      return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) > 20
    }),
    'The Find counter and buttons must leave room to type',
  )

  await page.evaluate(() =>
    localStorage.setItem('relay:prefs', JSON.stringify({ keys: { palette: 'mod+g' } })),
  )
  await press('Control+g')
  await focused(find)
  assert.equal(await input.count(), 0)
  await page.evaluate(() => localStorage.removeItem('relay:prefs'))
  await press('Control+g')
  await input.fill('42')
  await press('Enter')
  await focused(button('Line 42'))
  assert.equal(await find.inputValue(), '')
  assert.equal(await code.locator('mark').count(), 0)

  await button('Markdown').click()
  const doc = page.getByLabel('Rendered Markdown')
  await doc.focus()
  await doc.evaluate((el) => {
    el.scrollTop = 3000
  })
  await press('Meta+g')
  await focused(input)
  await button('Cancel').click()
  await focused(doc)
  assert.equal(await doc.evaluate((el) => el.scrollTop), 3000)
  await press('Meta+g')
  await input.fill('999 – 1000')
  await press('Enter')
  await focused(button('Line 1000'))
  assert.equal(await page.getByLabel('Start line').inputValue(), '999')
  await press('Control+Shift+f')
  const field = page.getByLabel('Search file contents')
  await focused(field)
  await press('Control+g')
  await focused(field)
  assert.equal(await input.count(), 0)
})

test('Go is bounded by the loaded preview and preserves evidence and freshness checks', async (t) => {
  const fixture = await viewer(t, {
    'partial.ts': '\n'.repeat(262120) + 'first\r\nsecond\r\nincomplete final row after limit\nhidden\n',
  })
  if (!fixture) return
  const { page, button, input, calls, cwd } = fixture
  await button('partial.ts').tap()
  await page.getByText(/Partial file/).waitFor()
  const jump = async (text) => {
    await button('Go to line').tap()
    await input.fill(text)
    await input.press('Enter')
  }
  await jump('262124')
  await page.getByRole('alert').waitFor()
  await input.fill('262123')
  await input.press('Enter')
  await page.getByText(/last line is cut off/).waitFor()
  assert.ok(await button('Add excerpt').isDisabled())
  assert.ok(await button('New task').isDisabled())

  await jump('1-262121')
  await page.getByText(/Select up to 12,000/).waitFor()
  assert.ok(await button('New task').isDisabled())
  await jump('262121-262122')
  await button('Line 262122').and(page.locator(':focus')).waitFor()
  assert.deepEqual(
    calls.map(([action]) => action),
    ['listFiles', 'readFile'],
  )
  await button('New task').tap()
  await page.waitForFunction(() => window.drafts.length === 1)
  const [draft] = await page.evaluate(() => window.drafts)
  assert.equal(draft.evidenceKind, 'files')
  assert.equal(draft.contextDraft, 'Source excerpt from partial.ts#L262121-L262122\n~~~\nfirst\nsecond\n~~~')
  const [range] = draft.fileEvidence.ranges
  assert.deepEqual([range.start, range.end], [262121, 262122])
  assert.equal(draft.fileEvidence.checkoutId, calls[1][1].checkoutId)
  assert.deepEqual(calls[2], calls[1])

  writeFileSync(join(cwd, 'partial.ts'), 'changed\n')
  await button('New task').tap()
  await page.getByText(/This file changed or is unavailable/).waitFor()
  assert.equal(await page.evaluate(() => window.drafts.length), 1)
  assert.equal(await button('Go to line').count(), 0)
})
