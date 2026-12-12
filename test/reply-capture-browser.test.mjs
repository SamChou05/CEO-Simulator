import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const reply = (id, text) => ({ id, text, role: 'agent', completedReply: true })
const ari = { id: 'ari', name: 'Ari', role: 'Reviewer', skin: 0 }
const project = { id: 'demo-project', name: 'Example', events: [], issues: [], messages: [], notes: [] }
const repeated = 'repeat 🦊\r\nagain'
const raw = [
  '  Intro **bold** with [link](https://example.invalid/)',
  'Choose  this 🦉 here.',
  repeated,
  repeated + '  ',
].join('\r\n\r\n')

function expected(item, original, text = original, start = original.indexOf(text)) {
  return {
    kind: 'task',
    worker: ari.id,
    evidenceKind: 'reply',
    contextDraft: text,
    replySource: {
      project: project.id,
      worker: ari.id,
      item,
      start,
      end: start + text.length,
      digest: createHash('sha256').update(JSON.stringify(original)).digest('hex'),
    },
  }
}

// Select rendered text using real text nodes. Markdown and cross-bubble
// selections should lead to an explicit review of the original source.
async function select(page, first, last = first) {
  await page.locator('.rd-chat .rd-md').evaluateAll(
    (bodies, [first, last]) => {
      const nodes = []
      for (const body of bodies) {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) nodes.push(walker.currentNode)
      }
      const from = nodes.find((node) => node.data.includes(first))
      const to = nodes.find((node) => node.data.includes(last))
      const range = document.createRange()
      range.setStart(from, from.data.indexOf(first))
      range.setEnd(to, to.data.indexOf(last) + last.length)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    },
    [first, last],
  )
}

