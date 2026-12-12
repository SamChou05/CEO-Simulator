import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for preference sync checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {memo, useLayoutEffect} from 'react'
        import {useLocalText} from './src/localDrafts'
        import {defaults, useSettings} from './src/preferences'
        window.defaults = defaults
        const Composer = memo(function Composer() {
          return <output>{useLocalText('relay:send').text || 'enter'}</output>
        })
        import {SavedViews} from './src/SavedViews'
        const original = Storage.prototype.setItem
        window.writes = 0
        Storage.prototype.setItem = function (key, value) {
          if (key === 'relay:prefs') window.writes++
          return original.call(this, key, value)
        }
        // Let the second tab see storage changes before receiving their notifications.
        window.delayed = []
        window.addEventListener('storage', e => {
          if (window.hold && e.storageArea === localStorage) {
            e.stopImmediatePropagation()
            window.delayed.push(e)
          }
        })
        window.release = () => {
          window.hold = false
          for (const e of window.delayed.splice(0)) window.dispatchEvent(e)
        }
        const current = {query:'',filter:'All',selection:'all',agent:''}
        function App() {
          const ui = useSettings()
          useLayoutEffect(() => { window.ui = ui })
          return <><Composer/><SavedViews ui={ui} current={current} page="tasks" apply={()=>{}}/></>
        }
        createRoot(document.querySelector('main')).render(<App/>)
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
  })
  const context = await browser.newContext({ offline: true, colorScheme: 'light' })
  context.setDefaultTimeout(4000)
  const body = '<!doctype html><main></main><script>' + outputFiles[0].text + '</script>'
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
  return async (init) => {
    const page = await context.newPage()
    if (init) await page.addInitScript(init)
    await page.goto('http://127.0.0.1:49191/')
    await page.waitForFunction(() => window.ui !== undefined)
    return page
  }
}

test('a stale menu edit preserves newer project fields, saved views, send mode and a dirty form', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  const b = await tab()
  await b.evaluate(() => {
    window.hold = true
  })
  await b.getByRole('button', { name: 'Save view' }).click()
  const draft = b.getByLabel('View name')
  await draft.fill('Still editing')

  await a.evaluate(() =>
    window.ui.view('p', { label: 'Release', group: 'Client', color: 'Teal', pins: ['one'] }),
  )
  await a.getByRole('button', { name: 'Save view' }).click()
  await a.getByLabel('View name').fill('Open tasks')
  await a.getByRole('button', { name: 'Save', exact: true }).click()
  await a.evaluate(() => window.ui.update({ send: 'mod', density: 'compact' }))
  await b.waitForFunction(() => window.delayed.length > 0 && localStorage.getItem('relay:send') === 'mod')
  assert.equal(await b.evaluate(() => window.ui.prefs.send), 'enter')
  // ProjectTree issues sort and project changes in the same event handler.
  await b.evaluate(() => {
    window.ui.update({ sort: 'name' })
    window.ui.view('p', { collapsed: true, pins: ['two'] })
  })
  await b.waitForFunction(() => JSON.parse(localStorage.getItem('relay:prefs')).projectViews.p?.collapsed)
  const saved = await b.evaluate(() => {
    const { projectViews, density, sort, send, savedViews } = JSON.parse(localStorage.getItem('relay:prefs'))
    return { project: projectViews.p, density, sort, send, names: savedViews.map((view) => view.name) }
  })
  assert.deepEqual(saved, {
    project: { label: 'Release', group: 'Client', color: 'Teal', pins: ['one', 'two'], collapsed: true },
    density: 'compact',
    sort: 'name',
    send: 'mod',
    names: ['Open tasks'],
  })

  await b.evaluate(() => window.release())
  for (const page of [a, b]) {
    await page.waitForFunction(
      () => window.ui.prefs.projectViews.p?.collapsed && window.ui.prefs.send === 'mod',
    )
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:send')), 'mod')
  }
  assert.equal(await draft.inputValue(), 'Still editing')
  await b.getByRole('button', { name: 'Save', exact: true }).click()
  await a.getByRole('button', { name: 'Still editing', exact: true }).waitFor()
  assert.deepEqual(await a.evaluate(() => window.ui.prefs.savedViews.map((x) => x.name)), [
    'Open tasks',
    'Still editing',
  ])
})

test('mounting a tab, receiving settings or changing the OS theme never rewrites preferences', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  const initial = await a.evaluate(() => window.writes)
  await a.evaluate(() => window.ui.update({ theme: 'system' }))
  await a.waitForFunction(() => JSON.parse(localStorage.getItem('relay:prefs'))?.theme === 'system')
  const b = await tab()
  const mounted = await b.evaluate(() => window.writes)
  await b.emulateMedia({ colorScheme: 'dark' })
  await b.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  const themed = await b.evaluate(() => window.writes)
  assert.deepEqual({ initial, mounted, themed }, { initial: 0, mounted: 0, themed: 0 })
  await a.evaluate(() => window.ui.view('q', { pin: true }))
  await b.waitForFunction(() => window.ui.prefs.projectViews.q?.pin)
  assert.equal(await b.evaluate(() => window.writes), 0)
  await b.evaluate(() => {
    window.ui.view('q', { zoom: 2 })
    window.ui.view('q', { zoom: undefined })
  })
  assert.deepEqual(await b.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs')).projectViews.q), {
    pin: true,
  })
})

