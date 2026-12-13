import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

async function workspace(t) {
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
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {defaults} from './src/preferences'
        import {Work} from './src/Work'
        const root = createRoot(document.querySelector('main'))
        window.calls = []
        const go = (panel, p) => window.calls.push([p.id, panel])
        window.show = (projects, view = 'messages') => flushSync(() => root.render(
          <Work key={view} page={view} p={projects[0]} projects={projects} ui={{prefs:defaults}} history={{}} go={go}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent('<!doctype html><div class="app"><main></main></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('Messages keeps exact project and receipt identity across matching names, filters and reorder', async (t) => {
  const page = await workspace(t)
  if (!page) return
  const p = makeProject('Atlas', '/fixture', 'main')
  p.workers = ['one-abcdef', 'two-123456', 'other'].map((id, skin) => ({
    id,
    skin,
    name: skin === 2 ? 'Ivy' : 'Kai',
    role: 'Engineer',
    chat: [],
  }))
  const [a, b, other] = p.workers
  const note = (id, from, to, extra = {}) => ({
    id,
    from,
    to,
    at: 1000,
    kind: 'message',
    text: id,
    state: 'sent',
    createdByUser: false,
    ...extra,
  })
  p.messages = [
    note('first', a.id, b.id, { defer: true }),
    note('second', b.id, other.id),
    note('orphan', 'gone', other.id),
    note('lost', undefined, other.id),
    note('user', undefined, b.id, { createdByUser: true }),
    note('legacy', undefined, 'gone', { createdByUser: undefined }),
  ]
  const q = makeProject('Garden', '/other', 'main')
  q.workers = [a, other]
  q.messages = [note('first', a.id, other.id, { text: 'Elsewhere' })]
  const show = () => page.evaluate((ps) => window.show(ps), [p, q])
  const rows = page.locator('.records .record')
  const labels = () =>
    rows
      .locator('strong')
      .evaluateAll((nodes) => nodes.map((node) => node.innerText.replace(/\s+/g, ' ').trim()))
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const search = page.getByRole('searchbox')
  const picker = page.getByRole('combobox', { name: 'Filter by agent' })
  await show()
  const pair = 'Kai · abcdef Kai · 123456'
  assert.deepEqual(await labels(), [
    pair,
    'Kai · 123456 Ivy',
    'Unavailable sender Ivy',
    'Unavailable sender Ivy',
    'You Kai · 123456',
    'You Unavailable recipient',
    'Kai Ivy',
  ])
  assert.match(await rows.first().locator('.receipt').getAttribute('title'), /Kai · 123456/)
  assert.deepEqual(await rows.locator('.user-badge').allTextContents(), ['?', '?', 'Y', 'Y'])
  await search.fill('ABCDEF')
  assert.deepEqual(await labels(), [pair])
  await page.getByRole('button', { name: /Kai · abcdef to Kai · 123456/ }).focus()
  p.workers.reverse()
  p.messages.reverse()
  await show()
  await page.keyboard.press('Enter')
  assert.deepEqual(await calls(), [[p.id, { kind: 'message', id: 'first' }]])
  await search.fill('Kai')
  assert.equal(await rows.count(), 4)
  await search.fill('You')
  assert.equal(await rows.count(), 2)
  await search.fill('')
  await picker.selectOption({ label: 'Atlas · Kai · abcdef' })
  assert.deepEqual(await labels(), [pair])
  await picker.selectOption('')
  await search.fill('123456')
  assert.equal(await rows.count(), 3)
  await page.setViewportSize({ width: 320, height: 650 })
  a.name = b.name = 'Migration reviewer'
  b.archived = true
  await show()
  await page.evaluate(() => document.fonts.ready)
  assert.ok((await labels()).includes('Migration reviewer · abcdef Migration reviewer · 123456'))
  assert.ok(
    await rows.evaluateAll((nodes) =>
      nodes.every((el) => [el, el.querySelector('strong')].every((n) => n.scrollWidth <= n.clientWidth + 1)),
    ),
  )
  await search.fill('Elsewhere')
  await rows.first().click()
  assert.deepEqual(await calls(), [[q.id, { kind: 'message', id: 'first' }]])
  await search.fill('first')
  p.workers.push({ ...a, name: 'Conflicting record' })
  await show()
  assert.deepEqual(await labels(), ['Unavailable sender Migration reviewer · 123456'])
})

test('Inbox, Tasks and Activity keep same-name owners distinct across projects and roster changes', async (t) => {
  const page = await workspace(t)
  if (!page) return
  const p = makeProject('API', '/api', 'main')
  const worker = { name: 'Alex', role: 'Developer', skin: 1, chat: [] }
  p.workers = [
    { ...worker, id: 'asker' },
    { ...worker, id: 'expert', name: 'Pip' },
    { ...worker, id: 'other' },
    { ...worker, id: 'second', name: 'Pip', queuePaused: true },
  ]
  p.tasks = [
    { id: 'build', title: 'Build route', worker: 'asker', status: 'waiting', at: 1, deps: [] },
    { id: 'check', title: 'Test route', worker: 'other', status: 'waiting', at: 1, deps: [] },
  ]
  const question = { kind: 'question', at: 2, text: 'Which endpoint?' }
  p.messages = [
    { ...question, id: 'q', task: 'build', from: 'asker', to: 'expert', state: 'received', receivedAt: 3 },
    { ...question, id: 'held', task: 'check', from: 'other', to: 'second', state: 'sent' },
  ]
  p.issues = [
    {
      id: 'issue',
      title: question.text,
      kind: 'question',
      worker: 'asker',
      task: 'build',
      peerQuestion: true,
      message: 'q',
      at: 4,
    },
  ]
  p.events = p.tasks.map(({ id, worker, title }) => ({
    id,
    worker,
    text: title,
    at: 1,
    kind: 'task',
    ref: id,
  }))
  const q = makeProject('Web', '/web', 'main')
  q.workers = [p.workers[0]]
  q.tasks = [p.tasks[0]]
  q.events = [p.events[0]]
  q.issues = [{ id: 'issue', title: 'Web review', worker: 'asker', kind: 'question', at: 5 }]
  const picker = page.getByRole('combobox', { name: 'Filter by agent' })
  const chosen = 'API · Alex · asker'
  await page.setViewportSize({ width: 320, height: 650 })
  for (const view of ['inbox', 'tasks', 'activity']) {
    const show = () => page.evaluate(([projects, view]) => window.show(projects, view), [[p, q], view])
    await show()
    const rows = page.locator('.records .record, .records .event-row')
    assert.deepEqual((await picker.locator('option').allTextContents()).sort(), [
      'API · Alex · asker',
      'API · Alex · other',
      'API · Pip · expert',
      'API · Pip · second',
      'All agents',
      'Web · Alex',
    ])
    await picker.selectOption({ label: chosen })
    p.workers.reverse()
    await show()
    assert.deepEqual(JSON.parse(await picker.inputValue()), [p.id, 'asker'])
    assert.equal(await picker.locator('option:checked').textContent(), chosen)
    assert.equal(await picker.getAttribute('title'), chosen)
    // The 320px toolbar must leave room for the distinguishing suffix.
    assert.ok(
      await picker.evaluate((el) => {
        const natural = el.cloneNode(true)
        natural.style.cssText = 'position:absolute; max-width:none; width:max-content; visibility:hidden'
        el.after(natural)
        const fits = natural.clientWidth <= el.clientWidth + 1
        natural.remove()
        return fits
      }),
    )
    await picker.selectOption('')
    await picker.selectOption({ label: chosen })
    assert.equal(await rows.count(), 1)
    assert.match(
      await rows.innerText(),
      view === 'inbox' ? /Alex · asker asked Pip · expert/ : /Alex · asker/,
    )
    assert.ok(await page.locator('.work').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await rows.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
      [p.id, view === 'inbox' ? { kind: 'issue', id: 'issue' } : { kind: 'task', id: 'build' }],
    ])
    await picker.selectOption({ label: 'Web · Alex' })
    assert.equal(await rows.count(), 1)
    assert.match(await rows.innerText(), /Web/)
  }
  p.workers.find((w) => w.id === 'other').archived = true
  await page.evaluate((p) => window.show([p], 'activity'), p)
  await picker.selectOption({ label: 'Alex · other · Archived' })
  assert.match(await page.locator('.event-row').innerText(), /Alex · other/)
  p.workers.push({ ...worker, id: 'other' })
  await page.evaluate((p) => window.show([p], 'activity'), p)
  assert.equal(await picker.locator('option:checked').textContent(), 'Missing agent')
  assert.equal(await page.locator('.event-row').count(), 0)
})
