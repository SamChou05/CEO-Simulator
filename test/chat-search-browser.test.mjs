import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import { ChatSearch } from './src/routines/ChatSearch'
        import { resumeDrafts } from './src/routines/resumeDrafts'

        const root = createRoot(document.getElementById('root'))
        const now = Date.now()
        const chats = ['North', 'South'].map((id, i) => ({
          id, updated: now - i * 1000, turns: [],
          draft: 'Museum volunteer schedule ' + '桜🌸'.repeat(42) + ' entrance ' + id,
          source: { scope: 'selection', text: 'Private attachment' },
        }))
        window.show = drafts => root.render(
          <ChatSearch key={String(drafts)} chats={chats} active="North"
            drafts={drafts ? resumeDrafts(chats) : undefined}
            open={id => window.opened = id}
            openDraft={draft => window.opened = draft.chatId}
            close={() => root.render(null)} />
        )
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent('<!doctype html><div id="root"></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.evaluate(() => document.fonts.ready)
}

test('Today distinguishes similar chat and draft titles without covering dates or keyboard selection', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Today search')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  await mount(page)
  for (const drafts of [false, true]) {
    await page.evaluate((drafts) => window.show(drafts), drafts)
    const search = page.getByRole('combobox', { name: drafts ? 'Search drafts' : 'Search chats' })
    const options = page.getByRole('option')
    await search.waitFor()
    assert.equal(await search.evaluate((input) => input === document.activeElement), true)
    const titles = await options.getByRole('strong').allTextContents()
    assert.match(titles[0], /^Museum volunteer schedule .*entrance North$/)
    assert.match(titles[1], /^Museum volunteer schedule .*entrance South$/)
    assert.equal(await options.locator('time').count(), 2)
    assert.doesNotMatch(await page.getByRole('listbox').innerText(), /Private attachment/)
    assert.match(await options.first().innerText(), drafts ? /Message · Attachment/ : /Current/)
    for (const width of [1280, 840, 390]) {
      await page.setViewportSize({ width, height: 560 })
      for (const option of await options.all()) {
        const fits = await option.evaluate((row) => {
          const cells = Array.from(row.querySelectorAll('strong, small, time'))
          const bounds = row.getBoundingClientRect()
          return cells.every((cell, index) => {
            const rect = cell.getBoundingClientRect()
            return (
              rect.width > 0 &&
              rect.left >= bounds.left &&
              rect.right <= bounds.right &&
              cell.scrollWidth <= cell.clientWidth + 1 &&
              cells.slice(index + 1).every((other) => {
                const r = other.getBoundingClientRect()
                return (
                  rect.right <= r.left || rect.left >= r.right || rect.bottom <= r.top || rect.top >= r.bottom
                )
              })
            )
          })
        })
        assert.ok(fits, 'Title, labels and date must be readable at width ' + width)
      }
    }
    await search.press('ArrowDown')
    assert.equal(await search.getAttribute('aria-activedescendant'), await options.last().getAttribute('id'))
    await search.press('Enter')
    assert.equal(await page.evaluate(() => window.opened), 'South')
    await search.fill('entrance North')
    assert.equal(await options.count(), 1)
    assert.equal(await options.locator('mark').textContent(), 'entrance North')
    await search.press('Enter')
    assert.equal(await page.evaluate(() => window.opened), 'North')
    await search.press('Escape')
    await search.waitFor({ state: 'hidden' })
  }
})
