import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const goal = (text, revision = 1) => ({ text, revision, at: revision })
// Lowercasing İ adds a code unit before the match. The display retains the original.
const saved = goal('İstanbul 🧭 ' + 'Check support requests. '.repeat(79) + '\nRoute\t\nZircon99 tickets.')
const worker = (id, name, role, goal) => ({ id, name, role, skin: 1, chat: [], goal })

// Identical worker IDs and goals must still navigate to distinct projects.
function project(name, owner, role) {
  const workers = [worker('owner', owner, role, saved)]
  return { id: name.toLowerCase(), name, workers, issues: [], tasks: [], events: [], notes: [], messages: [] }
}

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {defaults} from './src/preferences'
        import {Work} from './src/Work'
        import {QuickOpen} from './src/QuickOpen'
        const root = createRoot(document.querySelector('.app'))
        window.calls = []
        const jump = (p, panel) => window.calls.push([p.id, panel])
        window.show = ([view, ...projects]) => {
          const p = projects[0]
          flushSync(() => root.render(view === 'quick'
            ? <QuickOpen projects={projects} active={p} prefs={defaults} jump={jump} />
            : <main><div className="desk-space">
                <Work key={p.id} page="list" p={p} projects={projects} ui={{prefs:defaults}}
                  history={{}} go={(panel,project)=>jump(project,panel)} />
              </div></main>
          ))
        }
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.setContent('<!doctype html><div class="app"></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
}

// Check the displayed glyphs, including clipping inside narrow rows.
async function snippet(row, term) {
  const match = row.locator('.worker-goal-match')
  const mark = match.locator('mark').filter({ hasText: term })
  await mark.waitFor()
  await mark.page().evaluate(() => document.fonts.ready)
  assert.match(await row.innerText(), /Goal/)
  assert.equal(await mark.innerText(), term)
  if (term === 'Zircon99') assert.match(await match.innerText(), /Route|tickets/)
  for (const width of [1100, 320, 375]) {
    await mark.page().setViewportSize({ width, height: 760 })
    const fits = await mark.evaluate((el) => {
      const box = el.closest('.worker-goal-match').getBoundingClientRect()
      const row = el.closest('.thread-item, [role=option]')
      const range = document.createRange()
      range.selectNodeContents(el)
      const text = range.getBoundingClientRect()
      return (
        row.scrollWidth <= row.clientWidth + 1 &&
        text.width > 0 &&
        text.left >= Math.max(0, box.left) - 1 &&
        text.right <= Math.min(innerWidth, box.right) + 1 &&
        text.top >= Math.max(0, box.top) - 1 &&
        text.bottom <= Math.min(innerHeight, box.bottom) + 1
      )
    })
    assert.ok(fits, term + ' is clipped at ' + width + 'px')
  }
}

test('QuickOpen and Threads find only the current saved worker goal', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for goal search checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 760 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mount(page)
  const show = (...data) => page.evaluate((data) => window.show(data), data)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const opened = async (p, id = 'owner') =>
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [[p.id, { kind: 'thread', id }]])

  const atlas = project('Atlas', 'Ari', 'Designer')
  atlas.workers[0].branch = 'preview'
  const harbor = project('Harbor', 'Bea', 'Engineer')
  atlas.workers.push({ ...worker('old', 'Cal', 'Writer', goal('File Opal72 records')), archived: true })
  const cleared = structuredClone(atlas)
  cleared.workers[0].goal = goal('', 2)
  cleared.workers[0].run = { turn: 'running', goal: saved }
  cleared.tasks.push({
    id: 'past',
    title: 'Past assignment',
    status: 'completed',
    worker: 'owner',
    deps: [],
    attempts: [{ id: 'attempt', worker: 'owner', goal: saved }],
  })

  await show('quick', atlas, harbor)
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const options = page.getByRole('option')
  const selected = page.getByRole('option', { selected: true })
  await input.fill('  zirCON99  ')
  await snippet(selected.filter({ hasText: 'Atlas' }), 'Zircon99')
  assert.equal(await options.count(), 2)
  await input.press('ArrowDown')
  await selected.filter({ hasText: 'Harbor' }).waitFor()
  await show('quick', harbor, atlas)
  assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'))
  await input.press('Enter')
  await opened(harbor)

  await click('Agents')
  await input.fill('Atlas Ari Designer zircon99')
  await snippet(selected.filter({ hasText: 'Ari' }), 'Zircon99')
  assert.equal(await options.count(), 1)
  await input.fill('preview route zircon99')
  await snippet(selected.filter({ hasText: 'Ari' }), 'Route Zircon99')
  await input.fill('')
  await options.nth(1).waitFor()
  assert.equal(await options.filter({ hasText: 'Cal' }).count(), 0)
  await input.fill('opal72')
  await snippet(selected.filter({ hasText: 'Archived' }), 'Opal72')
  await input.press('Enter')
  await opened(atlas, 'old')
  await input.fill('Harbor Ari Designer zircon99')
  await page.getByRole('status').waitFor()
  await input.fill('Engineer')
  await selected.filter({ hasText: 'Bea' }).waitFor()
  assert.equal(await selected.locator('.worker-goal-match').count(), 0)
  await click('All')
  await input.fill('zircon99')
  await options.nth(1).waitFor()
  await click('Projects')
  await page.getByRole('status').waitFor()
  await click('All')
  await options.nth(1).waitFor()
  await show('quick', cleared)
  await page.getByRole('status').waitFor()
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls), [])

  await show('list', atlas, harbor)
  const search = page.getByRole('searchbox')
  const rows = page.locator('.thread-item')
  await search.fill('Ari Designer ZIRCON99')
  await snippet(rows, 'Zircon99')
  const identity = rows.getByRole('button', { name: 'Ari Designer', exact: true })
  assert.match(await identity.getAttribute('aria-description'), /Goal · .*Zircon99/)
  await identity.click()
  await opened(atlas)
  await search.fill('Bea Engineer zircon99')
  assert.equal(await rows.count(), 0)
  await search.fill('opal72')
  assert.equal(await rows.count(), 0)
  await click('Archived')
  await snippet(rows, 'Opal72')
  await rows.getByRole('button', { name: /Open archived thread/ }).click()
  await opened(atlas, 'old')
  await click('Active')
  await search.fill('zircon99')
  await snippet(rows, 'Zircon99')
  await show('list', cleared, harbor)
  await page.getByText('No matches found.').waitFor()
  await show('list', harbor, atlas)
  await search.fill('zircon99')
  await snippet(rows.filter({ hasText: 'Bea' }), 'Zircon99')
  assert.deepEqual(errors, [])
})
