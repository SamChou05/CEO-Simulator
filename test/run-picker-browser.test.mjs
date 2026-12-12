import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import { RunPicker } from './src/missions/RunPicker'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('main'))
        function Work({projects, initial}) {
          const [value, setValue] = useState(initial)
          const change = next => { window.changes.push(next); setValue(next) }
          return <div className="desk-space"><section className="work"><div className="work-inner">
            <div className="inline list-controls">
              <div className="seg"><button>All</button><button>Open</button></div>
              <select aria-label="Filter by project"><option>All projects</option></select>
              <select aria-label="Filter by agent"><option>All agents</option></select>
              <RunPicker projects={projects} value={value} onChange={change} />
              <div className="search"><input type="search" placeholder="Search"/></div>
              <button className="btn save-view">Save view</button>
            </div>
          </div></section></div>
        }
        let key = 0
        window.show = ({projects, initial, theme}) => {
          document.documentElement.dataset.theme = theme
          document.documentElement.style.setProperty('--accent', theme === 'dark' ? '#ae9cff' : '#6755e7')
          window.changes = []
          flushSync(() => root.render(<Work key={++key} projects={projects} initial={initial} />))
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
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent('<!doctype html><body style="margin:0"><div class="app"><main></main></div>')
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
}

async function fits(dialog) {
  const layout = await dialog.evaluate(async (el) => {
    await document.fonts.ready
    const { top, left, right, bottom } = el.getBoundingClientRect()
    const overflow = [el, ...el.children, document.querySelector('.work')].some(
      (node) => node.scrollWidth > node.clientWidth + 1,
    )
    return { top, left, right, bottom, overflow, width: innerWidth, height: innerHeight }
  })
  const { top, left, right, bottom, overflow, width, height } = layout
  assert.ok(!overflow && top >= 0 && left >= 0 && right <= width && bottom <= height, JSON.stringify(layout))
}

test('mission picker keeps project and run identity through keyboard selection, dismissal and removal', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for run picker checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, locale: 'en-US' })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const at = Date.UTC(2026, 9, 12)
  const run = (id, goal = 'Rollout') => ({ id, goal, at, steps: [{ id: 's', task: id }] })
  const projects = [
    { id: 'a', name: 'Atlas', missions: [run('same'), run('older')] },
    { id: 'b', name: 'Harbor', missions: [run('same')] },
    {
      id: 'c',
      name: 'Team ' + 'W'.repeat(300),
      missions: Array.from({ length: 25 }, (_, i) => run(String(i), 'Trial ' + i + ' ' + 'X'.repeat(200))),
    },
  ]
  const atlas = { project: 'a', mission: 'same' }
  const harbor = { project: 'b', mission: 'same' }
  const show = (projects, initial = [], theme = 'light') =>
    page.evaluate((args) => window.show(args), { projects, initial, theme })
  const changed = async (expected) =>
    assert.deepEqual(await page.evaluate(() => window.changes.splice(0)), [expected])
  const name = 'Filter by mission'
  const trigger = page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name, exact: true })
  const focused = async (locator) => {
    const reachable = await locator.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return (
        el === document.activeElement && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      )
    })
    assert.ok(reachable, locator + ' should be focused and in view')
  }
  const group = (name) => dialog.getByRole('group', { name, exact: true })
  const first = group('Atlas').getByRole('checkbox', { name: /Run 2/ })
  const other = group('Harbor').getByRole('checkbox', { name: /Rollout/ })
  await show([{ id: 'a', name: 'Atlas' }])
  assert.equal(await trigger.count(), 0)

  await show(projects)
  assert.equal(await trigger.textContent(), 'All missions')
  await trigger.press('Enter')
  await fits(dialog)
  assert.match(await first.getAttribute('aria-label'), /2026/)
  assert.equal(await group('Atlas').getByRole('checkbox', { name: /Run 1/ }).count(), 1)
  await focused(first)
  await page.keyboard.press('Space')
  await changed([atlas])
  assert.match(await trigger.textContent(), /Run 2 · Rollout/)
  assert.match(await trigger.getAttribute('aria-description'), /Atlas · Run 2 · Rollout/)
  assert.ok(await first.isChecked())
  assert.ok(!(await other.isChecked()))
  await other.check()
  await changed([atlas, harbor])
  assert.equal(await trigger.textContent(), '2 missions')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await focused(trigger)
  await trigger.press('Space')
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 2)
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await trigger.click()
  await dialog.getByRole('button', { name: 'Clear', exact: true }).press('Enter')
  await changed([])
  await dialog.waitFor({ state: 'hidden' })

  await show([projects[0], { ...projects[1], name: 'Atlas' }])
  await trigger.click()
  assert.equal(await dialog.getByRole('group', { name: /^Atlas.+\ba\b/ }).count(), 1)
  const twin = dialog.getByRole('group', { name: /^Atlas.+\bb\b/ })
  await twin.getByRole('checkbox').check()
  await changed([harbor])

  await page.setViewportSize({ width: 320, height: 568 })
  for (const theme of ['light', 'dark']) {
    await show(projects, [harbor], theme)
    await trigger.click()
    await fits(dialog)
    await focused(other)
    const last = dialog.getByRole('checkbox', { name: /Trial 24/ })
    await page.keyboard.press('End')
    await focused(last)
    await page.keyboard.press('ArrowUp')
    await focused(dialog.getByRole('checkbox', { name: /Trial 23/ }))
    await page.keyboard.press('ArrowDown')
    await focused(last)
    await last.check()
    await changed([harbor, { project: 'c', mission: '24' }])
    await fits(dialog)
    await page.keyboard.press('Home')
    await focused(first)
    await other.uncheck()
    await changed([{ project: 'c', mission: '24' }])
  }

  const stale = dialog.getByRole('checkbox', { name: /Unavailable/, checked: true })
  await show([projects[0]], [atlas, harbor])
  await trigger.click()
  await stale.press('Space')
  await changed([atlas])
  assert.ok(await first.isChecked())
  await focused(first)

  // A damaged snapshot must not bind a saved choice to the first matching ID.
  const duplicate = { ...projects[1], missions: [run('same'), run('same')] }
  await show([projects[0], projects[0], duplicate], [atlas, harbor, atlas])
  await trigger.click()
  assert.equal(await stale.count(), 2)
  assert.equal(await dialog.getByRole('checkbox').count(), 2)
  await stale.first().press('Space')
  await changed([harbor])
  await focused(stale)

  await show([projects[0]], [null])
  await trigger.click()
  await dialog.getByRole('checkbox', { name: /Invalid saved selection/ }).press('Space')
  await changed([])
  await focused(first)
  await show([], [harbor])
  await trigger.click()
  await stale.press('Space')
  await changed([])
  assert.equal(await trigger.count(), 0)
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(errors, [])
})
