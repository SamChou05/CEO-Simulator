import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid'
const routineSpace = 'custom-65546da3-db09-4fab-8e2c-0db64327fc42'

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'esm',
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Tool from './src/panes/Tool'
        import Shell from './src/panes/Shell'
        import { loadContents, saveContent } from './src/panes/contents'

        const tabs = {
          doc: { id: 'doc', title: 'Document', kind: 'document' },
          chatA: { id: 'chatA', title: 'First chat', kind: 'chat', threadId: 'thread-a' },
          chatB: { id: 'chatB', title: 'Second chat', kind: 'chat', threadId: 'thread-b' },
          browser: { id: 'browser', title: 'Browser', kind: 'browser' },
          connected: { id: 'connected', title: 'Connected', kind: 'connected' },
          dashboard: { id: 'dashboard', title: 'Dashboard', kind: 'dashboard' },
          app: { id: 'app', title: 'App', kind: 'app' },
          coding: { id: 'coding', title: 'Coding', kind: 'coding' },
        }
        const accounts = [
          { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true },
          { id: 'writer', name: 'Writer', provider: 'codex', online: true, signedIn: true },
        ]
        window.visits = []
        const navigate = (to) => window.visits.push(to)
        function App() {
          const [space, setSpace] = useState(window.fixture.space)
          const [shown, show] = useState(window.fixture.tabs)
          const [content, update] = useState(() => JSON.parse(localStorage.getItem('fixture-content') ?? '{}'))
          window.showTools = show
          window.selectSpace = setSpace
          function change(tab, patch) {
            update((all) => {
              const prior = all[tab] ?? { tab, revision: 0, text: '', url: '', messages: [] }
              const next = { ...all, [tab]: { ...prior, ...patch, revision: prior.revision + 1 } }
              localStorage.setItem('fixture-content', JSON.stringify(next))
              return next
            })
          }
          return <main style={{display: 'flex', flexWrap: 'wrap', gap: 10}}>
            {shown.map((key) => (
              <div key={key} data-slot={key} style={{display:'flex', minWidth:0, width:360, height:420, border:'1px solid var(--line)'}}>
                <Tool
                  tab={tabs[key]}
                  space={space}
                  accounts={accounts}
                  content={content[key] ?? { tab:key, revision:0, text:'', url:'', messages:[] }}
                  change={(patch) => change(key, patch)}
                  navigate={navigate}
                />
              </div>
            ))}
          </main>
        }
        window.readPanes = () => loadContents(window.fixture.space)
        window.savePane = (content) => saveContent(window.fixture.space, content)
        createRoot(document.getElementById('root')).render(window.fixture.shell
          ? <Shell space={window.fixture.space} accounts={accounts} navigate={navigate} exit={() => {}} />
          : <App />)
      `,
    },
  })
  return new Map(outputFiles.map((file) => [file.path.endsWith('.css') ? '/app.css' : '/app.js', file.text]))
}

test('desktop pane tools with mocked Relay endpoints', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the pane tools checks')
  }
  t.after(() => browser.close())
  const assets = await bundle()

  async function setup(t, tabs, answer, { space = 'content', native = false, shell = false } = {}) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 960 },
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const calls = []
    const unexpected = []
    const errors = []
    context.on('weberror', (event) => errors.push(event.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(unexpected, [])
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === origin && url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css">
            <div id="root"></div><script>
              window.fixture=${JSON.stringify({ space, tabs, shell })}
              if (${native}) window.webkit = { messageHandlers: { saveDraft: {} } }
            </script><script type="module" src="/app.js"></script>`,
        })
      }
      if (url.origin === origin && assets.has(url.pathname))
        return route.fulfill({
          contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css',
          body: assets.get(url.pathname),
        })
      if (url.origin === origin && url.pathname.startsWith('/api/desks')) {
        const call = { path: url.pathname, method: request.method(), body: request.postDataJSON() }
        calls.push(call)
        return answer(route, call)
      }
      unexpected.push(url.href)
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(origin)
    return { page, calls, slot: (name) => page.locator(`[data-slot="${name}"]`) }
  }

  await t.test('keeps documents, conversation history and draft messages in their own tabs', async (t) => {
    const secondReply = Promise.withResolvers()
    const canceled = Promise.withResolvers()
    const closed = Promise.withResolvers()
    t.after(() => {
      secondReply.resolve()
      canceled.resolve()
      closed.resolve()
    })
    const { page, calls, slot } = await setup(t, ['doc', 'chatA', 'chatB'], async (route, call) => {
      const prompt = call.body.prompt
      if (prompt === 'Second question') await secondReply.promise
      if (prompt === 'Cancel this') await canceled.promise
      if (prompt === 'Close this tab') await closed.promise
      return route.fulfill({ json: { result: { text: 'Answer for ' + prompt } } }).catch((error) => {
        if (prompt !== 'Cancel this' && prompt !== 'Close this tab') throw error
      })
    })
    const document = slot('doc').getByRole('textbox', { name: 'Document text' })
    const first = slot('chatA')
    const second = slot('chatB')
    const message = (pane) => pane.getByRole('textbox', { name: 'Message', exact: true })
    const send = (pane) => pane.getByRole('button', { name: 'Send', exact: true }).click()
    await document.fill('Private document')
    await message(first).fill('First question')
    await message(second).fill('Separate question')
    assert.equal(calls.length, 0)
    await page.reload()
    assert.equal(await document.inputValue(), 'Private document')
    assert.equal(await message(first).inputValue(), 'First question')
    assert.equal(await message(second).inputValue(), 'Separate question')
    await first.getByRole('combobox', { name: 'Codex account' }).selectOption('writer')
    await send(first)
    await first.getByText('Answer for First question', { exact: true }).waitFor()
    assert.equal(await message(first).inputValue(), '')
    assert.deepEqual(calls[0], {
      path: '/api/desks/routine-assist',
      method: 'POST',
      body: { mode: 'chat', prompt: 'First question', account: 'writer', history: [] },
    })

    await message(first).fill('Second question')
    await send(first)
    await first.getByText('Waiting for Codex…', { exact: true }).waitFor()
    await message(first).fill('New unsent draft')
    await send(second)
    await second.getByText('Answer for Separate question', { exact: true }).waitFor()
    assert.deepEqual(calls.find((call) => call.body.prompt === 'Separate question').body.history, [])
    secondReply.resolve()
    await first.getByText('Answer for Second question', { exact: true }).waitFor()
    assert.equal(await message(first).inputValue(), 'New unsent draft')
    assert.equal(await second.getByText('Answer for Second question', { exact: true }).count(), 0)
    assert.deepEqual(calls.find((call) => call.body.prompt === 'Second question').body.history, [
      {
        prompt: 'First question',
        reply: { text: 'Answer for First question', kind: 'answer', name: '', fields: [], instructions: '' },
      },
    ])

    await message(first).fill('Cancel this')
    const started = page.waitForRequest((request) => request.postDataJSON()?.prompt === 'Cancel this')
    await send(first)
    await started
    await first.getByRole('button', { name: 'Cancel request' }).click()
    canceled.resolve()
    assert.equal(await message(first).inputValue(), 'Cancel this')
    await message(first).fill('Close this tab')
    const closing = page.waitForRequest((request) => request.postDataJSON()?.prompt === 'Close this tab')
    await send(first)
    await closing
    await page.evaluate(() => window.showTools(['chatB']))
    await first.waitFor({ state: 'hidden' })
    closed.resolve()
    await page.evaluate(() => window.showTools(['chatA', 'chatB', 'doc']))
    assert.equal(await message(first).inputValue(), 'Close this tab')
    assert.equal(await first.getByText('Answer for Cancel this', { exact: true }).count(), 0)
    assert.equal(await first.getByText('Answer for Close this tab', { exact: true }).count(), 0)
    assert.equal(calls.filter((call) => call.body.prompt === 'Cancel this').length, 1)
    assert.equal(await document.inputValue(), 'Private document')
  })

  await t.test(
    'the pane shell keeps interrupted prompts and the next draft through close and reload',
    async (t) => {
      const responses = new Map()
      t.after(() => {
        for (const response of responses.values()) response.resolve()
      })
      const { page, calls } = await setup(
        t,
        [],
        async (route, { body }) => {
          const response = Promise.withResolvers()
          responses.set(body.prompt, response)
          await response.promise
          const result =
            body.prompt === 'Connection failed'
              ? { status: 503, json: { error: 'Connection failed' } }
              : { json: { result: { text: 'Answer for ' + body.prompt } } }
          return route.fulfill(result).catch(() => {})
        },
        { shell: true },
      )
      page.setDefaultTimeout(6000)
      const action = (name) => page.getByRole('button', { name, exact: true }).click()
      const input = page.getByRole('textbox', { name: 'Message', exact: true })
      const sent = page.getByRole('list', { name: 'Chat messages' })
      const send = async (prompt, draft) => {
        await input.fill(prompt)
        const started = page.waitForRequest((request) => request.postDataJSON()?.prompt === prompt)
        await action('Send')
        await started
        await sent.getByText(prompt, { exact: true }).waitFor()
        assert.equal(await input.inputValue(), '')
        await input.fill(draft)
        await page.waitForFunction(
          async ({ prompt, draft }) => {
            const [chat] = Object.values(await window.readPanes())
            return chat?.messages.at(-1)?.text === prompt && chat.text === draft
          },
          { prompt, draft },
        )
      }
      await action('Split right')
      await send('Cancel now', 'Draft while canceling')
      await action('Cancel request')
      responses.get('Cancel now').resolve()
      assert.equal(await input.inputValue(), 'Draft while canceling')
      await send('Connection failed', 'Draft despite failure')
      responses.get('Connection failed').resolve()
      await page.getByRole('alert').getByText('Connection failed').waitFor()
      assert.equal(await input.inputValue(), 'Draft despite failure')
      await send('Closed midway', 'Preserve on reopen')
      await action('Close Chat')
      await input.waitFor({ state: 'hidden' })
      responses.get('Closed midway').resolve()
      await page.reload()
      await action('Restore Chat')
      assert.equal(await input.inputValue(), 'Preserve on reopen')
      assert.deepEqual(await sent.locator('p').allTextContents(), [
        'Cancel now',
        'Connection failed',
        'Closed midway',
      ])
      assert.equal(await sent.getByText('No reply received').count(), 3)
      await send('Repeated draft', 'Repeated draft')
      responses.get('Repeated draft').resolve()
      await sent.getByText('Answer for Repeated draft').waitFor()
      assert.equal(await input.inputValue(), 'Repeated draft')
      assert.equal(calls.length, 4)
      assert.ok(calls.every(({ body }) => body.history.length === 0))
    },
  )

  await t.test(
    'a failed prompt commit blocks disclosure until storage recovers and the user retries',
    async (t) => {
      const { page, calls } = await setup(
        t,
        [],
        (route) => route.fulfill({ json: { result: { text: 'Sorted by vendor.' } } }),
        { shell: true },
      )
      page.setDefaultTimeout(6000)
      const action = (name) => page.getByRole('button', { name, exact: true }).click()
      await action('Split right')
      const message = page.getByRole('textbox', { name: 'Message', exact: true })
      const text = 'Sort these invoices by vendor.'
      await message.fill(text)
      await page.waitForFunction(async () =>
        Object.values(await window.readPanes()).some((item) => item.text),
      )
      await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (value, ...args) {
          if (this.name === 'contents' && value.messages?.length) {
            IDBObjectStore.prototype.put = put
            this.transaction.abort()
            return
          }
          return put.call(this, value, ...args)
        }
      })
      await action('Send')
      await page.getByText(/Check this chat’s saved copy/).waitFor()
      assert.equal(calls.length, 0)
      assert.equal(await message.inputValue(), text)
      await action('Retry')
      await page.waitForFunction(async () =>
        Object.values(await window.readPanes()).some((item) => item.messages.length === 1),
      )
      assert.equal(calls.length, 0)
      await action('Send')
      await page.getByText('Sorted by vendor.', { exact: true }).waitFor()
      assert.equal(calls.length, 1)
      assert.equal(calls[0].body.prompt, text)
      assert.deepEqual(calls[0].body.history, [])
      assert.equal(await page.getByRole('list', { name: 'Chat messages' }).getByRole('listitem').count(), 2)
    },
  )

  await t.test('oversized edits stay out of storage and the last available chat reply fits', async (t) => {
    const { page, calls } = await setup(
      t,
      [],
      (route) => route.fulfill({ json: { result: { text: 'Last answer' } } }),
      { shell: true },
    )
    page.setDefaultTimeout(6000)
    const action = (name) => page.getByRole('button', { name, exact: true }).click()
    await action('Open tab')
    await action('Document')
    const doc = page.getByRole('textbox', { name: 'Document text' })
    await doc.fill('Keep this')
    assert.equal(
      await doc.evaluate((editor) => {
        editor.setSelectionRange(2, 6)
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', 'x'.repeat(100000))
        return editor.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        )
      }),
      false,
    )
    assert.deepEqual(await doc.evaluate((editor) => [editor.selectionStart, editor.selectionEnd]), [2, 6])
    await doc.fill('x'.repeat(100001))
    await page
      .getByRole('alert')
      .getByText(/character limit/)
      .waitFor()
    assert.equal(await doc.inputValue(), 'Keep this')
    await doc.fill('x'.repeat(100000))
    await page.waitForFunction(async () =>
      Object.values(await window.readPanes()).some((c) => c.text.length === 100000),
    )
    await action('Split right')
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    await input.fill('Final question')
    await input.fill('y'.repeat(4001))
    await page
      .getByRole('alert')
      .getByText(/character limit/)
      .waitFor()
    assert.equal(await input.inputValue(), 'Final question')
    await page.waitForFunction(async () =>
      Object.values(await window.readPanes()).some((c) => c.text === 'Final question'),
    )
    await page.evaluate(async () => {
      const chat = Object.values(await window.readPanes()).find((c) => c.text === 'Final question')
      const messages = Array.from({ length: 998 }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user',
        text: String(i),
      }))
      await window.savePane({ ...chat, messages: [...messages, { role: 'user', text: chat.text }] })
    })
    await page.reload()
    await page.getByText('No reply received').waitFor()
    await action('Send')
    await page.getByText('Last answer', { exact: true }).waitFor()
    await page
      .getByRole('alert')
      .getByText(/no room/)
      .waitFor()
    await input.fill('Preserve this last draft')
    assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true)
    await page.waitForFunction(async () =>
      Object.values(await window.readPanes()).some(
        (c) =>
          c.text === 'Preserve this last draft' &&
          c.messages.length === 1000 &&
          c.messages.at(-1).text === 'Last answer',
      ),
    )
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body.history.length, 6)
  })

  await t.test('previews web addresses locally and saves only explicit safe bookmarks', async (t) => {
    const { page, calls, slot } = await setup(t, ['browser', 'connected'], (route) => route.abort())
    const browserPane = slot('browser')
    const connected = slot('connected')
    const url = browserPane.getByRole('textbox', { name: 'Website URL' })
    const save = browserPane.getByRole('button', { name: 'Save bookmark', exact: true })
    const link = browserPane.getByRole('link', { name: 'Open in browser' })
    for (const invalid of [
      'javascript:alert(1)',
      'file:///tmp/report',
      'https://user:secret@example.invalid/',
      'https://example.invalid/report?access_token=example',
      'https://example.invalid/report#id_token=example',
    ]) {
      await url.fill(invalid)
      assert.equal(await link.count(), 0)
      assert.equal(await save.isDisabled(), true)
    }
    await url.fill('https://example.invalid/report?view=compact')
    assert.equal(await link.getAttribute('href'), 'https://example.invalid/report?view=compact')
    assert.equal(await save.isDisabled(), true)
    assert.equal(await page.evaluate(() => localStorage.getItem('fixture-content')), null)

    await url.fill('https://example.invalid/report')
    await save.click()
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
    await browserPane.getByRole('button', { name: 'Copy link', exact: true }).click()
    await browserPane.getByRole('status').getByText('Link copied.').waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://example.invalid/report')
    await connected.getByRole('textbox', { name: 'App URL' }).fill('https://apps.invalid/team')
    await connected.getByRole('button', { name: 'Save bookmark', exact: true }).click()
    await page.reload()
    assert.equal(await url.inputValue(), 'https://example.invalid/report')
    assert.equal(
      await connected.getByRole('textbox', { name: 'App URL' }).inputValue(),
      'https://apps.invalid/team',
    )
    await browserPane.getByRole('button', { name: 'Remove bookmark' }).click()
    assert.equal(await url.inputValue(), '')
    assert.equal(
      await connected.getByRole('textbox', { name: 'App URL' }).inputValue(),
      'https://apps.invalid/team',
    )
    assert.equal(await page.locator('iframe').count(), 0)
    assert.deepEqual(calls, [])
  })

  await t.test(
    'offers copy in the Mac host and selection when clipboard access is unavailable',
    async (t) => {
      const { page, calls, slot } = await setup(t, ['browser'], (route) => route.abort(), { native: true })
      const pane = slot('browser')
      const url = pane.getByRole('textbox', { name: 'Website URL' })
      const copy = pane.getByRole('button', { name: 'Copy link', exact: true })
      const address = 'https://example.invalid/mac'
      await url.fill(address)
      await pane.getByText('In Relay for Mac, copy the link and paste it into your browser.').waitFor()
      assert.equal(await pane.getByRole('link', { name: 'Open in browser' }).count(), 0)
      await copy.click()
      await pane.getByRole('status').getByText('Link copied.').waitFor()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address)

      await page.evaluate(() => {
        document.execCommand = () => false
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async () => {
              throw Error('Clipboard blocked')
            },
          },
        })
      })
      await copy.click()
      await pane
        .getByRole('status')
        .getByText(/Link selected/)
        .waitFor()
      assert.equal(
        await url.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)),
        address,
      )
      await url.fill('https://user:secret@example.invalid/mac')
      assert.equal(await copy.count(), 0)
      assert.deepEqual(calls, [])
    },
  )

  await t.test('reads saved workspace summaries and navigates through Relay launchers', async (t) => {
    let reads = 0
    const { page, calls, slot } = await setup(t, ['dashboard', 'app', 'coding'], (route, call) => {
      if (call.path === '/api/desks/routines') {
        return route.fulfill({
          json: {
            result: {
              routine: { name: 'Research briefs' },
              entries: [{ id: 'report', title: 'Saved report' }],
            },
          },
        })
      }
      if (++reads > 1) return route.fulfill({ status: 503, json: { error: 'Offline' } })
      return route.fulfill({
        json: {
          revision: 3,
          content: [
            { id: '1', title: 'April campaign', stage: 'review', archived: false, updatedAt: 2 },
            { id: '2', title: 'Archived campaign', stage: 'review', archived: true, updatedAt: 1 },
          ],
          operations: [
            { id: '3', title: 'Private operations item', stage: 'doing', archived: false, updatedAt: 3 },
          ],
        },
      })
    })
    const dashboard = slot('dashboard')
    await dashboard.getByText('April campaign', { exact: true }).waitFor()
    assert.equal(await dashboard.getByText('Archived campaign', { exact: true }).count(), 0)
    assert.equal(await dashboard.getByText('Private operations item', { exact: true }).count(), 0)
    const review = dashboard.locator('dl > div').filter({ hasText: 'In review' })
    assert.equal(await review.locator('dd').textContent(), '1')
    await dashboard.getByRole('button', { name: 'Refresh dashboard' }).click()
    await dashboard
      .getByRole('alert')
      .getByText(/last loaded activity/)
      .waitFor()
    assert.ok(await dashboard.getByText('April campaign', { exact: true }).isVisible())
    await slot('app').getByRole('button', { name: 'Open Operations' }).click()
    await slot('coding').getByRole('button', { name: 'Open Coding' }).click()
    assert.deepEqual(await page.evaluate(() => window.visits), ['operations', 'coding'])
    await page.evaluate((space) => window.selectSpace(space), routineSpace)
    await dashboard.getByText('Saved report', { exact: true }).waitFor()
    await slot('app').getByRole('button', { name: 'Open this workspace' }).click()
    assert.deepEqual(await page.evaluate(() => window.visits), ['operations', 'coding', routineSpace])
    assert.deepEqual(calls, [
      { path: '/api/desks', method: 'GET', body: null },
      { path: '/api/desks', method: 'GET', body: null },
      { path: '/api/desks/routines', method: 'POST', body: { action: 'open', space: routineSpace } },
    ])
  })
})