test('storage errors leave edits usable and the next save preserves newer remote preferences', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  await a.evaluate(() => window.ui.view('p', { group: 'Client', pins: ['one'] }))
  const b = await tab(() => {
    const { getItem, setItem } = Storage.prototype
    window.block = 'read'
    Storage.prototype.getItem = function (key) {
      if (window.block === 'read') throw new DOMException('Unavailable', 'SecurityError')
      return getItem.call(this, key)
    }
    Storage.prototype.setItem = function (key, value) {
      if (window.block) throw new DOMException('Full', 'QuotaExceededError')
      setItem.call(this, key, value)
    }
  })
  await b.waitForFunction(() => window.ui.unsaved)
  await b.evaluate(() => {
    window.ui.update({ send: 'mod' })
    window.ui.view('p', { label: 'Draft' })
  })
  await b.waitForFunction(() => window.ui.prefs.projectViews.p?.label === 'Draft')
  assert.equal(await b.locator('output').innerText(), 'mod')
  await b.evaluate(() => {
    window.block = 'write'
    window.ui.update({ theme: 'dark' })
  })
  await a.evaluate(() => window.ui.view('p', { color: 'Rose' }))
  await b.waitForFunction(() => window.ui.prefs.projectViews.p?.color === 'Rose')
  assert.ok(await b.evaluate(() => window.ui.unsaved))
  assert.equal(await a.evaluate(() => window.ui.prefs.projectViews.p.label), undefined)
  await b.evaluate(() => {
    window.block = ''
    window.ui.update({ labels: 'role' })
  })
  await b.waitForFunction(() => !window.ui.unsaved)
  await a.waitForFunction(() => window.ui.prefs.labels === 'role')
  const { projectViews, theme, send } = await a.evaluate(() => window.ui.prefs)
  assert.deepEqual(projectViews.p, { group: 'Client', pins: ['one'], color: 'Rose', label: 'Draft' })
  assert.equal(theme, 'dark')
  assert.equal(send, 'mod')
  assert.equal(await a.locator('output').innerText(), 'mod')
})

test('stale collection edits and workspace reset preserve unrelated entries and explicit clears', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  await a.evaluate(() => {
    window.ui.update({
      keys: { theme: 'mod+8' },
      savedViews: [{ id: 'old', name: 'Old' }],
      foldedGroups: ['one'],
    })
    window.ui.view('p', { color: 'Rose', zoom: 1.3 })
  })
  const b = await tab()
  await b.evaluate(() => {
    window.stale = window.ui
  })
  await a.evaluate(() => {
    window.ui.update({
      keys: { theme: 'mod+9' },
      savedViews: [{ id: 'new', name: 'New' }],
      foldedGroups: ['two'],
      feed: false,
      sidebar: false,
    })
    window.ui.view('p', { group: 'Client' })
  })
  await b.waitForFunction(() => window.ui.prefs.projectViews.p?.group === 'Client')
  await b.evaluate(() => {
    const { prefs, update, view } = window.stale
    update({
      keys: { ...prefs.keys, focus: 'mod+7' },
      savedViews: [...prefs.savedViews, { id: 'local', name: 'Local' }],
      foldedGroups: [...prefs.foldedGroups, 'three'],
    })
    view('p', { color: undefined, zoom: undefined })
  })
  await b.waitForFunction(() => window.ui.prefs.keys.focus === 'mod+7')
  const { keys, savedViews, projectViews, foldedGroups } = await b.evaluate(() =>
    JSON.parse(localStorage.getItem('relay:prefs')),
  )
  assert.deepEqual(keys, { theme: 'mod+9', focus: 'mod+7' })
  assert.deepEqual(
    savedViews.map((v) => v.id),
    ['new', 'local'],
  )
  assert.deepEqual(projectViews.p, { group: 'Client' })
  assert.deepEqual(foldedGroups, ['two', 'three'])
  await a.evaluate(() => window.ui.update({ theme: 'dark', send: 'mod', chatWidth: 600 }))
  await b.waitForFunction(() => window.ui.theme === 'dark')
  await b.evaluate(() => {
    const { prefs, update } = window.stale
    update({
      ...window.defaults,
      keys: prefs.keys,
      savedViews: prefs.savedViews,
      projectViews: prefs.projectViews,
      feed: prefs.feed,
      sidebar: prefs.sidebar,
      chatWidth: undefined,
      sidebarWidth: undefined,
    })
  })
  await a.waitForFunction(() => window.ui.theme === 'light')
  const reset = await a.evaluate(() => window.ui.prefs)
  assert.deepEqual(reset.keys, keys)
  assert.deepEqual(reset.savedViews, savedViews)
  assert.deepEqual(reset.projectViews, projectViews)
  assert.deepEqual(
    [reset.feed, reset.sidebar, reset.chatWidth, reset.send],
    [false, false, undefined, 'enter'],
  )
  await b.evaluate(() => window.ui.update({ keys: {} }))
  await a.waitForFunction(() => !Object.keys(window.ui.prefs.keys).length)
  await a.evaluate(() => localStorage.clear())
  await b.waitForFunction(() => !window.ui.prefs.projectViews.p)
  assert.equal(await b.evaluate(() => localStorage.getItem('relay:prefs')), null)
})

test('a remote reset releases a temporary send-mode override in the mounted chat', async (t) => {
  const tab = await fixture(t)
  if (!tab) return
  const a = await tab()
  const b = await tab()
  await b.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'relay:send') throw new DOMException('Storage unavailable', 'QuotaExceededError')
      original.call(this, key, value)
    }
    window.restore = () => {
      Storage.prototype.setItem = original
    }
    window.ui.update({ send: 'mod' })
  })
  await b.waitForFunction(() => window.ui.unsaved)
  await a.waitForFunction(() => window.ui.prefs.send === 'mod')
  await b.evaluate(() => window.restore())
  await a.evaluate(() => localStorage.clear())
  await b.waitForFunction(() => window.ui.prefs.send === 'enter' && !window.ui.unsaved)
  assert.equal(await b.locator('output').innerText(), 'enter')
})
