import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid/'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const dialog = (page) => page.getByRole('dialog', { name: 'Layouts' })
const input = (page) => dialog(page).getByRole('textbox', { name: 'Layout name' })
const save = async (page, name) => {
  await input(page).fill(name)
  await click(page, 'Save layout')
  await button(page, 'Restore ' + name).waitFor()
}
const open = async (page) => {
  await click(page, 'Layouts')
  await dialog(page).waitFor()
}
const state = (page) => page.evaluate(() => window.layout)
const restore = async (page, name) => {
  await click(page, 'Restore ' + name)
  await dialog(page).waitFor({ state: 'detached' })
}

const { outputFiles } = await build({
  bundle: true,
  write: false,
  format: 'iife',
  outdir: 'memory',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    loader: 'tsx',
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      import {createRoot} from 'react-dom/client'
      import Arrangements from './src/panes/Arrangements'
      import PaneFrame from './src/panes/PaneFrame'
      import {applyCommand,loadLayout,saveLayout} from './src/panes/layout'
      import {loadContents,saveContent} from './src/panes/contents'
      const root = createRoot(document.querySelector('#root'))
      function show(layout){
        window.layout = layout
        const restore = async next => show(await saveLayout(layout,next))
        window.change = command => restore(applyCommand(layout,command))
        root.render(<PaneFrame layout={layout} dispatch={window.change} render={tab => <p>{tab.title}</p>}
          utilities={<Arrangements layout={layout} restore={restore}/>}/>)
      }
      window.mount = async space => show(await loadLayout(space))
      window.read = () => loadContents('today')
      window.write = (tab,text,revision=0) => saveContent('today',{tab,text,revision,url:'',messages:[]})
      window.records = async (add=[]) => {
        const db = await new Promise(resolve=>{
          const request=indexedDB.open('relay-pane-arrangements',1)
          request.onsuccess=()=>resolve(request.result)
        })
        try{
          return await new Promise((resolve,reject)=>{
            const tx=db.transaction('snapshots','readwrite')
            const store=tx.objectStore('snapshots')
            for (const value of add) store.add(value,[layout.space,layout.current,crypto.randomUUID()])
            const keys=store.getAllKeys()
            const values=store.getAll()
            tx.oncomplete=()=>resolve(values.result.map((raw,i)=>({key:keys.result[i],raw})))
            tx.onabort=()=>reject(tx.error)
          })
        } finally {db.close()}
      }
      window.mount('today')
    `,
  },
})

async function harness(t, context) {
  const errors = []
  context.on('weberror', (event) => errors.push(event.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div>',
      })
    errors.push(route.request().url())
    return route.abort()
  })
  return async () => {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(origin)
    await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
    await button(page, 'Layouts').waitFor()
    return page
  }
}

test('named pane layouts on this device in offline Chromium', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())

  await t.test(
    'restores geometry after restart with current names, threads, content and project boundaries',
    async (t) => {
      const profile = await mkdtemp(join(tmpdir(), 'relay-layouts-'))
      t.after(() => rm(profile, { recursive: true, force: true }))
      const start = async () => {
        const context = await chromium.launchPersistentContext(profile, { offline: true })
        const setup = await harness(t, context)
        return setup()
      }
      let page = await start()
      const original = await page.evaluate(async () => {
        const pane = layout.projects[0].focus
        await change({ type: 'add', pane, kind: 'browser' })
        await change({ type: 'close', tab: layout.projects[0].root.active })
        await change({ type: 'add', pane, kind: 'document', title: 'Private document name' })
        await write(layout.projects[0].root.active, 'Private original')
        await change({ type: 'split', pane, kind: 'chat', axis: 'row' })
        await change({ type: 'resize', split: layout.projects[0].root.id, ratio: 0.62 })
        await change({ type: 'maximize', pane: layout.projects[0].root.second.id })
        return layout.projects[0]
      })
      const chat = original.root.second.tabs[0]
      const doc = original.root.first.tabs[1]
      await open(page)
      await save(page, 'Writing')
      const [first] = await page.evaluate(() => records())
      assert.deepEqual(first.key.slice(0, 2), ['today', original.id])
      assert.ok(!first.raw.includes('Private'))
      assert.ok(!first.raw.includes(chat.threadId))
      assert.deepEqual(JSON.parse(first.raw).root.second.tabs, [chat.id])
      await click(page, 'Close layouts')
      await page.evaluate(
        async ({ chat, doc }) => {
          const main = layout.projects[0]
          const pane = main.root.first.id
          await change({ type: 'rename', tab: chat.id, title: 'Current chat' })
          await change({ type: 'rename', tab: doc.id, title: 'Revised title' })
          await write(doc.id, 'Private current work', 1)
          await change({ type: 'move', pane: main.root.second.id, tab: doc.id })
          await change({ type: 'close', tab: chat.id })
          await change({ type: 'restore', tab: main.parked[0].id })
          await change({ type: 'add', pane, kind: 'document', title: 'Later draft' })
          await write(layout.projects[0].root.first.active, 'Newer tab text')
          await change({ type: 'project', name: 'Other project' })
        },
        { chat, doc },
      )
      await open(page)
      await dialog(page).getByText('No saved layouts yet.').waitFor()
      await save(page, 'Independent')
      await click(page, 'Close layouts')
      await page.evaluate(() => window.mount('operations'))
      await open(page)
      await dialog(page).getByText('No saved layouts yet.').waitFor()
      await click(page, 'Close layouts')
      await page.evaluate(async (id) => {
        await window.mount('today')
        await change({ type: 'switch', project: id })
      }, original.id)
      const before = await state(page)
      const contents = await page.evaluate(() => read())
      await open(page)
      await save(page, 'Review')
      assert.equal(await button(page, 'Restore Independent').count(), 0)
      assert.equal((await page.evaluate(() => records())).length, 3)
      await page.context().close()
      page = await start()
      await open(page)
      await restore(page, 'Writing')
      const after = await state(page)
      assert.equal(after.revision, before.revision + 1)
      assert.deepEqual(after.projects[1], before.projects[1])
      const expected = structuredClone(original)
      expected.root.first.tabs[1].title = 'Revised title'
      expected.root.second.tabs[0].title = 'Current chat'
      expected.parked.push(before.projects[0].root.first.tabs.at(-1))
      assert.deepEqual(after.projects[0], expected)
      assert.deepEqual(await page.evaluate(() => read()), contents)
      await button(page, 'Restore Later draft').waitFor()
      await open(page)
      await restore(page, 'Review')
      assert.deepEqual((await state(page)).projects, before.projects)
      assert.deepEqual(await page.evaluate(() => read()), contents)
      await open(page)
      await click(page, 'Delete Writing')
      await click(page, 'Cancel')
      await click(page, 'Delete Writing')
      await click(page, 'Delete layout')
      await button(page, 'Restore Writing').waitFor({ state: 'detached' })
      await click(page, 'Close layouts')
      await open(page)
      await button(page, 'Restore Review').waitFor()
      assert.equal(await button(page, 'Restore Writing').count(), 0)
      assert.deepEqual((await state(page)).projects, before.projects)
      await page.context().close()
    },
  )

  await t.test(
    'keeps a pending rename across a competing layout restore until the newer title is reviewed',
    async (t) => {
      const launch = await harness(t, await browser.newContext({ offline: true }))
      const left = await launch()
      await open(left)
      await save(left, 'Calls')
      await click(left, 'Close layouts')
      await left.evaluate(() => change({ type: 'add', pane: layout.projects[0].focus, kind: 'document' }))
      const id = (await state(left)).projects[0].root.active
      await open(left)
      await save(left, 'Review')
      await click(left, 'Close layouts')
      const right = await launch()
      await click(left, 'Tab actions')
      await click(left, 'Rename tab')
      const field = left.getByRole('textbox', { name: 'Tab name' })
      await field.fill('Tuesday copy')
      await click(right, 'Tab actions')
      await click(right, 'Rename tab')
      await right.getByRole('textbox', { name: 'Tab name' }).fill('Approved Wednesday')
      await click(right, 'Rename')
      await right.getByRole('tab', { name: 'Approved Wednesday' }).waitFor()
      await open(right)
      await restore(right, 'Calls')
      // Refresh the same mounted frame as the shell does on a broadcast.
      await left.evaluate(() => window.mount('today'))
      await left
        .getByRole('alert')
        .filter({ hasText: /no longer visible/ })
        .waitFor()
      await field.press('Enter')
      assert.equal(await field.inputValue(), 'Tuesday copy')
      assert.ok(await button(left, 'Rename').isDisabled())
      assert.deepEqual((await state(left)).projects[0].parked, [
        { id, kind: 'document', title: 'Approved Wednesday' },
      ])
      await open(right)
      await restore(right, 'Review')
      await left.evaluate(() => window.mount('today'))
      await button(left, 'Replace name').waitFor()
      assert.match(await left.getByRole('alert').innerText(), /Approved Wednesday/)
      await field.press('Enter')
      assert.equal(await field.inputValue(), 'Tuesday copy')
      assert.deepEqual(await state(left), await state(right))
      await button(left, 'Replace name').press('Enter')
      await field.waitFor({ state: 'detached' })
      await right.evaluate(() => window.mount('today'))
      const current = (await state(right)).projects[0].root
      assert.equal(current.active, id)
      assert.equal(current.tabs.find((tab) => tab.id === id).title, 'Tuesday copy')
    },
  )

  await t.test(
    'a peer switching projects interrupts naming without transferring or dropping the draft',
    async (t) => {
      const launch = await harness(t, await browser.newContext({ offline: true }))
      const left = await launch()
      const main = (await state(left)).current
      const right = await launch()
      await open(left)
      await input(left).fill('  Private layout A')
      await right.evaluate(() => change({ type: 'project', name: 'Other client' }))
      await left.evaluate(() => window.mount('today'))
      await dialog(left).waitFor({ state: 'hidden' })
      await open(left)
      assert.equal(await input(left).inputValue(), '')
      await save(left, 'Layout B')
      await click(left, 'Close layouts')
      await right.evaluate(async (project) => {
        await change({ type: 'switch', project })
        await change({ type: 'add', pane: layout.projects[0].focus, kind: 'document' })
      }, main)
      await left.evaluate(() => window.mount('today'))
      await open(left)
      assert.equal(await input(left).inputValue(), '  Private layout A')
      assert.ok(await button(left, 'Save layout').isDisabled())
      await click(left, 'Refresh layouts')
      await input(left).and(left.locator(':focus')).waitFor()
      await click(left, 'Save layout')
      await button(left, 'Restore Private layout A').waitFor()
      assert.equal(await button(left, 'Restore Layout B').count(), 0)
      await click(left, 'Close layouts')
      await open(left)
      assert.equal(await input(left).inputValue(), '')
    },
  )

  await t.test('a peer move cannot silently replace the arrangement being named or reviewed', async (t) => {
    const launch = await harness(t, await browser.newContext({ offline: true }))
    const left = await launch()
    const doc = await left.evaluate(async () => {
      await change({ type: 'split', pane: layout.projects[0].focus, kind: 'document', axis: 'row' })
      const tab = layout.projects[0].root.second.active
      await write(tab, 'Original plan')
      return tab
    })
    const right = await launch()
    await open(left)
    await save(left, 'Comparison')
    await input(left).fill('Side by side')
    await right.evaluate(async (tab) => {
      await change({ type: 'rename', tab, title: 'Client B forecast' })
      await write(tab, 'Unsent newest update', 1)
    }, doc)
    // Deliver the latest layout to the same mounted frame as a shell broadcast would.
    await left.evaluate(() => window.mount('today'))
    await left.locator('[role=tab]').filter({ hasText: 'Client B forecast' }).waitFor()
    assert.ok(await button(left, 'Save layout').isEnabled())
    assert.ok(await button(left, 'Restore Comparison').isEnabled())

    await input(left).focus()
    await right.evaluate((tab) => change({ type: 'move', pane: layout.projects[0].root.first.id, tab }), doc)
    await left.evaluate(() => window.mount('today'))
    await dialog(left)
      .getByRole('alert')
      .filter({ hasText: /pane arrangement changed/ })
      .waitFor()
    assert.ok(await input(left).evaluate((element) => element === document.activeElement))
    assert.ok(await button(left, 'Save layout').isDisabled())
    assert.ok(await button(left, 'Restore Comparison').isDisabled())
    await input(left).press('Enter')
    assert.equal((await left.evaluate(() => records())).length, 1)
    assert.deepEqual(await state(left), await state(right))
    await click(left, 'Refresh layouts')
    await input(left).and(left.locator(':focus')).waitFor()
    assert.equal(await input(left).inputValue(), 'Side by side')
    await restore(left, 'Comparison')
    const restored = (await state(left)).projects[0].root.second
    assert.equal(restored.active, doc)
    assert.equal(restored.tabs[0].title, 'Client B forecast')
    assert.equal((await left.evaluate(() => read()))[doc].text, 'Unsent newest update')
  })

  await t.test(
    'handles failed writes, stale windows, duplicate names and concurrent capacity without overwrites',
    async (t) => {
      const launch = await harness(t, await browser.newContext({ offline: true }))
      const left = await launch(),
        right = await launch()
      await open(left)
      await left.evaluate(() => {
        const add = IDBObjectStore.prototype.add
        IDBObjectStore.prototype.add = function (...args) {
          const req = add.apply(this, args)
          if (this.name === 'snapshots') {
            req.onsuccess = () => this.transaction.abort()
            IDBObjectStore.prototype.add = add
          }
          return req
        }
      })
      await input(left).fill('Review')
      await click(left, 'Save layout')
      await dialog(left).getByRole('alert').waitFor()
      assert.equal(await input(left).inputValue(), 'Review')
      assert.deepEqual(await left.evaluate(() => records()), [])
      await save(left, 'Review')
      await open(right)
      await input(right).fill('REVIEW')
      await click(right, 'Save layout')
      await dialog(right).getByText('Choose a different layout name.').waitFor()
      const [prior] = await left.evaluate(() => records())
      await click(left, 'Delete Review')
      await click(left, 'Delete layout')
      await button(left, 'Restore Review').waitFor({ state: 'detached' })
      await save(left, 'Review')
      await click(right, 'Delete Review')
      await click(right, 'Delete layout')
      await dialog(right)
        .getByText(/This layout changed/)
        .waitFor()
      const [replacement] = await right.evaluate(() => records())
      assert.notDeepEqual(prior.key, replacement.key)
      for (let i = 1; i <= 10; i++) await save(left, 'Plan ' + i)
      await Promise.all([input(left).fill('Last left'), input(right).fill('Last right')])
      await Promise.all([click(left, 'Save layout'), click(right, 'Save layout')])
      await Promise.any(
        [left, right].map((page) =>
          dialog(page)
            .getByText(/Delete a saved layout/)
            .waitFor(),
        ),
      )
      const all = await left.evaluate(() => records())
      assert.equal(all.length, 12)
      assert.equal(all.filter((row) => JSON.parse(row.raw).name.startsWith('Last')).length, 1)
      assert.ok(all.some((row) => row.raw === replacement.raw))
    },
  )

  await t.test('brings failed actions at the bottom of a long list into view', async (t) => {
    const launch = await harness(
      t,
      await browser.newContext({ offline: true, viewport: { width: 840, height: 560 } }),
    )
    const left = await launch()
    await open(left)
    for (let i = 1; i <= 10; i++) await save(left, 'Layout ' + i)
    await save(left, 'Writing')
    const right = await launch()
    await open(right)
    await input(right).fill('Unfinished name')
    await click(right, 'Delete Writing')
    await click(left, 'Delete Writing')
    await click(left, 'Delete layout')
    await button(left, 'Restore Writing').waitFor({ state: 'detached' })
    await save(left, 'Writing')
    const before = await left.evaluate(() => records())

    async function checkFailure() {
      const alert = dialog(right).getByRole('alert')
      await alert.waitFor()
      assert.match(await alert.innerText(), /This layout changed/)
      assert.ok(
        await alert.evaluate((el) => {
          const message = el.getBoundingClientRect()
          const box = el.closest('dialog').getBoundingClientRect()
          return message.top >= box.top && message.bottom <= box.bottom && document.activeElement === el
        }),
      )
      assert.equal(await input(right).inputValue(), 'Unfinished name')
      assert.deepEqual(await right.evaluate(() => records()), before)
    }
    await button(right, 'Delete layout').press('Enter')
    await checkFailure()
    await click(right, 'Cancel')
    await click(right, 'Restore Writing')
    await checkFailure()
    await right.evaluate(() => {
      const open = IDBObjectStore.prototype.openCursor
      IDBObjectStore.prototype.openCursor = function (...args) {
        const req = open.apply(this, args)
        if (this.name === 'snapshots') {
          IDBObjectStore.prototype.openCursor = open
          this.transaction.abort()
        }
        return req
      }
    })
    await right.keyboard.press('Tab')
    assert.ok(await button(right, 'Refresh layouts').evaluate((el) => el === document.activeElement))
    await right.keyboard.press('Enter')
    await dialog(right)
      .getByText(/Could not read saved layouts/)
      .waitFor()
    assert.equal(await input(right).inputValue(), 'Unfinished name')
    await button(right, 'Refresh layouts').press('Enter')
    await dialog(right).getByRole('alert').waitFor({ state: 'detached' })
    await input(right).and(right.locator(':focus')).waitFor()
    assert.equal(await input(right).inputValue(), 'Unfinished name')
    assert.deepEqual(await right.evaluate(() => records()), before)
    await restore(right, 'Writing')
  })

  await t.test(
    'rejects foreign tabs, malformed geometry and oversized data, and surfaces stale restores',
    async (t) => {
      const launch = await harness(t, await browser.newContext({ offline: true }))
      const page = await launch()
      await open(page)
      await save(page, 'Original')
      await click(page, 'Close layouts')
      const inserted = await page.evaluate(async () => {
        const [record] = await records()
        const preset = JSON.parse(record.raw)
        return records([
          JSON.stringify({
            ...preset,
            name: 'Foreign',
            root: { ...preset.root, tabs: [...preset.root.tabs, crypto.randomUUID()] },
          }),
          JSON.stringify({ ...preset, name: 'Duplicate', parked: preset.root.tabs }),
          JSON.stringify({ ...preset, name: 'Unexpected', extra: 'field' }),
          JSON.stringify({ ...preset, name: 'Bad focus', focus: crypto.randomUUID() }),
          'z'.repeat(17000),
          '{',
        ])
      })
      await open(page)
      await dialog(page)
        .getByText(/Some layouts couldn’t be read/)
        .waitFor()
      assert.equal(
        await dialog(page)
          .getByRole('button', { name: /^Restore / })
          .count(),
        1,
      )
      const other = await launch()
      await other.evaluate(() =>
        change({ type: 'split', pane: layout.projects[0].focus, axis: 'column', kind: 'document' }),
      )
      await click(page, 'Restore Original')
      await dialog(page)
        .getByText(/changed in another window/)
        .waitFor()
      assert.deepEqual(await page.evaluate(() => records()), inserted)
      const latest = await launch()
      assert.deepEqual(await state(latest), await state(other))
    },
  )
})
