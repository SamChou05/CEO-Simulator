import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { Details } from './src/Details'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'

      const root = createRoot(document.querySelector('.modal'))
      const agent = {id:'a', name:'June', role:'Engineer', skin:1, chat:[], run:{turn:'turn'}}
      for(let i=0;i<45;i++) {
        const text = i === 12 ? 'Test **Case** [v2]' : i === 33 ? 'test case [v2] twice, Test Case [v2]' : 'Step ' + i
        agent.chat.push({ id:'r'+i, at:i, role:i%2 ? 'user' : 'agent', text })
      }
      const events = Array.from({ length:30 }, (_,i)=>({
        worker:'a', id:'e'+i, at:40-i, kind:'command', text:'npm test #' + i,
        detail:i===18?'line\\n'.repeat(140)+'Trace[42] timeout':'ok'
      }))
      events.push({worker:'b',id:'hidden',at:0,kind:'file',text:'Trace[42]'})
      const p = { id:'cart',name:'Cart',workers:[agent, {id:'b',name:'Peer',skin:2,chat:[]}],
        messages:[{id:'peer',from:'b',to:'a',kind:'message',state:'received',at:28,text:'cart '.repeat(90)+'End of handoff'}],
        events, notes:[], issues:[], tasks:[] }
      window.globals=[]
      window.addEventListener('keydown',e=>{
        if(!e.defaultPrevented && (e.key==='Escape' || e.key==='k' || e.key==='f')) {
          e.preventDefault()
          window.globals.push(e.key)
        }
      })
      window.calls=[]
      const log = (...args) => window.calls.push(args)
      window.paint = (current=true) => flushSync(() => root.render(<Details
        p={structuredClone(p)} panel={{kind:'thread',id:'a',source:window.eventSource}} foreground={current}
        act={log} close={log} open={log} />))
      window.prepend = () => {
        events.unshift({worker:'a',id:'event',at:100,kind:'file',text:'Trace[42] received'})
        window.paint()
      }
      window.observe = ({run,current=true,demo=false,permission=false,activityStale=false}) => {
        agent.run=run
        p.demo=demo
        p.activityStale=activityStale
        p.issues=permission?[{id:'permit',kind:'permission',task:'t',worker:'a',title:'Allow checks?'}]:[]
        events[0]={worker:'a',id:'old',at:200,kind:'command',text:'Command finished',detail:'private argument'}
        window.paint(current)
      }
      window.stream = () => {
        agent.chat.at(-1).text += ' Test case [v2] ' + 'stream '.repeat(80)
        events.unshift({worker:'a', id:'new', at:99, kind:'file', text:'Trace[42] file'})
        window.paint()
      }
      window.paint()
    `,
    },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style>
    <div class="shade drawer panel-thread"><div class="modal" role="dialog" tabindex="-1"></div></div>
    <script>${output('.js')}</script>`
}

async function openThread(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run thread find tests')
  }
  t.after(() => browser.close())
  const html = await harness()
  const home = 'https://relay.invalid/'
  const errors = []
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === home) return route.fulfill({ contentType: 'text/html', body: html })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(home)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const composer = page.getByLabel('Message June')
  const body = page.locator('.rd-body')
  const scroll = () => body.evaluate((el) => el.scrollTop)
  const bottom = () => body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  return { page, errors, button, composer, body, scroll, bottom }
}

test('Thread find navigates rendered messages and activity without moving drafts or sending anything', async (t) => {
  const ui = await openThread(t)
  if (!ui) return
  const { page, errors, button, composer, body, scroll, bottom } = ui
  const status = page.locator('.rd-find [role=status]')
  const hit = page.locator('.rd-find-hit')
  const input = page.getByRole('textbox', { name: 'Find in chat' })
  const draft = 'Keep this unique composer draft'
  await composer.fill(draft)
  await composer.evaluate((el) => el.setSelectionRange(5, 10))
  await body.evaluate((el) => (el.scrollTop = 200))
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const start = await scroll()
  await composer.press('ControlOrMeta+f')
  await input.fill('unique composer')
  assert.equal(await status.innerText(), 'No matches')
  await input.press('ControlOrMeta+k')
  assert.ok(await button('Next match').isDisabled())
  await input.fill('test case [V2]')
  assert.equal(await status.innerText(), '1 of 2')
  assert.equal(await hit.locator('strong').innerText(), 'Case')
  assert.equal(
    await page.evaluate(() => [...CSS.highlights.get('thread-find')][0].toString()),
    'Test Case [v2]',
  )
  assert.ok((await scroll()) > start)
  await input.press('Enter')
  assert.equal(await status.innerText(), '2 of 2')
  assert.match(await hit.innerText(), /twice/)
  const position = await scroll()
  await page.evaluate(() => window.stream())
  assert.equal(await status.innerText(), '2 of 3')
  assert.match(await hit.innerText(), /twice/)
  assert.equal(await scroll(), position)
  await input.press('Shift+Enter')
  assert.equal(await status.innerText(), '1 of 3')
  await button('Previous match').click()
  assert.equal(await status.innerText(), '3 of 3')
  await button('Next match').click()
  assert.equal(await status.innerText(), '1 of 3')
  await input.fill('end OF handoff')
  assert.ok(await hit.locator('.rd-preview').evaluate((el) => el.scrollHeight === el.clientHeight))
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await input.press('Escape')
  assert.equal(await scroll(), start)
  assert.equal(await input.count(), 0)
  assert.equal(await hit.count(), 0)
  assert.equal(await composer.inputValue(), draft)
  assert.deepEqual(
    await composer.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
    [true, 5, 10],
  )

  await button('Activity').click()
  await button('Find in activity').click()
  const activity = page.getByRole('textbox', { name: 'Find in activity' })
  await activity.fill('trace[42]')
  assert.equal(await status.innerText(), '1 of 2')
  await activity.press('Enter')
  assert.equal(await status.innerText(), '2 of 2')
  assert.ok(await hit.locator('details').evaluate((el) => el.open))
  await page.evaluate(() => window.prepend())
  assert.equal(await status.innerText(), '3 of 3')
  assert.ok(await hit.locator('details').evaluate((el) => el.open))
  assert.ok(
    await body.evaluate((el) => {
      const range = [...CSS.highlights.get('thread-find')][0].getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return range.top >= box.top && range.bottom <= box.bottom
    }),
  )
  await button('Close find').click()
  assert.equal(await page.locator('details[open]').count(), 0)
  await button('Find in activity').click()
  await activity.fill('npm test')
  await button('Tasks').click()
  assert.equal(await page.getByRole('search').count(), 0)
  assert.equal(await hit.count(), 0)
  await button('Chat').click()
  assert.ok((await bottom()) < 2)
  await button('Find in chat').click()
  await input.fill('Step 3')
  await input.press('Escape')
  assert.ok((await bottom()) < 2)
  await page.evaluate(() =>
    localStorage.setItem('relay:prefs', JSON.stringify({ keys: { palette: 'mod+f' } })),
  )
  await composer.press('ControlOrMeta+f')
  assert.equal(await input.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.globals), ['k', 'f'])
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  assert.deepEqual(errors, [])
})

