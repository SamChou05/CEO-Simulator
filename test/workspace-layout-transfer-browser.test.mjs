// Offline Chromium, bundled from source. The file stays inside the test browser and its temporary download folder.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:workspace-layouts:v1'
const stored = (page, id = key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), id)
const write = (page, rows, notify = true) =>
  page.evaluate(
    ({ key, rows, notify }) => {
      const newValue = JSON.stringify(rows)
      localStorage.setItem(key, newValue)
      if (notify) window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
    },
    { key, rows, notify },
  )

async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button } = app
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  const region = page.getByRole('region', { name: 'Saved layouts' })
  const name = region.getByLabel('Layout name', { exact: true })
  await name.fill('Planning')
  await name.press('Enter')
  const start = button('Export layout Planning')
  await start.waitFor()
  const download = async () => {
    const pending = page.waitForEvent('download')
    await button('Download JSON').click()
    const file = await pending
    assert.equal(file.suggestedFilename(), 'relay-layout-v1.json')
    return await readFile(await file.path(), 'utf8')
  }
  const choose = async (text) => {
    const pending = page.waitForEvent('filechooser')
    await button('Import layout').click()
    const picker = await pending
    await picker.setFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  }
  return { ...app, name, region, start, download, choose }
}

test('review a portable layout, keep both names and preserve the local board until a separate restore', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, actions, errors, name, region, download, choose } = app
  const [source] = await stored(page)
  const board = source.map.key
  const positions = [{ id: 'a', x: 0.55, y: 0.2 }]
  await page.evaluate(
    ({ board, positions }) => {
      localStorage.setItem(board + ':positions', JSON.stringify(positions))
      localStorage.setItem(board + ':zoom', '90')
    },
    { board, positions },
  )
  source.id = 'private-layout'
  source.name = '/Users/private/work'
  source.map.key = 'private-mission'
  source.map.positions = [{ id: 'private-worker', x: 0.1, y: 0.1 }]
  source.map.view = {
    layer: 'Messages',
    filter: 'Questions',
    group: { ids: ['private-worker'], zoom: 80 },
    message: 'private-chat',
  }
  source.map.zoom = 125
  source.map.look = {
    ...source.map.look,
    tone: 'mint',
    extra: 'private-account',
    account: true,
    checkout: true,
  }
  source.prefs = {
    ...source.prefs,
    chatSide: 'left',
    customAccent: '#234567',
    projectViews: { private: true },
    uiMode: 'simple',
  }
  source.terminal = { dock: true, height: 340 }
  source.files = {
    side: 'left',
    width: 352,
    frame: { x: 25, y: 14, width: 460, height: 540, floating: true },
  }
  source.builder = { tone: 'sand', grid: 'lines', agents: true, avatars: true, tinted: false, curved: false }
  source.notes = 'private-note'
  await write(page, [source])
  await name.fill('Unfinished')
  const exporting = button('Export layout ' + source.name)
  await exporting.click()
  const fileName = region.getByLabel('Name in file')
  assert.equal(await fileName.inputValue(), 'Map layout')
  await fileName.fill('private@example.org')
  assert.ok(await button('Download JSON').isDisabled())
  await fileName.fill('  Planning  ')
  const raw = await download()
  assert.doesNotMatch(
    raw,
    /private|Users|account|checkout|message":|positions|group|"(?:id|key|ids)"|projectViews/i,
  )
  const { layout } = JSON.parse(raw)
  assert.equal(layout.name, 'Planning')
  assert.deepEqual(layout.map.view, { layer: 'Messages', filter: 'Questions' })
  assert.equal(layout.map.zoom, 125)
  assert.deepEqual(layout.terminal, source.terminal)
  assert.deepEqual(layout.files, source.files)
  assert.equal(layout.prefs.customAccent, '#234567')
  assert.equal(layout.prefs.uiMode, 'simple')
  assert.deepEqual(layout.builder, source.builder)
  assert.deepEqual(await stored(page), [source])
  source.name = 'pLANNing'
  await write(page, [source])
  await choose(raw)
  const preview = region.getByRole('form', { name: 'Import preview' })
  const title = preview.getByLabel('Save as')
  assert.equal(await title.inputValue(), 'Planning 2')
  await preview.getByText(/Both layouts will be kept/).waitFor()
  assert.match(await preview.innerText(), /Questions/)
  assert.match(await preview.innerText(), /Floating Files/)
  await title.fill(' PLANNING ')
  assert.ok(await button('Add layout').isDisabled())
  await title.press('Escape')
  assert.equal(await name.inputValue(), 'Unfinished')
  assert.deepEqual(await stored(page), [source])
  await page.setViewportSize({ width: 320, height: 600 })
  await choose(raw)
  await preview.waitFor()
  assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Add layout').click()
  const restore = button('Restore layout Planning 2')
  await restore.waitFor()
  const [added, original] = await stored(page)
  assert.deepEqual(original, source)
  assert.notEqual(added.id, source.id)
  assert.equal(added.map.key, board)
  assert.equal(added.map.positions, undefined)
  assert.deepEqual(added.map.view, layout.map.view)
  assert.equal(await name.inputValue(), 'Unfinished')
  assert.equal(await stored(page, board + ':zoom'), 90)
  assert.equal(await stored(page, 'relay:terminal-dock:v1'), null)
  await page.evaluate(
    (look) =>
      localStorage.setItem(
        'relay:map-appearance:v1',
        JSON.stringify({ ...look, account: false, checkout: false }),
      ),
    layout.map.look,
  )
  assert.equal(await stored(page, 'relay:builder:look:v1'), null)
  await restore.click()
  await page.locator('html[data-ui-mode=simple]').waitFor()
  assert.deepEqual(await stored(page, 'relay:builder:look:v1'), source.builder)
  assert.equal(await stored(page, board + ':zoom'), 125)
  assert.deepEqual(await stored(page, board + ':positions'), positions)
  assert.deepEqual(await stored(page, 'relay:map-appearance:v1'), {
    ...layout.map.look,
    account: false,
    checkout: false,
  })
  assert.deepEqual(await stored(page, 'relay:terminal-dock:v1'), source.terminal)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('refuse malformed, oversized and extended files and protect layouts changed during review', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, start, download, choose, region, actions, errors } = app
  await start.click()
  const raw = await download()
  const data = JSON.parse(raw)
  const { layout } = data
  const withFields = (patch) => JSON.stringify({ ...data, layout: { ...layout, ...patch } })
  const [source] = await stored(page)
  for (const [bad, reason] of [
    ['{', /Could not read/],
    [' '.repeat(16385), /16 KiB/],
    [raw.replace('"version": 1', '"version": 2'), /version 1/],
    [raw.replace('"version": 1', '"version": 2, "version": 1'), /Duplicate JSON/],
    [withFields({ id: 'another' }), /unsupported fields/],
    [withFields({ builder: { private: 'notes' } }), /unsupported fields/],
    [
      withFields({ map: { ...layout.map, view: { layer: 'Messages', group: { ids: ['a'], zoom: 90 } } } }),
      /unsupported fields/,
    ],
    [withFields({ prefs: { ...layout.prefs, chatWidth: 10000 } }), /invalid settings/],
    [
      withFields({ map: { ...layout.map, look: { ...layout.map.look, account: true } } }),
      /unsupported fields/,
    ],
    [withFields({ files: { side: 'left', width: 320, path: '/private' } }), /unsupported fields/],
    [withFields({ name: 'ab\u202ec' }), /plain name/],
  ]) {
    await choose(bad)
    await region.getByRole('alert').filter({ hasText: reason }).waitFor()
    assert.equal(await button('Add layout').count(), 0)
    assert.deepEqual(await stored(page), [source])
  }
  await choose(raw)
  const title = region.getByLabel('Save as')
  await title.fill('Available')
  const other = { ...source, id: 'second', name: 'available' }
  await write(page, [other, source])
  assert.ok(await button('Add layout').isDisabled())
  await title.fill('Another')
  await write(page, [other], false)
  await button('Add layout').click()
  await region.getByText(/Saved layouts changed/).waitFor()
  assert.deepEqual(await stored(page), [other])
  await title.press('Escape')
  await write(page, [source])
  await start.click()
  await write(page, [other])
  await region.getByText(/Saved layouts changed/).waitFor()
  assert.ok(await button('Download JSON').isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('import into an empty library, keep unknown rows and report temporary saves', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, start, download, choose, region, actions, errors } = app
  await start.click()
  const data = JSON.parse(await download())
  data.layout.page = 'office'
  delete data.layout.map
  data.layout.name = 'Q'.repeat(58) + '🌱'
  const raw = JSON.stringify(data)
  await write(page, [])
  await choose(raw)
  const title = region.getByLabel('Save as')
  assert.equal(await title.inputValue(), data.layout.name)
  await title.press('Enter')
  const [added] = await stored(page)
  assert.equal(added.page, 'office')
  assert.equal(added.map, undefined)
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'map')
  const unknown = { id: 'later', page: 'future' }
  await write(page, [added, unknown])
  await choose(raw)
  assert.equal(await title.inputValue(), 'Q'.repeat(58) + ' 2')
  await title.fill('Another view')
  await button('Add layout').click()
  const persisted = await stored(page)
  assert.deepEqual(persisted.slice(1), [added, unknown])
  await choose(raw)
  await title.fill('Temporary')
  await page.evaluate((key) => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (k === key) throw new DOMException('Full', 'QuotaExceededError')
      return save.call(this, k, v)
    }
  }, key)
  await button('Add layout').click()
  await region.getByText('Changes to saved layouts are temporary in this tab.').waitFor()
  await button('Restore layout Temporary').waitFor()
  assert.deepEqual(await stored(page), persisted)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
