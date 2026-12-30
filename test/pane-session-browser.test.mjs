import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid/'
const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client'
      import { usePaneContents } from './src/panes/usePaneContents'
      import { applyCommand, loadLayout, panes, saveLayout } from './src/panes/layout'
      import { loadContents, saveContent } from './src/panes/contents'

      const root = createRoot(document.getElementById('root'))
      function Session({ space }) {
        window.session = usePaneContents(space)
        return <output>{space}</output>
      }
      window.mount = (space) => root.render(space ? <Session key={space} space={space} /> : null)
      window.canQuit = () => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))
      window.read = () => loadContents('today')
      window.save = (content) => saveContent('today', content)
      window.seed = async () => {
        const layout = await loadLayout('today')
        const pane = layout.projects[0].focus
        const next = ['document', 'document', 'chat', 'browser'].reduce(
          (base, kind) => applyCommand(base, { type: 'add', pane, kind }), layout,
        )
        const saved = await saveLayout(layout, next)
        return panes(saved.projects[0].root)[0].tabs.slice(1).map(({ id }) => id)
      }
    `,
  },
})

async function harness(t, context, broadcast = true) {
  const errors = []
  const unexpected = []
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  })
  context.on('weberror', (event) => errors.push(event.error().message))
  await context.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    unexpected.push(route.request().url())
    return route.abort()
  })
  await context.addInitScript((broadcast) => {
    window.announcements = []
    if (!broadcast) window.BroadcastChannel = undefined
    else {
      const post = BroadcastChannel.prototype.postMessage
      BroadcastChannel.prototype.postMessage = function (value) {
        window.announcements.push(value)
        post.call(this, value)
      }
    }
  }, broadcast)
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(origin)
    await page.addScriptTag({ content: outputFiles[0].text })
    return page
  }
  return open
}

async function setup(t, browser, { broadcast = true } = {}) {
  const open = await harness(t, await browser.newContext({ offline: true }), broadcast)
  const page = await open()
  const tabs = await page.evaluate(() => window.seed())
  await mount(page)
  return { open, page, tabs }
}

async function mount(page, space = 'today') {
  await page.evaluate((space) => window.mount(space), space)
  await page.waitForFunction(
    (space) => document.querySelector('output')?.textContent === space && window.session.ready,
    space,
  )
}

const settled = (page) => page.waitForFunction(() => window.session.settled())

test('pane content sessions in offline Chromium', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for pane session checks')
  }
  t.after(() => browser.close())

  await t.test('a removal cannot commit against a newer unseen bookmark revision', async (t) => {
    const { page, tabs } = await setup(t, browser)
    const link = tabs[3]
    const url = 'https://example.invalid/revenue'
    await page.evaluate(({ link, url }) => window.session.change(link, { url }), { link, url })
    await settled(page)
    const attempts = await page.evaluate(async (link) => {
      const { revision, url } = window.session.contents[link]
      const changed = window.session.change(link, { url: '' }, { revision, url: url + '/old' })
      const stale = window.session.change(link, { url: '' }, { revision: revision - 1, url })
      return [changed, stale, window.session.settled(), (await window.read())[link].url]
    }, link)
    assert.deepEqual(attempts, [false, false, true, url])
  })

  await t.test(
    'coalesces rapid edits per tab, drains after unmount and refreshes clean windows',
    async (t) => {
      const { page, open, tabs } = await setup(t, browser)
      const other = await open()
      await mount(other)
      const immediate = await page.evaluate(([doc, second, chat, link]) => {
        const { change, settled } = window.session
        change(doc, { text: 'First keystroke' })
        for (let i = 0; i < 100; i++) change(doc, { text: 'Draft ' + i })
        change(second, { text: 'Second draft' })
        change(chat, { text: 'Next prompt' })
        change(chat, {
          messages: [
            { role: 'user', text: 'Prior question' },
            { role: 'assistant', text: 'Prior answer' },
          ],
        })
        change(link, { url: 'https://example.invalid/report' })
        const state = {
          settled: settled(),
          quit: window.canQuit(),
          copies: localStorage.length,
          latest: Object.values(localStorage).some((value) => JSON.parse(value).text === 'Draft 99'),
        }
        window.mount(null)
        return state
      }, tabs)
      assert.deepEqual(immediate, { settled: false, quit: false, copies: 4, latest: true })
      await page.waitForFunction(() => window.canQuit())
      await mount(page)
      const [doc, second, chat, link] = tabs
      const saved = await page.evaluate(() => window.read())
      assert.equal(saved[doc].text, 'Draft 99')
      assert.equal(saved[doc].revision, 2)
      assert.equal(saved[second].text, 'Second draft')
      assert.equal(saved[chat].text, 'Next prompt')
      assert.equal(saved[chat].messages[1].text, 'Prior answer')
      assert.equal(saved[link].url, 'https://example.invalid/report')
      assert.equal(await page.evaluate(() => localStorage.length), 0)
      await other.waitForFunction((tab) => window.session.contents[tab]?.text === 'Draft 99', doc)
      await page.evaluate((tab) => window.session.change(tab, { text: 'Refreshed by broadcast' }), doc)
      await settled(page)
      await other.waitForFunction(
        (tab) => window.session.contents[tab]?.text === 'Refreshed by broadcast',
        doc,
      )
      assert.ok(
        await page.evaluate(
          () => window.announcements.length > 0 && window.announcements.every((data) => data === 'today'),
        ),
      )
      await page.evaluate(
        (tab) => window.save({ ...window.session.contents[tab], text: 'Changed by review' }),
        doc,
      )
      await other.evaluate(() => window.dispatchEvent(new Event('focus')))
      await other.waitForFunction((tab) => window.session.contents[tab]?.text === 'Changed by review', doc)
    },
  )

  await t.test(
    'a browser restart recovers only the latest interrupted draft alongside saved work in that workspace',
    async (t) => {
      const profile = await mkdtemp(join(tmpdir(), 'relay-pane-session-'))
      const start = async () => {
        const context = await chromium.launchPersistentContext(profile, { offline: true })
        const open = await harness(t, context)
        return { context, page: await open() }
      }
      t.after(async () => rm(profile, { recursive: true, force: true }))
      const { page, context } = await start()
      const [doc, second] = await page.evaluate(() => window.seed())
      await mount(page)
      await page.evaluate((tab) => window.session.change(tab, { text: 'Saved before closing' }), second)
      await settled(page)
      await page.evaluate((tab) => {
        // The connection never opens, as when the renderer disappears during a delayed write.
        indexedDB.open = () => ({})
        window.session.change(tab, { text: 'Earlier text' })
        window.session.change(tab, { text: 'Unfinished work' })
      }, doc)
      await context.close()
      const { page: next, context: reopened } = await start()
      await mount(next, 'operations')
      assert.deepEqual(await next.evaluate(() => window.session.copies), [])
      await mount(next)
      const [copy] = await next.evaluate(() => window.session.copies)
      assert.equal(copy.content.tab, doc)
      assert.equal(copy.content.text, 'Unfinished work')
      const saved = await next.evaluate(() => window.read())
      assert.equal(saved[second].text, 'Saved before closing')
      assert.equal(saved[doc], undefined)
      await next.evaluate((key) => window.session.discard(key), copy.key)
      await next.waitForFunction(() => !window.session.copies.length && localStorage.length === 0)
      await reopened.close()
    },
  )

  await t.test(
    'retains memory-only edits across workspace switches and retries after storage quota failure',
    async (t) => {
      const {
        page,
        tabs: [doc, second],
      } = await setup(t, browser)
      await page.evaluate(
        ([doc, second]) => {
          const put = IDBObjectStore.prototype.put
          const set = Storage.prototype.setItem
          IDBObjectStore.prototype.put = function (value, key) {
            if (this.name === 'contents' && key[1] === doc)
              throw new DOMException('Full', 'QuotaExceededError')
            return put.call(this, value, key)
          }
          Storage.prototype.setItem = () => {
            throw new DOMException('Full', 'QuotaExceededError')
          }
          window.unblock = () => {
            IDBObjectStore.prototype.put = put
            Storage.prototype.setItem = set
          }
          window.session.change(doc, { text: 'Keep this text' })
          window.session.change(second, { text: 'Other tab saves' })
        },
        [doc, second],
      )
      await page.waitForFunction(
        (tab) => window.session.copies.length === 1 && window.session.contents[tab]?.revision === 1,
        second,
      )
      assert.match(await page.evaluate(() => window.session.failure), /storage is unavailable/)
      assert.equal(await page.evaluate(() => window.session.settled()), false)
      await mount(page, 'coding')
      assert.equal(await page.evaluate(() => window.canQuit()), false)
      assert.deepEqual(await page.evaluate(() => window.session.contents), {})
      await mount(page)
      assert.equal(await page.evaluate((tab) => window.session.contents[tab].text, doc), 'Keep this text')
      await page.evaluate(() => {
        window.unblock()
        window.session.retry()
      })
      await settled(page)
      assert.equal(await page.evaluate(() => window.canQuit()), true)
      assert.equal(await page.evaluate(() => window.session.failure), '')
      assert.equal((await page.evaluate(() => window.read()))[doc].text, 'Keep this text')
    },
  )

  await t.test('keeps the previous backup until an oversized edit can be replaced and saved', async (t) => {
    const {
      page,
      tabs: [doc],
    } = await setup(t, browser)
    await page.evaluate((tab) => {
      const set = Storage.prototype.setItem
      window.session.change(tab, { text: 'Original' })
      Storage.prototype.setItem = () => {
        throw new DOMException('Full', 'QuotaExceededError')
      }
      window.restoreStorage = () => {
        Storage.prototype.setItem = set
      }
      window.session.change(tab, { text: 'a'.repeat(100001) })
    }, doc)
    await page.waitForFunction(() => window.session.copies.length === 1 && window.session.failure)
    assert.equal(await page.evaluate(() => window.session.copies[0].content.text.length), 100001)
    assert.equal(await page.evaluate(() => JSON.parse(Object.values(localStorage)[0]).text), 'Original')
    await page.evaluate((tab) => {
      window.restoreStorage()
      window.session.change(tab, { text: 'Corrected' })
    }, doc)
    await settled(page)
    assert.equal((await page.evaluate(() => window.read()))[doc].text, 'Corrected')
    assert.equal(await page.evaluate(() => localStorage.length), 0)
    assert.equal(await page.evaluate(() => window.session.copies.length), 0)
  })

  await t.test(
    'concurrent stale writers preserve both drafts and reject stale discard and retry',
    async (t) => {
      const {
        page,
        open,
        tabs: [doc, second],
      } = await setup(t, browser, { broadcast: false })
      const other = await open()
      await mount(other)
      const writers = [page, other]
      const values = ['First writer', 'Second writer']
      await Promise.all(
        writers.map((writer, index) =>
          writer.evaluate(({ tab, text }) => window.session.change(tab, { text }), {
            tab: doc,
            text: values[index],
          }),
        ),
      )
      await Promise.all(
        writers.map((writer) =>
          writer.waitForFunction(() => window.session.settled() || window.session.failure),
        ),
      )
      const winner = (await page.evaluate(() => window.read()))[doc]
      assert.equal(winner.revision, 1)
      const losingIndex = values.indexOf(winner.text) === 0 ? 1 : 0
      const loser = writers[losingIndex]
      const otherWindow = writers[1 - losingIndex]
      assert.match(await loser.evaluate(() => window.session.failure), /Another window/)
      assert.equal(await loser.evaluate((doc) => window.session.contents[doc].text, doc), values[losingIndex])
      const [original] = await loser.evaluate(() => window.session.copies)
      assert.equal(original.content.text, values[losingIndex])
      await otherWindow.evaluate((tab) => window.session.change(tab, { text: 'New content' }), second)
      await settled(otherWindow)
      await loser.evaluate(() => window.session.refresh())
      assert.equal(await loser.evaluate((tab) => window.session.contents[tab].text, second), 'New content')
      await loser.evaluate((tab) => window.session.change(tab, { text: 'More local edits' }), doc)
      await loser.waitForFunction(() => !!window.session.failure && window.session.copies.length === 1)
      await loser.evaluate((key) => {
        window.session.discard(key)
        window.session.retry()
      }, original.key)
      await loser.waitForFunction(() => !!window.session.failure && window.session.copies.length === 1)
      const [latest] = await loser.evaluate(() => window.session.copies)
      assert.notEqual(latest.key, original.key)
      assert.equal(latest.content.text, 'More local edits')
      assert.deepEqual((await loser.evaluate(() => window.read()))[doc], winner)

      // A second window reviewing recovery should not strand a live editor
      // in memory only, even if its user has since switched workspaces.
      await mount(loser, 'coding')
      await otherWindow.evaluate(() => window.session.refresh())
      await otherWindow.waitForFunction((key) => window.session.copies.some((c) => c.key === key), latest.key)
      const problem = await otherWindow.evaluate((key) => window.session.discard(key), latest.key)
      assert.match(problem, /open in another window/)
      assert.ok(await loser.evaluate((key) => localStorage.getItem(key), latest.key))
      // Also exercise a peer without Web Locks. The storage event fallback
      // must re-key the draft when the older client removes it.
      await otherWindow.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
      await otherWindow.evaluate((key) => window.session.discard(key), latest.key)
      await loser.waitForFunction(
        (key) => localStorage.length === 1 && !localStorage.getItem(key),
        latest.key,
      )
      assert.equal(await loser.evaluate(() => window.canQuit()), false)
      await mount(loser)
      const [retained] = await loser.evaluate(() => window.session.copies)
      assert.deepEqual(retained.content, latest.content)
      assert.notEqual(retained.key, latest.key)
      await loser.evaluate((key) => window.session.discard(key), retained.key)
      await settled(loser)
      assert.deepEqual(await loser.evaluate((tab) => window.session.contents[tab], doc), winner)
      assert.equal(await loser.evaluate(() => window.canQuit()), true)
    },
  )
})
