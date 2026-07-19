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
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { MissionFilter } from './src/missions/MissionFilter'
        const root = createRoot(document.querySelector('main'))
        const ids = n => new Set(Array.from({length:n}, (_,i) => String(i)))
        window.calls = []
        const record = name => value => window.calls.push([name,value])
        let previous
        window.show = ({p, index, tasks, messages, inspect, stale}) => {
          const mission = stale ? previous : p.missions?.[index]
          previous = mission
          const scope = mission && {
            mission, tasks:ids(tasks), messages:ids(messages),
            owners:ids(1), participants:ids(2), prerequisites:ids(0),
          }
          flushSync(() => root.render(<>
            <MissionFilter p={p} scope={scope} choose={record('choose')} open={record('open')}
              inspect={inspect ? record('inspect') : undefined} />
            <div className="desk-space" />
          </>))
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

async function compactRow(page) {
  const row = await page.locator('.mission-filter').evaluate(async (el) => {
    await document.fonts.ready
    const box = el.getBoundingClientRect()
    const clipped = [...el.querySelectorAll('button, select')].filter((control) => {
      const { left, right, top, bottom, width, height } = control.getBoundingClientRect()
      const hit = document.elementFromPoint(left + width / 2, top + height / 2)
      const outside =
        left < box.left - 1 || right > box.right + 1 || top < box.top - 1 || bottom > box.bottom + 1
      const truncated = control.tagName === 'BUTTON' && control.scrollWidth > control.clientWidth + 1
      const minWidth = control.tagName === 'SELECT' ? 88 : 24
      return outside || truncated || width < minWidth || height < 24 || !control.contains(hit)
    })
    return {
      height: document.querySelector('.desk-space').getBoundingClientRect().top,
      overflow: el.scrollWidth > el.clientWidth + 1 || box.left < 0 || box.right > innerWidth + 1,
      clipped: clipped.map((button) => button.ariaLabel || button.textContent),
    }
  })
  assert.ok(row.height > 0 && row.height <= 56, 'Filter height ' + row.height)
  assert.equal(row.overflow, false)
  assert.deepEqual(row.clipped, [])
}

test('mission filter uses exact run IDs and fits one row on desktop and phone', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission filter checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mount(page)
  const missions = ['all', 'release-older'].map((id) => ({
    id,
    goal: 'Coordinate rollout ' + 'W'.repeat(500),
    at: Date.UTC(2026, 9, 12),
    steps: [{ id: 'stage', task: id + '-task' }],
  }))
  const p = { id: 'atlas', name: 'Atlas', missions }
  const show = (args = {}) => page.evaluate((args) => window.show(args), { p, inspect: true, ...args })
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Mission filter', exact: true })
  const options = select.locator('option')
  const counts = async (tasks, messages) => {
    await compactRow(page)
    await button(tasks).press('Enter')
    await button(messages).press('Space')
    assert.deepEqual(await calls(), [
      ['inspect', 'tasks'],
      ['inspect', 'messages'],
    ])
  }
  await show({ p: { id: 'empty' } })
  assert.equal(await page.locator('.mission-filter').count(), 0)

  for (const [width, theme] of [
    [1280, 'light'],
    [320, 'dark'],
  ]) {
    await page.setViewportSize({ width, height: 568 })
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
    await show()
    await page.getByRole('group', { name: 'Missions in Atlas' }).waitFor()
    assert.equal(await select.inputValue(), '')
    assert.equal(await options.first().textContent(), 'All missions')
    assert.deepEqual(await options.evaluateAll((list) => list.map((o) => o.value)), [
      '',
      ...missions.map((m) => m.id),
    ])
    assert.match(await options.nth(1).textContent(), /^Run 2\b/)
    assert.match(await options.nth(2).textContent(), /^Run 1\b/)
    assert.equal(await button('Progress').count(), 0)
    await compactRow(page)
    await select.selectOption(missions[1].id)
    assert.deepEqual(await calls(), [['choose', missions[1].id]])

    await show({ index: 1, tasks: 2, messages: 1 })
    assert.equal(await select.inputValue(), missions[1].id)
    await counts('2 tasks', '1 message')
    await button('Progress').press('Enter')
    await select.focus()
    await page.keyboard.press('Tab')
    assert.ok(await button('Clear mission filter').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Space')
    await show()
    assert.ok(await select.evaluate((el) => el === document.activeElement))
    assert.deepEqual(await calls(), [
      ['open', { kind: 'missions', id: missions[1].id }],
      ['choose', ''],
    ])
    await show({ index: 0, tasks: 1, messages: 0 })
    await counts('1 task', '0 messages')
  }

  await show({ index: 1, tasks: 12345, messages: 98765 })
  await counts('12345 tasks', '98765 messages')
  await show({ index: 0, tasks: 0, messages: 3 })
  await counts('0 tasks', '3 messages')
  await page.setViewportSize({ width: 1280, height: 720 })
  await show({ index: 0, tasks: 0, messages: 3, inspect: false })
  for (const label of ['0 tasks', '3 messages']) {
    assert.equal(await button(label).count(), 0)
    assert.equal(await page.getByTitle(label, { exact: true }).innerText(), label)
  }
  await compactRow(page)
  // A matching ID in a different project must not revive the previous selection.
  const harbor = { id: 'harbor', name: 'Harbor', missions: [{ ...missions[0], goal: 'All missions' }] }
  await show({ p: harbor, stale: true })
  assert.equal(await select.inputValue(), '')
  assert.equal(await options.count(), 2)
  assert.match(await options.nth(1).textContent(), /^Run 1 · All missions/)
  assert.equal(await button('Progress').count(), 0)
  await select.selectOption('all')
  assert.deepEqual(await calls(), [['choose', 'all']])
  await show({ p: { id: 'harbor', missions: [] } })
  assert.equal(await select.count(), 0)
  assert.deepEqual(errors, [])
})
