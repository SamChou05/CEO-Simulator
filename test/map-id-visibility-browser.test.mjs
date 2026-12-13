import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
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
        import {missionScope} from './src/missions/scope'
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, accounts]) => flushSync(() => root.render(
          <TeamMap p={p} scope={missionScope(p,p.focused)} accounts={accounts} motion={false} open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const page = await browser.newPage({
    offline: true,
    reducedMotion: 'reduce',
    viewport: { width: 320, height: 740 },
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (...args) =>
    page.evaluate(async (args) => {
      window.show(args)
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, args)
  return { page, show }
}

test('Map cards keep duplicate IDs visible even when long names and both ID ends coincide', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = makeProject('Cards', '/fixture', 'main')
  const name = 'Application infrastructure reviewer'
  const ids = ['east', 'west', 'north'].map((part) => 'worker-production-' + part + '-same-123456')
  ids.push('unique-654321')
  p.workers = Array.from({ length: 24 }, (_, i) => ({
    id: ids[i] ?? 'agent-' + i,
    name: ids[i] ? name : i === 4 ? name + ' · 654321' : 'Agent ' + i,
    lead: !i,
    role: 'Reviewer',
    skin: i % 6,
    chat: [],
  }))
  p.tasks = p.workers.map((w, i) => ({
    id: 'task-' + i,
    title: 'Review changes',
    deps: [],
    worker: w.id,
    status: 'queued',
  }))
  const label = (id) => name + ' · ' + id
  const focus = (id) => page.getByRole('button', { name: 'Focus ' + label(id), exact: true })
  const accounts = [
    { id: 'default', name: 'Default', online: true, signedIn: true },
    { id: 'studio', name: 'Studio', online: true, signedIn: true },
  ]
  const check = async () => {
    await show(p, accounts)
    const parts = []
    for (const id of ids) {
      const button = focus(id)
      const tag = button.locator('.map-card-id')
      assert.equal(await tag.count(), 1)
      const text = await tag.innerText()
      assert.ok(text.length > 0 && id.includes(text))
      parts.push(text)
      assert.ok(
        await tag.evaluate((el) => {
          const card = el.closest('.map-card-focus')
          const row = el.parentElement
          const rect = el.getBoundingClientRect()
          const bounds = row.getBoundingClientRect()
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            el.scrollWidth <= el.clientWidth &&
            rect.left >= bounds.left &&
            rect.right <= bounds.right + 1 &&
            card.scrollWidth <= card.clientWidth &&
            card.scrollHeight <= card.clientHeight &&
            card.querySelector('.map-card-task').getBoundingClientRect().bottom <= rect.top &&
            card.querySelector('.map-card-state').getBoundingClientRect().top >= rect.bottom
          )
        }),
        id,
      )
      assert.equal(await button.locator('.map-card-task').innerText(), 'Review changes')
      const state = button.locator('.map-card-state')
      const stage = p.focused ? '\nStage ' + (ids.indexOf(id) + 1) : ''
      assert.equal(await state.innerText(), 'Queued' + stage)
      if (stage) assert.ok(await state.locator('b').evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
    assert.equal(new Set(parts).size, ids.length)
    assert.equal(parts.at(-1), '654321')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    return parts
  }
  const parts = await check()
  const literal = page.getByRole('button', { name: 'Focus ' + name + ' · 654321', exact: true })
  assert.equal(await literal.locator('.map-card-id').count(), 0)
  assert.equal(await literal.locator('strong').innerText(), name + ' · 654321')
  await focus(ids[1]).press('Enter')
  assert.equal(await focus(ids[1]).getAttribute('aria-pressed'), 'true')
  await page
    .getByRole('button', { name: 'Open ' + label(ids[1]) + ' conversation', exact: true })
    .press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: ids[1] }])
  p.workers.reverse()
  assert.deepEqual(await check(), parts)
  p.focused = 'review'
  p.missions = [{ id: p.focused, goal: 'Review', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  await page.setViewportSize({ width: 700, height: 780 })
  assert.deepEqual(await check(), parts)
  // Some legacy IDs have no unique compact part. Keep the fallback stable on reorder.
  const peers = ['abc-ABCDEF', 'ABC-ABCDEF'].map((id) => ({ ...p.workers[0], name: 'Sam', id }))
  const fallback = async (workers) => {
    await show({ ...p, focused: undefined, workers })
    return page.locator('.map-card-id').allInnerTexts()
  }
  assert.deepEqual(await fallback(peers), ['#2', '#1'])
  assert.deepEqual(await fallback(peers.reverse()), ['#1', '#2'])
  await show({ ...p, demo: true })
  assert.equal(await page.locator('.map-card-id').count(), 0)
})
