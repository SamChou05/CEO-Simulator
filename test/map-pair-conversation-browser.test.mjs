import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

test('Map conversation preserves direction and scoped receipts across paging and new arrivals', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {TeamMap} from './src/office/TeamMap'
        import {missionScope} from './src/missions/scope'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, request]) => flushSync(() => root.render(
          <TeamMap p={p} scope={missionScope(p, 'ship')} request={request} motion={false}
            open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 760 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent(
    '<!doctype html><body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const p = makeProject('Shipment', '/fixture', 'main')
  p.workers = ['Rio', 'Echo'].map((id, skin) => ({ id, name: id, role: 'Developer', skin, chat: [] }))
  p.tasks = p.workers.map((w) => ({
    id: 'task-' + w.id,
    worker: w.id,
    title: 'Check manifest',
    status: 'completed',
    at: 1,
    deps: [],
  }))
  p.missions = [{ id: 'ship', at: 1, goal: 'Ship', steps: p.tasks.map((t) => ({ task: t.id })) }]
  const note = (at, text, extra = {}) => ({
    id: 'm' + at,
    at,
    text,
    from: 'Rio',
    to: 'Echo',
    task: 'task-Rio',
    kind: 'message',
    state: 'acted',
    ...extra,
  })
  const reply = { from: 'Echo', to: 'Rio', task: 'task-Echo' }
  p.messages = [
    note(6007, 'Other work', { task: undefined }),
    note(6006, 'Question for you', { kind: 'question', state: 'received' }),
    note(6005, 'Keep an eye on inventory', {
      completionRule: 'rule',
      fromAccount: 'default',
      toAccount: 'default',
      state: 'sent',
      defer: true,
    }),
    note(6004, 'Same text', { ...reply, createdByUser: true }),
    note(6003, 'Same text', { kind: 'handoff', actedAt: 10000 }),
    ...Array.from({ length: 5000 }, (_, i) => note(5002 - i, 'Note ' + i)),
  ]
  const show = (request) => page.evaluate((args) => window.show(args), [p, request])
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const openChat = button('View conversation')
  const history = page.getByRole('region', { name: 'Conversation history' })
  const rows = history.locator('.pair-entry')
  const edge = page.locator('.team-map-link')
  await show()
  await edge.press('Enter')
  assert.match(await page.locator(':focus').innerText(), /Question for you/)
  await openChat.click()
  await history.waitFor()
  assert.equal(await rows.count(), 40)
  assert.deepEqual((await rows.locator('.pair-text').allInnerTexts()).slice(-4), [
    'Same text',
    'Same text',
    'Keep an eye on inventory',
    'Question for you',
  ])
  assert.equal(await history.getByText('Other work').count(), 0)
  assert.match(await rows.nth(36).innerText(), /Rio → Echo/)
  assert.match(await rows.nth(37).innerText(), /You for Echo → Rio/)
  assert.match(await rows.nth(38).innerText(), /Automatic update.*Next assignment/)
  assert.match(await rows.last().innerText(), /Reply pending/)
  await rows.nth(36).press('Enter')
  await rows.nth(37).click()
  await button('Write on behalf of Rio to Echo').press('Space')
  await button('Write on behalf of Echo to Rio').click()
  assert.deepEqual(await opened(), [
    { kind: 'message', id: 'm6003' },
    { kind: 'message', id: 'm6004' },
    { kind: 'message', worker: 'Rio', source: 'Echo' },
    { kind: 'message', worker: 'Echo', source: 'Rio' },
  ])
  await history.getByRole('button', { name: /Earlier messages/ }).press('Enter')
  assert.equal(await page.locator(':focus .pair-text').innerText(), 'Note 36')
  p.messages.unshift(...Array.from({ length: 58 }, (_, i) => note(7000 - i, 'New ' + i)))
  await show()
  assert.equal(await rows.count(), 40)
  assert.equal(await page.locator(':focus .pair-text').innerText(), 'Note 36')
  await page.keyboard.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm4966' }])
  await page.setViewportSize({ width: 320, height: 640 })
  await button('Jump to latest').press('Enter')
  assert.equal(await page.locator(':focus .pair-text').innerText(), 'New 0')
  p.workers.reverse()
  for (const worker of p.workers) worker.name = 'Same long display name'
  await show()
  assert.equal(await rows.last().getAttribute('data-side'), 'left')
  assert.deepEqual(await page.locator('.pair-write .map-card-id').allTextContents(), ['Rio', 'Echo'])
  assert.ok(
    await page
      .locator('.pair-heading,.pair-history,.pair-write')
      .evaluateAll((list) =>
        list.every(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
        ),
      ),
  )
  await button('Back to links').click()
  assert.ok(await openChat.evaluate((el) => el === document.activeElement))
  await openChat.press('Enter')
  await show({
    project: p.id,
    demo: false,
    frame: 'fresh',
    from: 'Rio',
    to: 'Echo',
    id: 'm6003',
    at: 6003,
    kind: 'handoff',
  })
  await history.waitFor({ state: 'hidden' })
  await page.locator('.mi-row[aria-current]:focus').waitFor()
  await page.keyboard.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm6003' }])
})