test('Chat reflects only current operations, preserves the reading position and opens the top of Activity', async (t) => {
  const ui = await openThread(t)
  if (!ui) return
  const { page, errors, button, composer, body, scroll, bottom } = ui
  const link = page.locator('.rd-turn-link')
  const state = page.locator('.rd-turn-state')
  const run = { turn: 'turn', task: 't', key: 'run' }
  const observed = ['command', 'tool', 'file', 'lookup', 'message', 'search'].map((kind, i) => ({
    kind,
    count: i ? 1 : 2,
    since: 1000 + i,
    argument: 'private argument',
  }))
  const publish = async (data) => {
    await page.evaluate((data) => window.observe(data), data)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  }
  const full = () => ({ ...run, activity: observed })
  await publish({ run })
  assert.equal(await link.innerText(), 'June is working…')
  assert.equal(await page.locator('.rd-spin').count(), 0)
  await composer.fill('Keep draft')
  await publish({ run: full() })
  assert.ok((await bottom()) < 2)
  assert.match(await link.innerText(), /Open now · 2 commands, 1 tool call/)
  assert.doesNotMatch(await link.innerHTML(), /private|Command finished/)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await body.evaluate((el) => (el.scrollTop = 160))
  await publish({ run: full() })
  const start = await scroll()
  await publish({ run, current: false })
  await publish({ run: full(), current: false })
  await publish({ run })
  assert.equal(await scroll(), start)
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await publish({ run })
  await publish({ run: full(), current: false })
  await publish({ run: full() })
  assert.ok((await bottom()) < 2)
  await link.press('Enter')
  assert.equal(await scroll(), 0)
  assert.ok(await button('Activity').evaluate((el) => el === document.activeElement))
  assert.match(await state.innerText(), /Open now · 2 commands, 1 tool call/)
  assert.doesNotMatch(await state.innerHTML(), /Command finished|private/)
  await body.getByText('Recorded events', { exact: true }).waitFor()
  await body.getByText('Command finished', { exact: true }).waitFor()
  assert.equal(await body.locator('details[open]').count(), 0)
  await publish({ run: full(), activityStale: true })
  assert.equal(await state.innerText(), 'Live activity unavailable · reconnecting')
  await publish({ run: full(), current: false })
  assert.equal(await state.getAttribute('role'), null)
  await publish({ run: { ...full(), finishing: true } })
  assert.equal(await state.innerText(), 'Recording results')
  await button('Chat').click()
  assert.equal(await composer.inputValue(), 'Keep draft')
  assert.equal(await link.innerText(), 'Recording results')
  await publish({ run: full(), activityStale: true })
  assert.equal(await link.innerText(), 'Live activity unavailable · reconnecting')
  assert.doesNotMatch(await link.innerHTML(), /commands|tool call/)
  await publish({ run: full() })
  assert.match(await link.innerText(), /2 commands, 1 tool call \+4/)
  assert.match(await link.getAttribute('aria-description'), /1 web search/)
  await page.evaluate(() => {
    window.eventSource = 'old'
    window.paint()
  })
  await button('Activity').click()
  assert.equal(await body.locator('details[open]').count(), 1)
  await button('Chat').click()
  await link.press('Enter')
  assert.equal(await body.locator('details[open]').count(), 0)
  assert.equal(await scroll(), 0)
  await button('Chat').click()
  await publish({ run: full(), permission: true })
  assert.equal(await link.count(), 0)
  await button('Allow checks?').waitFor()
  await publish({ run: full(), demo: true })
  assert.equal(await link.count(), 0)
  await button('Activity').click()
  assert.equal(await state.count(), 0)
  await body.getByText('Simulated events', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  assert.deepEqual(errors, [])
})
