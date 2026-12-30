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
        window.busy = () => {
          chats.splice(0, chats.length)
          for (let i = 0; i < 600; i++) {
            chats.push({
              id: 'client-' + i, updated: now - i * 1000,
              turns: [{prompt: 'Summarize the impact of a two-week delay.', reply: { text: 'Review the timeline.' }}],
              draft: 'Confirm the updated installation date with the operations team and send a revised launch plan for customer ' + i,
            })
          }
        }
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

async function openSearchPage(t) {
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
  return page
}

test('Today distinguishes similar chat and draft titles without covering dates or keyboard selection', async (t) => {
  const page = await openSearchPage(t)
  if (!page) return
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

test('busy Today search keeps client names visible and pages through similar results from the keyboard', async (t) => {
  const page = await openSearchPage(t)
  if (!page) return
  await page.setViewportSize({ width: 840, height: 560 })
  await page.evaluate(() => window.busy())
  for (const drafts of [false, true]) {
    await page.evaluate((drafts) => window.show(drafts), drafts)
    const search = page.getByRole('combobox')
    await search.fill('installation')
    const list = page.getByRole('listbox')
    const options = list.getByRole('option')
    assert.equal(await options.count(), 600)
    const chosen = () =>
      search.evaluate((input) => {
        const row = document.getElementById(input.getAttribute('aria-activedescendant'))
        const list = row.parentElement
        const bounds = list.getBoundingClientRect()
        const rect = row.getBoundingClientRect()
        const preview = row.querySelector('.chat-search-snippet')
        return {
          index: Array.from(list.children).indexOf(row),
          visible: rect.top >= bounds.top && rect.bottom <= bounds.bottom,
          focused: document.activeElement === input,
          fits: preview.scrollWidth <= preview.clientWidth && preview.scrollHeight <= preview.clientHeight,
          text: preview.textContent,
        }
      })
    assert.ok((await chosen()).fits, 'The distinguishing customer at the end of the preview is clipped')
    await search.press('PageDown')
    const first = await chosen()
    assert.ok(first.index > 1)
    await search.press('PageDown')
    const next = await chosen()
    assert.ok(next.index > first.index + 1)
    assert.ok(next.visible && next.focused && next.fits)
    assert.ok(
      await options
        .nth(first.index + 1)
        .evaluate((row) => row.getBoundingClientRect().top >= row.parentElement.getBoundingClientRect().top),
      'Paging must not skip the next customer',
    )
    assert.ok(next.text.endsWith('customer ' + next.index))
    await search.press('PageUp')
    assert.equal((await chosen()).index, first.index)
    await search.press('Enter')
    assert.equal(await page.evaluate(() => window.opened), 'client-' + first.index)
    await search.fill('customer 599')
    assert.equal(await options.count(), 1)
    await search.press('PageDown')
    await search.press('Enter')
    assert.equal(await page.evaluate(() => window.opened), 'client-599')
    await search.press('Escape')
    await search.waitFor({ state: 'hidden' })
  }
})