test('a thread captures exactly one completed agent reply as a task reference', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for reply capture checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { Details } from './src/Details'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        localStorage.setItem('relay:send', 'mod')
        window.panels = []
        window.actions = []
        const open = panel => window.panels.push(panel)
        const act = async (type, data) => window.actions.push({ type, data })
        window.show = p => flushSync(() => root.render(
          <Details p={p} panel={{kind:'thread', id:'ari'}} open={open} act={act} />
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const bundle = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text

  async function thread(t, chat, worker = {}, tasks = []) {
    const page = await browser.newPage({
      offline: true,
      hasTouch: true,
      isMobile: true,
      viewport: { width: 375, height: 760 },
    })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(4000)
    const origin = 'https://relay.invalid/'
    const body = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <div class="shade drawer panel-thread"><div class="modal"></div></div>`
    await page.route('**/*', (route) =>
      route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body }) : route.abort(),
    )
    await page.goto(origin)
    await page.addStyleTag({ content: bundle('.css') })
    await page.addScriptTag({ content: bundle('.js') })
    function show(rows, overrides = {}) {
      const chat = rows.map((row, at) => ({ ...row, at: at + 1 }))
      const workers = [{ ...ari, ...worker, ...overrides, chat }]
      return page.evaluate((p) => window.show(p), { ...project, tasks, workers })
    }
    await show(chat)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const capture = button('New task from reply')
    const picker = page.getByLabel('Original reply', { exact: true })
    const accept = button('Use selection')
    const range = async (start, end) => {
      await picker.focus()
      await picker.evaluate((el, [a, b]) => el.setSelectionRange(a, b), [start, end])
    }
    const opened = async (panel) => {
      await page.waitForFunction(() => window.panels.length > 0)
      assert.deepEqual(await page.evaluate(() => window.panels.splice(0)), [panel])
    }
    t.after(async () => {
      try {
        assert.deepEqual(errors, [])
        assert.deepEqual(await page.evaluate(() => [window.panels, window.actions]), [[], []])
      } finally {
        await page.close()
      }
    })
    return { page, show, button, capture, picker, accept, range, opened }
  }

  await t.test('filters replies and preserves Quote, Queue next and modified Enter', async (t) => {
    const rows = [
      { ...reply('user', 'User message'), role: 'user' },
      { ...reply('peer', 'Other agent'), role: 'peer' },
      { id: 'old', role: 'agent', text: 'Legacy response' },
      { ...reply('live', 'Still streaming'), completedReply: false },
      reply('blank', '   '),
      reply('proposal', 'Plan data'),
      { ...reply('historical', 'Past plan'), planningReply: true },
      reply('draft', 'In progress'),
      reply('source', raw),
    ]
    const plan = {
      id: 'task',
      worker: 'ari',
      status: 'completed',
      proposal: { message: 'proposal', goal: 'Plan', steps: [] },
    }
    const run = { turn: 'active', planningMessage: 'draft' }
    const { page, show, capture, button, opened } = await thread(t, rows, { run }, [plan])
    assert.equal(await capture.count(), 1)
    const input = page.getByLabel('Message Ari')
    await button('Queue next').click()
    await input.fill('My queued draft')
    await input.press('Enter')
    assert.equal(await input.inputValue(), 'My queued draft\n')
    const saved = () => page.evaluate(() => localStorage.getItem('relay:draft:demo-project:ari'))
    const before = await saved()
    assert.ok(before.includes('My queued draft'))
    await capture.click()
    await opened(expected('source', raw))
    assert.equal(await saved(), before)
    assert.equal(await button('Queue next').getAttribute('aria-pressed'), 'true')
    await select(page, 'this 🦉')
    await page.locator('.rd-chat').filter({ hasText: 'Intro' }).getByTitle('Quote reply').click()
    assert.equal(await input.inputValue(), 'My queued draft\n\n> Ari wrote\n> this 🦉\n\n')
    await show(rows, { archived: true, run: undefined })
    assert.equal(await capture.count(), 0)
  })

  await t.test('captures a unique plain selection with exact spaces and original offsets', async (t) => {
    const plain = 'Before 🐈\r\n\r\nChoose  this 🦉 here.'
    const { page, capture, opened } = await thread(t, [reply('source', plain)])
    const slice = '  this 🦉 '
    await select(page, slice)
    await capture.tap()
    await opened(expected('source', plain, slice))
  })

  await t.test('hides unmarked JSON only during the source worker’s failed plan', async (t) => {
    const body = '  {"goal":"Plan","steps":[]}'
    const attempt = { id: 'failed', worker: 'ari', startedAt: 1, endedAt: 1 }
    const tasks = [{ id: 'task', planOnly: true, attempts: [attempt] }]
    const rows = [reply('plan', body), reply('regular', body)]
    const { capture, opened } = await thread(t, rows, {}, tasks)
    assert.equal(await capture.count(), 1)
    await capture.click()
    await opened(expected('regular', body))
  })

  await t.test('a second rendered match or the wrong item never substitutes another excerpt', async (t) => {
    const text = '&#80;atch\n\nPatch'
    const rows = [reply('one', text), reply('two', 'Patch')]
    const { page, capture, picker, show } = await thread(t, rows)
    await select(page, 'Patch')
    await capture.first().tap()
    await picker.waitFor()
    assert.equal(await picker.inputValue(), text)
    await picker.press('Escape')
    await picker.waitFor({ state: 'detached' })

    await select(page, 'Patch')
    await capture.last().click()
    await picker.waitFor()
    assert.equal(await picker.inputValue(), 'Patch')
    await show([...rows, reply('three', 'Later reply')])
    assert.ok(await picker.isVisible())
    await show([rows[0], reply('two', 'Now different')])
    await picker.waitFor({ state: 'detached' })

    // The only literal "Patch" occurs in a hidden link target, not in the
    // visible paragraph. Its offsets must never become the citation.
    const hidden = '[hidden]: https://example.invalid/Patch\n\n&#80;atch'
    await show([reply('hidden', hidden)])
    await select(page, 'Patch')
    await capture.click()
    await picker.waitFor()
    assert.equal(await picker.inputValue(), hidden)
  })

  await t.test('rich, cross-reply and ambiguous selections require the raw picker', async (t) => {
    const { page, capture, picker, button, accept, range, opened } = await thread(t, [
      reply('source', raw),
      reply('next', 'Second reply'),
    ])
    for (const [from, to] of [['bold'], ['link'], ['Intro', 'bold'], ['Intro', 'Second reply']]) {
      await select(page, from, to)
      await capture.first().click()
      await picker.waitFor()
      assert.equal(await picker.inputValue(), raw.replaceAll('\r\n', '\n'))
      await button('Cancel').click()
      await picker.waitFor({ state: 'detached' })
    }
    await select(page, 'repeat')
    await capture.first().click()
    assert.ok(await picker.evaluate((el) => el.readOnly))
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await picker.evaluate((el) => {
        const box = el.closest('.rd-box')
        return [box, el, ...box.querySelectorAll('button')].every((node) => {
          const { left, right } = node.getBoundingClientRect()
          return left >= 0 && right <= innerWidth
        })
      })
      assert.ok(fits, 'picker at ' + width + 'px')
    }
    const normalized = await picker.inputValue()
    const emoji = normalized.indexOf('🦊')
    for (const [start, end] of [
      [0, 0],
      [0, 2],
      [emoji, emoji + 1],
      [emoji + 1, emoji + 2],
    ]) {
      await range(start, end)
      await accept.click()
      assert.ok(await picker.isVisible())
    }
    const start = normalized.lastIndexOf('repeat')
    await range(start, start + repeated.replace('\r\n', '\n').length)
    await accept.click()
    await opened(expected('source', raw, repeated, raw.lastIndexOf(repeated)))
  })

  await t.test('oversized evidence can be reduced to a short exact excerpt', async (t) => {
    const text = '界'.repeat(33000) + ' end'
    const { page, capture, picker, button, range, accept, opened } = await thread(t, [reply('large', text)])
    await capture.click()
    await picker.waitFor()
    await button('Cancel').click()
    await select(page, text.slice(0, -4))
    await capture.click()
    await picker.waitFor()
    await range(0, text.length)
    await accept.click()
    assert.ok(await picker.isVisible())
    await range(text.length - 3, text.length)
    await accept.click()
    await opened(expected('large', text, 'end'))
  })

  await t.test('a changed reply cancels an in-flight digest', async (t) => {
    const { page, show, capture } = await thread(t, [reply('source', raw)])
    await page.evaluate(() => {
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      crypto.subtle.digest = async (...args) => {
        const hash = await digest(...args)
        await new Promise((resolve) => {
          window.release = resolve
        })
        return hash
      }
    })
    await capture.click()
    await page.waitForFunction(() => !!window.release)
    await show([reply('source', 'Replacement')])
    await page.evaluate(() => {
      window.release()
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
  })
})
