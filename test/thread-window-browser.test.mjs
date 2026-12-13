import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function thread(t) {
  const browser = await chromium.launch().catch((error) => {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for thread history tests')
  })
  if (!browser) return
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 600 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { outputFiles } = await build({
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {Details} from './src/Details'
      import {useReplyTracking} from './src/office/unread'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      const root=createRoot(document.querySelector('.modal'))
      const w={id:'a',codex:'thread',name:'June',role:'Engineer',skin:1,chat:[]}
      const p={id:'cart',cwd:'/fixture',name:'Cart',workers:[w],messages:[],events:[],notes:[],issues:[],tasks:[]}
      window.calls=[]
      const log=(v)=>window.calls.push(v)
      function App({project,panel,foreground}) {
        useReplyTracking([project])
        return <Details p={project} panel={panel} foreground={foreground} open={log} close={log} act={(type,data)=>log({type,data})}/>
      }
      const row=i=>({id:'r'+i,role:i%2?'user':'agent',at:i,completedReply:!(i%2),
        text:i===2?'Ancient **blue** reply':'Step '+i+' — review the **subtotal** and delivery details.'})
      window.project=p
      let panel
      window.paint=(foreground=true)=>flushSync(()=>root.render(<App project={structuredClone(p)} panel={panel} foreground={foreground}/>))
      window.load=(count,options={})=>{
        panel={kind:'thread',id:'a',...options}
        w.chat=Array.from({length:count},(_,i)=>row(i))
        const start=performance.now()
        window.paint()
        document.querySelector('.rd-body').scrollHeight
        return performance.now()-start
      }
      window.append=(foreground=true)=>{
        const reply=row(w.chat.length)
        w.chat.push(reply)
        p.events.unshift({worker:'a',kind:'reply',id:'e'+reply.at,at:reply.at,ref:reply.id})
        window.paint(foreground)
      }
    `,
    },
  })
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="shade drawer panel-thread"><div role="dialog" class="modal"></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  t.after(() => assert.deepEqual(errors, []))
  const body = page.locator('.rd-body')
  const composer = page.getByLabel('Message June')
  const rows = body.locator('.rd-chat')
  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const unread = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('relay:reply:v1:["cart","a"]')).unread)
  return { page, body, composer, rows, settle, unread }
}

test('a long Chat opens at the latest reply and typing keeps the rendered history bounded', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, body, composer, rows } = ui
  const elapsed = await page.evaluate(() => window.load(5000))
  const count = await rows.count()
  await composer.focus()
  const typing = await composer.evaluate((el) => {
    const start = performance.now()
    for (const key of 'draft') document.execCommand('insertText', false, key)
    document.querySelector('.rd-body').scrollHeight
    return performance.now() - start
  })
  t.diagnostic(
    `5000 items, ${count} rendered, open ${elapsed.toFixed(1)} ms, five insertions ${typing.toFixed(1)} ms`,
  )
  assert.equal(await composer.inputValue(), 'draft')
  assert.ok(count > 0 && count <= 100)
  assert.equal(await rows.count(), count)
  assert.match(await rows.last().innerText(), /Step 4999/)
  const localized = await rows
    .last()
    .locator('.rd-muted.rd-fill[title]')
    .evaluate((el) => {
      const instant = new Date(4999)
      const clock = { hour: 'numeric', minute: '2-digit' }
      return [
        [el.title, el.textContent],
        [
          instant.toLocaleString([], { month: 'short', day: 'numeric', ...clock }),
          instant.toLocaleTimeString([], clock),
        ],
      ]
    })
  assert.deepEqual(localized[0], localized[1])
  assert.ok(await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2))
})

test('keyboard paging, fresh snapshots and Find keep the scrollback anchor and draft', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, body, composer, rows, settle, unread } = ui
  await page.evaluate(() => window.load(240))
  await composer.fill('Working draft')
  await composer.evaluate((el) => el.setSelectionRange(2, 7))
  const older = page.getByRole('button', { name: /Show older messages/ })
  await older.focus()
  await settle()
  const label = await rows.first().locator('.rd-md, .rd-chat-user').innerText()
  const original = body.getByText(label, { exact: true })
  const position = () =>
    original.evaluate(
      (el) => el.getBoundingClientRect().top - el.closest('.rd-body').getBoundingClientRect().top,
    )
  const start = await position()
  const count = await rows.count()
  await older.press('Enter')
  await settle()
  assert.ok((await rows.count()) > count)
  assert.ok(await original.evaluate((el) => document.activeElement === el.closest('.rd-chat')))
  assert.ok(Math.abs((await position()) - start) < 2)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.evaluate(() => window.append(false))
  await page.evaluate(() => window.paint())
  await settle()
  assert.ok(Math.abs((await position()) - start) < 2)
  assert.equal(await unread(), true)

  await composer.press('ControlOrMeta+f')
  const search = page.getByRole('textbox', { name: 'Find in chat' })
  await search.fill('Ancient blue reply')
  assert.equal(await page.locator('.rd-find-hit strong').innerText(), 'blue')
  await page.evaluate(() => window.paint())
  assert.equal(await page.locator('.rd-find-hit strong').innerText(), 'blue')
  await search.press('Escape')
  await settle()
  assert.equal(await composer.inputValue(), 'Working draft')
  assert.deepEqual(
    await composer.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
    [true, 2, 7],
  )
  assert.ok(Math.abs((await position()) - start) < 2)
  assert.equal(await unread(), true)
  assert.equal(await body.getByText('Ancient blue reply').count(), 0)
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await settle()
  assert.equal(await unread(), false)
  await page.getByRole('button', { name: 'Find in chat' }).click()
  await search.fill('Ancient blue reply')
  await page.getByRole('button', { name: 'Close find' }).click()
  await settle()
  assert.ok(await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2))
  assert.deepEqual(await page.evaluate(() => window.calls), [])
})

test('Quote reply places the caret on commit and leaves later selection and focus alone', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, rows, settle } = ui
  await page.evaluate(() => {
    window.project.workers[0].run = { key: 'active', turn: 'turn-id' }
    window.load(3)
  })
  const quote = rows.last().getByTitle('Quote reply')
  const text = '> June wrote\n> Ancient **blue** reply\n\n'
  // Select all as fill() does, after React commits the click but before the next frame.
  const initial = await quote.evaluate(async (button) => {
    button.focus()
    button.click()
    await Promise.resolve()
    const input = document.querySelector('textarea[aria-label="Message June"]')
    const state = [document.activeElement === input, input.value, input.selectionStart, input.selectionEnd]
    input.focus()
    input.select()
    return state
  })
  await settle()
  assert.deepEqual(await composer.evaluate((el) => [el.selectionStart, el.selectionEnd]), [0, text.length])
  assert.deepEqual(initial, [true, text, text.length, text.length])
  const steer = text + 'Keep the existing field labels.'
  await page.keyboard.insertText(steer)
  assert.equal(await composer.inputValue(), steer)
  await composer.press('Enter')
  await page.waitForFunction(() => window.calls.length === 1)
  const [{ type, data }] = await page.evaluate(() => window.calls)
  assert.equal(type, 'chat')
  assert.equal(data.text, steer)
  assert.equal(data.expectedTurnId, 'turn-id')
  assert.equal(await composer.inputValue(), '')

  await quote.evaluate(async (button) => {
    button.click()
    await Promise.resolve()
    button.focus()
  })
  await settle()
  assert.ok(await quote.evaluate((button) => document.activeElement === button))
})

test('a verified early fork reveals its exact reply without loading the entire gap', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, rows, composer, settle } = ui
  const text = 'Ancient **blue** reply'
  const digest = createHash('sha256').update(JSON.stringify(text)).digest('hex')
  await page.evaluate(
    (digest) =>
      window.load(5000, { source: 'r2', forkOrigin: { worker: 'a', turn: 't', item: 'r2', at: 10, digest } }),
    digest,
  )
  const highlighted = page.locator('.rd-chat.rd-highlight')
  await highlighted.waitFor()
  assert.equal(await highlighted.locator('strong').innerText(), 'blue')
  assert.ok(
    await highlighted.evaluate((el) => {
      const box = el.closest('.rd-body').getBoundingClientRect()
      const top = el.getBoundingClientRect().top
      return top >= box.top - 1 && top < box.bottom
    }),
  )
  const initial = await rows.count()
  assert.ok(initial < 200)
  const later = page.getByRole('button', { name: /Show later messages/ })
  await later.focus()
  await settle()
  const gap = await later.evaluate((el) => el.getBoundingClientRect().top)
  await later.press('Enter')
  await settle()
  assert.ok((await rows.count()) > initial)
  const inserted = await page.evaluate(() => document.activeElement.getBoundingClientRect().top)
  assert.ok(Math.abs(inserted - gap) < 2)
  assert.ok(await page.evaluate(() => document.activeElement.matches('.rd-chat')))
  await composer.fill('Keep this')
  await highlighted.getByTitle('Quote reply').click()
  await settle()
  assert.equal(await composer.inputValue(), 'Keep this\n\n> June wrote\n> ' + text + '\n\n')
  assert.ok(await composer.evaluate((el) => document.activeElement === el))
  await highlighted.getByRole('button', { name: 'New task from reply' }).click()
  await page.waitForFunction(() => window.calls.length)
  const [task] = await page.evaluate(() => window.calls)
  assert.equal(task.kind, 'task')
  assert.equal(task.contextDraft, text)
  assert.equal(task.replySource.item, 'r2')
  assert.equal(task.replySource.digest, digest)
})

test('closing Find keeps an old bookmark draft alive and short threads need no pagination', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, rows } = ui
  const older = page.getByRole('button', { name: /Show older messages/ })
  await page.evaluate(() => window.load(12))
  assert.equal(await rows.count(), 12)
  assert.equal(await older.count(), 0)
  await page.evaluate(() => window.load(220))
  assert.equal(await older.count(), 1)
  await composer.press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find in chat' }).fill('ancient blue')
  await page.locator('.rd-find-hit').getByTitle('Save to project brief').click()
  const editor = page.getByRole('textbox', { name: 'Save to project brief' })
  await editor.fill('Unsent finding')
  await page.getByRole('button', { name: 'Close find' }).click()
  assert.equal(await editor.inputValue(), 'Unsent finding')
  await page.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await older.count(), 1)
  assert.deepEqual(await page.evaluate(() => window.calls), [])
})

test('a growing tail stays bounded and keeps readers, focused actions and inline drafts mounted', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, rows, body, composer, settle } = ui
  const load = async (n) => {
    await page.evaluate((n) => window.load(n), n)
    await settle()
  }
  await load(0)
  for (const n of [60, 120, 500, 1000]) {
    await load(n)
    assert.ok((await rows.count()) < 120)
    assert.match(await rows.last().innerText(), new RegExp('Step ' + (n - 1)))
    assert.ok(await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2))
  }
  const first = rows.first()
  const focused = rows.filter({ hasText: 'Step 999 —' }).getByTitle('Quote reply')
  await focused.focus()
  const top = await focused.evaluate((el) => el.getBoundingClientRect().top)
  await load(1080)
  assert.ok(await focused.evaluate((el) => el === document.activeElement))
  assert.ok(Math.abs((await focused.evaluate((el) => el.getBoundingClientRect().top)) - top) < 2)
  await composer.focus()
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await settle()
  assert.ok((await rows.count()) < 120)
  await body.evaluate((el) => (el.scrollTop = 160))
  await settle()
  const before = await first.innerText()
  await load(1200)
  assert.equal(await first.innerText(), before)
  assert.equal(await body.evaluate((el) => el.scrollTop), 160)
  await first.getByTitle('Save to project brief').click()
  const note = page.getByRole('textbox', { name: 'Save to project brief' })
  await note.fill('Keep pending')
  await composer.focus()
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await settle()
  await load(1300)
  assert.equal(await note.inputValue(), 'Keep pending')
})

test('a late source becomes visible once and duplicate IDs cannot expand history or link peer receipts', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, rows, body, settle } = ui
  await page.evaluate(() => window.load(0, { source: 'r2' }))
  await page.evaluate(() => window.load(300, { source: 'r2' }))
  await settle()
  const highlighted = body.locator('.rd-highlight')
  assert.ok(
    await highlighted.evaluate((el) => {
      const view = el.closest('.rd-body').getBoundingClientRect()
      return el.getBoundingClientRect().top >= view.top - 1 && el.getBoundingClientRect().top < view.bottom
    }),
  )
  await body.evaluate((el) => (el.scrollTop = 500))
  await settle()
  await page.evaluate(() => window.paint(false))
  await page.evaluate(() => window.paint())
  assert.equal(await body.evaluate((el) => el.scrollTop), 500)

  await page.evaluate(() => {
    window.load(1000, { source: 'r4' })
    const p = window.project
    p.workers[0].chat[1].id = 'r940'
    const duplicate = {
      id: 'dup',
      from: 'a',
      to: 'b',
      kind: 'message',
      state: 'acted',
      at: 1001,
      text: 'ambiguous peer',
    }
    p.messages = [
      duplicate,
      { ...duplicate, to: 'c' },
      { ...duplicate, id: 'foreign' },
      { ...duplicate, id: 'foreign', from: 'd' },
      { ...duplicate, id: 'safe', text: 'exact peer' },
    ]
    window.paint()
  })
  assert.ok((await rows.count()) <= 120)
  assert.equal(await body.locator('.rd-outgoing').count(), 1)
  await page.evaluate(() => {
    window.project.messages.at(-1).at = 3
    window.load(1000, { source: 'safe' })
  })
  await settle()
  const exact = body.getByText('exact peer')
  assert.ok(
    await exact.evaluate((el) => {
      const body = el.closest('.rd-body').getBoundingClientRect()
      const top = el.getBoundingClientRect().top
      return top >= body.top - 1 && top < body.bottom
    }),
  )
  await exact.click()
  assert.deepEqual(await page.evaluate(() => window.calls), [{ kind: 'message', id: 'safe' }])
})

test('Find accepts early input, survives snapshots and can cancel before history mounts', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, body, rows, settle } = ui
  await page.evaluate(() => window.load(500))
  await composer.fill('Unsent')
  await body.evaluate((el) => (el.scrollTop = 640))
  await settle()
  const top = () => body.evaluate((el) => el.scrollTop)
  const original = await top()
  const visible = await rows.count()
  const search = page.getByRole('textbox', { name: 'Find in chat' })
  const status = page.locator('.rd-find [role=status]')

  // Interact in the first commit, before React can finish the deferred render.
  async function start(cancel) {
    await page.evaluate((cancel) => {
      window.early = new Promise((resolve) => {
        document.addEventListener('focusin', function ready({ target }) {
          if (!target.matches('.rd-find input')) return
          document.removeEventListener('focusin', ready)
          queueMicrotask(() => {
            document.execCommand('insertText', false, 'review the subtotal')
            window.paint()
            const state = {
              rows: document.querySelectorAll('.rd-chat').length,
              status: document.querySelector('.rd-find [role=status]').textContent,
              focused: document.activeElement === target,
              disabled: document.querySelector('[aria-label="Next match"]').disabled,
            }
            if (cancel)
              target.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
              )
            resolve(state)
          })
        })
      })
    }, cancel)
    await composer.press('ControlOrMeta+f')
    assert.deepEqual(await page.evaluate(() => window.early), {
      rows: visible,
      status: 'Loading…',
      focused: true,
      disabled: true,
    })
  }
  await start(true)
  await settle()
  assert.equal(await search.count(), 0)
  assert.equal(await rows.count(), visible)
  assert.equal(await top(), original)
  assert.ok(await composer.evaluate((el) => el === document.activeElement))

  await start(false)
  await status.filter({ hasText: /^1 of 249$/ }).waitFor({ timeout: 4000 })
  assert.equal(await search.inputValue(), 'review the subtotal')
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  await search.press('Enter')
  assert.equal(await status.innerText(), '2 of 249')
  await page.evaluate(() => window.append())
  assert.equal(await status.innerText(), '2 of 250')
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  await search.press('Shift+Enter')
  assert.equal(await status.innerText(), '1 of 250')
  await search.press('Escape')
  await settle()
  assert.equal(await top(), original)
  assert.equal(await composer.inputValue(), 'Unsent')
  assert.deepEqual(await page.evaluate(() => window.calls), [])
})

test('returning to the bottom after repeated paging follows new arrivals again', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, body, rows, settle } = ui
  await page.evaluate(() => window.load(500))
  const older = page.getByRole('button', { name: /Show older messages/ })
  const initial = await rows.count()
  for (let i = 1; i <= 3; i++) {
    await older.focus()
    await settle()
    await older.press('Enter')
    await settle()
    assert.equal(await rows.count(), initial * (i + 1))
  }
  const anchor = () => body.evaluate((el) => [el.scrollTop, document.activeElement.textContent])
  const before = await anchor()
  await page.evaluate(() => window.append(false))
  await page.evaluate(() => window.paint())
  await settle()
  assert.deepEqual(await anchor(), before)

  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await settle()
  await page.evaluate(() => window.append())
  await settle()
  assert.ok(await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2))
  await page.evaluate(() => window.load(1000))
  await settle()
  assert.ok((await rows.count()) < initial * 2)
  assert.match(await rows.last().innerText(), /Step 999/)
  await page.keyboard.press('ControlOrMeta+f')
  assert.equal(await page.getByRole('textbox', { name: 'Find in chat' }).count(), 1)
  await page.keyboard.press('Escape')
  await settle()
  assert.ok((await rows.count()) < initial * 2)
})

test('Find keeps historical actions bound to the latest draft, permissions and thread', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, body, composer } = ui
  await page.evaluate(() => window.load(160))
  await composer.press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find in chat' }).fill('Ancient')
  const hit = body.locator('.rd-find-hit')
  const fork = hit.getByTitle('Fork from this reply')
  const cite = hit.getByTitle('New task from reply')
  await fork.waitFor()
  assert.equal(await cite.count(), 1)

  await page.evaluate(() => {
    const w = window.project.workers[0]
    w.chat[2].text = 'Ancient **green** reply'
    w.chat[2].completedReply = false
    window.paint()
  })
  assert.equal(await hit.locator('strong').innerText(), 'green')
  assert.equal(await fork.count(), 0)
  assert.equal(await cite.count(), 0)
  await page.evaluate(() => {
    window.project.workers[0].chat[2].completedReply = true
    window.paint()
  })
  await fork.waitFor()
  // These updates leave every displayed field on the matching row unchanged.
  await composer.fill('Keep my draft')
  await page.evaluate(() => {
    const w = window.project.workers[0]
    w.codex = 'current-thread'
    w.branch = 'review'
    window.paint()
  })
  await hit.getByTitle('Quote reply').click()
  assert.equal(await composer.inputValue(), 'Keep my draft\n\n> June wrote\n> Ancient **green** reply\n\n')
  await fork.click()
  assert.deepEqual(await page.evaluate(() => window.calls), [
    {
      kind: 'worker',
      worker: 'a',
      replyFork: {
        project: 'cart',
        worker: 'a',
        name: 'June',
        codex: 'current-thread',
        cwd: '/fixture',
        branch: 'review',
        item: 'r2',
        text: 'Ancient **green** reply',
        at: 2,
      },
    },
  ])
})

test('Find promotes distant rendered matches and keeps search, source and editing state intact', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, body, composer, settle } = ui
  await page.evaluate(() => {
    window.load(1000, { source: 'r100' })
    const p = window.project,
      w = p.workers[0]
    w.chat[30].text = 'Early **tracked** `marker`'
    w.chat[400].text = 'Middle **tracked** `marker`'
    w.chat[550].text = '{"draft":"tracked marker"}'
    w.chat[600].text = '{"private":"unreviewed JSON"}'
    p.tasks.push({
      id: 'plan',
      worker: 'a',
      title: 'Plan',
      status: 'blocked',
      planOnly: true,
      attempts: [{ id: 'aborted', worker: 'a', startedAt: 540, endedAt: 555 }],
      proposal: { message: 'r600', worker: 'a', goal: 'Plan tracked marker', steps: [] },
    })
    p.workers.push({ id: 'b', name: 'Alex', role: 'QA', skin: 2, chat: [] })
    p.messages.push({
      id: 'receipt',
      from: 'b',
      to: 'a',
      state: 'received',
      kind: 'message',
      text: 'Peer tracked marker',
      at: 785,
      receivedAt: 785,
    })
    window.paint()
  })
  const hit = body.locator('.rd-find-hit')
  const search = page.getByRole('textbox', { name: 'Find in chat' })
  const status = page.locator('.rd-find [role=status]')
  const source = body.locator('.rd-highlight')
  await composer.fill('My draft')
  await composer.evaluate((el) => el.setSelectionRange(1, 5, 'backward'))
  await source.evaluate((el) => {
    window.sourceRow = el
    el.scrollIntoView({ block: 'center' })
  })
  await settle()
  const position = () => source.evaluate((el) => el.getBoundingClientRect().top)
  const before = await position()
  await composer.press('ControlOrMeta+f')
  await search.fill('tracked marker')
  await status.filter({ hasText: /^1 of 4$/ }).waitFor({ timeout: 4000 })
  async function current(text, count) {
    assert.equal(await status.innerText(), count)
    assert.ok((await hit.innerText()).includes(text))
    assert.ok(
      await hit.evaluate((el) => {
        const range = [...CSS.highlights.get('thread-find')][0]
        const r = range.getBoundingClientRect()
        const b = el.closest('.rd-body').getBoundingClientRect()
        return (
          range.toString() === 'tracked marker' &&
          el.contains(range.startContainer) &&
          r.bottom > b.top &&
          r.top < b.bottom &&
          r.width > 0 &&
          window.sourceRow.isConnected
        )
      }),
    )
    assert.ok((await body.locator('[data-find-row]:visible').count()) < 200)
  }
  await current('Early', '1 of 4')
  await search.press('Enter')
  await current('Middle', '2 of 4')
  await hit.getByTitle('Save to project brief').click()
  const note = page.getByRole('textbox', { name: 'Save to project brief' })
  await note.fill('My finding')
  await search.press('Enter')
  await current('Plan', '3 of 4')
  await hit.getByText('Review proposal').press('Enter')
  await search.press('Enter')
  await current('Peer', '4 of 4')
  await hit.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { kind: 'task', id: 'plan' },
    { kind: 'message', id: 'receipt' },
  ])
  await page.evaluate(() => {
    window.project.workers[0].chat.at(-1).text = 'Last tracked marker'
    window.paint()
  })
  await current('Peer', '4 of 5')
  assert.ok(await hit.evaluate((el) => el === document.activeElement))
  await search.press('Shift+Enter')
  await current('Plan', '3 of 5')
  await search.press('Shift+Enter')
  await current('Middle', '2 of 5')
  assert.equal(await note.inputValue(), 'My finding')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await current('Middle', '2 of 5')
  // Selecting a formatted word invokes the plain-text excerpt picker.
  await hit.locator('strong').evaluate((el) => window.getSelection().selectAllChildren(el))
  await hit.getByTitle('New task from reply').click()
  const picker = page.getByLabel('Original reply')
  await picker.waitFor({ timeout: 3000 })
  await search.press('Enter')
  await current('Plan', '3 of 5')
  await search.press('Shift+Enter')
  await current('Middle', '2 of 5')
  await picker.press('Escape')
  await current('Middle', '2 of 5')
  assert.equal(await picker.count(), 0)
  await search.fill('unreviewed JSON')
  assert.equal(await status.innerText(), 'No matches')
  await search.press('Escape')
  await settle()
  assert.ok(Math.abs((await position()) - before) < 2)
  assert.deepEqual(
    await composer.evaluate((el) => [
      el === document.activeElement,
      el.value,
      el.selectionStart,
      el.selectionEnd,
      el.selectionDirection,
    ]),
    [true, 'My draft', 1, 5, 'backward'],
  )
})

test('a hidden code hit scrolls to its exact range and keyboard expansion keeps its place', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, body, settle } = ui
  await page.evaluate(() => {
    window.load(600)
    window.project.workers[0].chat[244].text = '```\n' + 'x'.repeat(120) + 'far code\n```'
    window.paint()
  })
  await composer.press('ControlOrMeta+f')
  const field = page.getByRole('textbox', { name: 'Find in chat' })
  await field.fill('far code')
  const pre = body.locator('.rd-find-hit pre')
  await pre.waitFor({ timeout: 4000 })
  assert.ok(
    await pre.evaluate((el) => {
      const r = [...CSS.highlights.get('thread-find')][0].getBoundingClientRect()
      const b = el.getBoundingClientRect()
      return el.scrollLeft > 0 && r.left >= b.left && r.right <= b.right + 1
    }),
  )
  const gap = body.getByRole('button', { name: /Show full chat/ }).last()
  await gap.focus()
  await settle()
  const before = await gap.evaluate((el) => el.getBoundingClientRect().top)
  await gap.press('Enter')
  await settle()
  assert.equal(await gap.count(), 0)
  assert.ok(
    await page.evaluate((y) => {
      const el = document.activeElement
      return el.textContent.includes('Step 275') && Math.abs(el.getBoundingClientRect().top - y) < 2
    }, before),
  )
  await page.keyboard.press('Escape')
  await settle()
  assert.equal(await body.locator('[data-find-row]').count(), 60)
  assert.ok(await composer.evaluate((el) => el === document.activeElement))
})

test('a changing Find hit never unmounts the focused action on the previous page', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, body } = ui
  await page.evaluate(() => {
    window.load(660)
    const chat = window.project.workers[0].chat
    chat[80].text = 'First target'
    chat[480].text = 'Second target'
    window.paint()
  })
  await composer.press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find in chat' }).fill('target')
  const hit = body.locator('.rd-find-hit')
  await hit.getByText('First target').waitFor({ timeout: 4000 })
  await hit.getByTitle('Quote reply').focus()
  const retained = await page.evaluate(() => {
    const control = document.activeElement
    window.project.workers[0].chat[80].text = 'Superseded'
    window.paint()
    return control.isConnected && control === document.activeElement
  })
  assert.ok(retained)
  assert.equal(await hit.locator('.rd-md').innerText(), 'Second target')
  assert.equal(await page.locator('.rd-find [role=status]').innerText(), '1 of 1')
  await page.keyboard.press('Escape')
  assert.ok(await composer.evaluate((el) => el === document.activeElement))
})

test('Find keeps keyboard focus when a snapshot crosses the full chat threshold or retires a gap', async (t) => {
  const ui = await thread(t)
  if (!ui) return
  const { page, composer, body, settle } = ui
  const find = page.getByRole('textbox', { name: 'Find in chat' })
  const hit = body.locator('.rd-find-hit')
  await page.evaluate(() => window.load(300))
  await composer.press('ControlOrMeta+f')
  await find.fill('Ancient')
  await hit.getByTitle('Quote reply').focus()
  await settle()
  assert.ok(
    await page.evaluate(() => {
      const before = document.activeElement
      window.append()
      return before.isConnected && document.activeElement === before
    }),
  )
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    window.load(660)
    const chat = window.project.workers[0].chat
    chat[80].text = 'First target'
    chat[480].text = 'Second target'
    window.paint()
  })
  await composer.press('ControlOrMeta+f')
  await find.fill('target')
  await hit.getByText('First target').waitFor({ timeout: 4000 })
  await body
    .getByRole('button', { name: /Show full chat/ })
    .last()
    .focus()
  await page.evaluate(() => {
    window.project.workers[0].chat[80].text = 'Superseded'
    window.paint()
  })
  await hit.getByText('Second target').waitFor({ timeout: 4000 })
  assert.ok(await find.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  assert.ok(await composer.evaluate((el) => el === document.activeElement))
})
