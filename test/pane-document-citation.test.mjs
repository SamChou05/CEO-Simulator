import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = new URL('../src/', import.meta.url)
const quote = 'Final approval'
const prose = 'Café brief 📎. Confirm the supplier and the delivery date before this Friday. '

// A textarea can have the right selection while the highlighted words are
// entirely outside its viewport. Check the actual painted selection as well.
async function hasHighlight(editor) {
  const png = await editor.screenshot()
  return editor.evaluate(
    async (_, url) => {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let green = 0
      for (let i = 0; i < data.length; i += 4)
        if (data[i] === 0 && data[i + 1] === 255 && data[i + 2] === 0) green++
      return green > 200
    },
    'data:image/png;base64,' + png.toString('base64'),
  )
}

test('a pane citation reveals its exact occurrence through soft wraps and paragraphs without editing', async (t) => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('panes/revealDocument.ts', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'citation',
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  await page.setContent(
    '<!doctype html><section class="pane-tool pane-tool-document"><textarea></textarea></section>',
  )
  for (const file of ['style.css', 'panes/tools.css'])
    await page.addStyleTag({ content: await readFile(new URL(file, root), 'utf8') })
  await page.addStyleTag({
    content: `
    .pane-tool { width: 345.5px; height: 180px }
    textarea::selection { background: #00ff00; color: black }
  `,
  })
  await page.addScriptTag({ content: outputFiles[0].text })
  const editor = page.locator('textarea')
  await editor.evaluate((el) => {
    window.edits = []
    for (const type of ['input', 'beforeinput', 'change'])
      el.addEventListener(type, () => window.edits.push(type))
  })
  for (const prefix of ['Checkpoint\n'.repeat(90), prose.repeat(160), '📝'.repeat(800)]) {
    const value = quote + ' for the old plan.\n' + prefix + quote + ' for the new plan.\n' + prose.repeat(16)
    await editor.evaluate((el, value) => {
      el.value = value
      el.scrollTop = 0
    }, value)
    for (const start of [value.lastIndexOf(quote), 0]) {
      const end = start + quote.length
      await editor.evaluate((el, bounds) => citation.revealDocument(el, ...bounds), [start, end])
      assert.ok(await hasHighlight(editor), 'The selected passage should be visible at offset ' + start)
      assert.deepEqual(
        await editor.evaluate((el) => [
          document.activeElement === el,
          el.selectionStart,
          el.selectionEnd,
          el.value,
          window.edits,
        ]),
        [true, start, end, value, []],
      )
    }
  }
})
