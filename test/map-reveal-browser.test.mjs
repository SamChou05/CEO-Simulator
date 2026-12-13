import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function inspector(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the map receipt jump')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import {MapInspector} from './src/office/MapInspector'
        import {connections} from './src/office/connections'
        import {missionScope} from './src/missions/scope'
        import './src/style.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('#root'))
        window.opened=[]
        window.show=({p,jump,scoped,obsolete})=>{
          const scope=scoped ? missionScope(p,'run') : undefined
          const pairs=connections(p,[],scope)
          const pair=pairs.find(pair=>pair.key==='["A","B"]')
          if(obsolete) p=structuredClone(p)
          flushSync(()=>root.render(<MapInspector p={p} workers={p.workers} pairs={pairs} pair={pair}
            scope={scope} revealMessage={jump} open={panel=>window.opened.push(panel)} />))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent('<div id="root" style="width:100%;height:225px"></div>')
  const source = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: source('.css') })
  await page.addScriptTag({ content: source('.js') })
  return page
}

function fixture(count) {
  const messages = Array.from({ length: count }, (_, i) => ({
    id: 'm' + i,
    from: 'B',
    to: 'A',
    state: 'acted',
    kind: 'handoff',
    at: i + 5,
    task: 'task',
    text: i < 2 ? 'Same wording' : 'Receipt ' + i,
  }))
  messages.push(
    {
      id: 'q',
      from: 'A',
      to: 'B',
      state: 'acted',
      kind: 'question',
      at: 1,
      text: 'Old question',
      task: 'task',
    },
    { id: 'r', from: 'B', to: 'A', state: 'sent', kind: 'message', replyTo: 'q', at: 2, text: 'Live reply' },
    {
      id: 'live',
      from: 'A',
      to: 'B',
      state: 'received',
      kind: 'message',
      at: 3,
      text: 'Live message',
      task: 'task',
    },
  )
  return {
    id: 'project',
    workers: ['A', 'B', 'C'].map((id, skin) => ({ id, name: 'Alex', role: 'Review', skin, chat: [] })),
    tasks: [{ id: 'task', status: 'completed', at: 1, worker: 'B', title: 'Release', deps: [] }],
    missions: [{ id: 'run', goal: 'Publish', steps: [{ task: 'task' }] }],
    issues: [],
    messages,
  }
}

test('320px map jump reveals exactly one deep receipt alongside live routes and keeps explicit paging focus', async (t) => {
  const page = await inspector(t)
  if (!page) return
  const p = fixture(1000)
  const show = (jump) => page.evaluate((data) => window.show(data), { p, jump, scoped: true })
  await show('m0')
  const rows = page.locator('.mi-row')
  const selected = page.locator('.mi-row[aria-current="true"]')
  assert.equal(await rows.count(), 44)
  assert.equal(await selected.count(), 1)
  assert.equal(await selected.locator('.mi-snippet').innerText(), 'Same wording')
  assert.ok(
    await selected.evaluate((row) => {
      const scroller = row.closest('.mi-scroll')
      const rect = row.getBoundingClientRect(),
        bounds = scroller.getBoundingClientRect()
      return (
        document.activeElement === row &&
        rect.top < bounds.bottom &&
        rect.bottom > bounds.top &&
        scroller.scrollTop > 0 &&
        scroller.scrollWidth <= scroller.clientWidth + 1
      )
    }),
  )
  for (const text of ['Old question', 'Live reply', 'Live message'])
    assert.equal(await rows.filter({ hasText: text }).count(), 1)
  await page.keyboard.press('Enter')
  const more = page.getByRole('button', { name: /Show more receipts/ })
  await more.press('Enter')
  assert.equal(await rows.count(), 84)
  const focused = () => page.locator('.mi-row:focus .mi-snippet').innerText()
  assert.equal(await focused(), 'Receipt 959')
  p.messages[0].actedAt = 3000
  await show('m0')
  assert.equal(await focused(), 'Receipt 959')
  assert.equal(await selected.count(), 1)
  await show('m1')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', id: 'm0' },
    { kind: 'message', id: 'm1' },
  ])
})

test('stale, missing, ambiguous and out-of-scope jumps never select a neighboring receipt', async (t) => {
  const page = await inspector(t)
  if (!page) return
  const show = (p, options = {}) => page.evaluate((data) => window.show(data), { p, jump: 'm0', ...options })
  const selected = page.locator('.mi-row[aria-current]')
  for (const change of [
    (p) => p.messages.shift(),
    (p) => p.messages.push({ ...p.messages[0], from: 'C' }),
    (p) => p.workers.push({ ...p.workers[0], archived: true }),
    (p) => (p.activityStale = true),
    (p) => (p.messages[0].dismissed = true),
    (p) => (p.messages[0].from = 'C'),
    (p) => p.messages[0].at++,
    (p) => Object.assign(p.messages[0], { from: 'A', to: 'B' }),
    (p) => (p.messages[0].task = 'other'),
  ]) {
    const p = fixture(80)
    await show(p, { jump: undefined, scoped: true })
    await show(p, { scoped: true })
    assert.equal(await selected.count(), 1)
    await page.keyboard.down('Space')
    change(p)
    await show(p, { scoped: true })
    await page.keyboard.up('Space')
    assert.equal(await selected.count(), 0, String(change))
    assert.equal(await page.locator('.mi-row:focus').count(), 0)
  }
  // Even a visible button must lose a held activation when its identity
  // goes stale. Dropping a deep row alone would not test this case.
  const live = fixture(80)
  await show(live, { jump: 'live' })
  assert.equal(await selected.count(), 1)
  assert.equal(await selected.getAttribute('data-receipt'), 'received')
  Object.assign(live.messages.at(-1), { state: 'acted', actedAt: 2000 })
  await show(live, { jump: 'live' })
  assert.equal(await selected.getAttribute('data-receipt'), 'acted')
  await selected.focus()
  await page.keyboard.down('Space')
  live.activityStale = true
  await show(live, { jump: 'live' })
  await page.keyboard.up('Space')
  assert.equal(await selected.count(), 0)
  await show(fixture(80), { obsolete: true })
  assert.equal(await selected.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})
