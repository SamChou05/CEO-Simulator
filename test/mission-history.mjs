// Opt in with node --test test/mission-history.mjs. Synthetic, production-mode
// Chromium render timings, not network latency or human decision times.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'esbuild'

function history(total, linked, stages) {
  const workers = ['a', 'b'].map((id) => ({
    id,
    name: id.toUpperCase(),
    role: 'Developer',
    missionVersion: id + '-v1',
    accountId: id === 'a' ? 'work' : 'default',
  }))
  const tasks = Array.from({ length: stages }, (_, i) => ({
    id: 'stage' + i,
    worker: i === stages - 1 ? 'a' : 'b',
    status: i === stages - 1 ? 'queued' : 'completed',
    at: 1,
    title: 'Stage ' + (i + 1),
    deps: [],
  }))
  const last = tasks.at(-1).id
  const steps = tasks.map((t) => ({ task: t.id }))
  tasks.push({ id: 'outside', worker: 'b', title: 'Other work', status: 'completed', at: 1, deps: [] })
  // Bury the pending reply under recent routine traffic on the final stage.
  // Only this exchange should have an account recovery action.
  const backlog = stages > 1 ? 450 : 0
  const messages = Array.from({ length: total - 2 }, (_, i) => ({
    id: 'm' + i,
    from: 'b',
    to: 'a',
    task: i < linked - 2 ? tasks[i % stages].id : 'outside',
    kind: 'message',
    text: 'Status update ' + i,
    at: total - i + (i < backlog ? 2 : 0),
    actedAt: total - i + 1 + (i < backlog ? 2 : 0),
    state: 'acted',
  }))
  messages.splice(
    backlog,
    0,
    {
      id: 'return',
      from: 'b',
      to: 'a',
      replyTo: 'q',
      resume: last,
      kind: 'message',
      text: 'The exact reply',
      state: 'sent',
      at: total + 2 - backlog,
    },
    {
      id: 'q',
      from: 'a',
      to: 'b',
      task: last,
      kind: 'question',
      text: 'Which fixture?',
      result: 'The exact reply',
      state: 'acted',
      at: total + 1 - backlog,
    },
  )
  return {
    id: 'p',
    name: 'Project',
    workers,
    tasks,
    messages,
    missions: [{ id: 'release', steps }],
    events: [],
    issues: [],
  }
}

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import './src/missions/missions.css'
      import Conversation from './src/missions/MissionConversation'
      const root=createRoot(document.querySelector('#root'))
      const accounts=['default','work'].map(id=>({id,name:id,online:id==='default',signedIn:id==='default'}))
      window.routes=[]
      const open = panel=>window.routes.push(panel)
      const act = ()=>{throw Error('Unexpected write')}
      window.setup = p=>{
        const draw=()=>{
          const snapshot = {online:true,signedIn:true,projects:[p],accounts}
          const stages = p.tasks.slice(0,-1).map(t=>({...t, owner:p.workers.find(w=>w.id===t.worker)}))
          flushSync(()=>root.render(<Conversation p={p} run="release" stages={stages} snapshot={snapshot} open={open} act={act}/>))
        }
        draw()
        window.refresh=()=>{
          p=structuredClone(p)
          p.events.unshift({id:'event'+p.events.length,at:Date.now(),text:'Updated'})
          draw()
          document.querySelector('section').scrollHeight
        }
      }
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const file = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return { js: file('.js'), css: file('.css') }
}

async function measure(browser, assets, project) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await page.route('**/*', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><style>' +
          assets.css +
          '</style><div class="app"><div style="width:680px;--ms-pad:12px" id="root"></div></div>',
      }),
    )
    await page.goto('https://relay.invalid/')
    await page.addScriptTag({ content: assets.js })
    await page.evaluate((p) => window.setup(p), project)
    const toggle = page.getByRole('button', { name: 'Mission conversation' })
    await toggle.evaluate((el) =>
      el.addEventListener(
        'keydown',
        (event) => {
          requestAnimationFrame(() => {
            document.querySelector('section').scrollHeight
            window.expand = performance.now() - event.timeStamp
          })
        },
        { once: true },
      ),
    )
    await toggle.press('Enter')
    await page.waitForFunction(() => window.expand > 0)
    const reply = page
      .locator('article button')
      .filter({ hasText: 'The exact reply' })
      .filter({ hasText: 'Account offline' })
    assert.equal(await reply.count(), 1)
    const prefix = await reply.evaluate((el) => {
      const buttons = [...document.querySelectorAll('article button')].filter(
        (b) => b.getClientRects().length && !b.disabled,
      )
      return { controls: buttons.length, beforeReply: buttons.indexOf(el), expand: window.expand }
    })
    assert.ok(prefix.beforeReply >= 0)
    await page.getByText('Ask an agent', { exact: true }).press('Enter')
    await page.locator('select').first().selectOption('stage0')
    await page.locator('select').last().selectOption('b')
    const field = page.getByRole('textbox', { name: 'Question' })
    await field.focus()
    const input = [],
      control = []
    let draft = ''
    for (const word of ['Review ', 'the ', 'example?']) {
      // Force a snapshot on alternating keys. Time through the next frame
      // after the native input event, including cloning and layout.
      for (const incoming of [false, true]) {
        await field.evaluate((el, refresh) => {
          window.delay = new Promise((resolve) => {
            el.addEventListener(
              'keydown',
              (key) => {
                el.addEventListener(
                  'input',
                  () =>
                    requestAnimationFrame(() => {
                      document.querySelector('section').scrollHeight
                      resolve(performance.now() - key.timeStamp)
                    }),
                  { once: true },
                )
                if (refresh) window.refresh()
              },
              { once: true },
            )
          })
        }, incoming)
        const text = incoming ? word.slice(1) : word[0]
        await page.keyboard.type(text[0])
        ;(incoming ? input : control).push(await page.evaluate(() => window.delay))
        await page.keyboard.type(text.slice(1))
        draft += text
        assert.equal(await field.inputValue(), draft)
        assert.ok(await field.evaluate((el) => el === document.activeElement))
      }
    }
    // Reach the exact receipt by keyboard after refreshing the roster.
    const summary = page.getByText('Ask an agent', { exact: true })
    await summary.press('Enter')
    await toggle.focus()
    await page.keyboard.press('Tab')
    const jump = page.getByRole('button', { name: 'Jump to pending reply', exact: true })
    assert.ok(await jump.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => {
      const el = document.activeElement
      const area = el.closest('section')?.getBoundingClientRect()
      const bounds = el.getBoundingClientRect()
      return area && bounds.bottom > Math.max(0, area.top) && bounds.top < Math.min(innerHeight, area.bottom)
    })
    assert.ok(await reply.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.routes), [{ kind: 'message', id: 'return' }])
    assert.deepEqual(errors, [])
    return { ...prefix, input, control }
  } finally {
    await page.close()
  }
}

function median(values) {
  return Math.round(values.sort((a, b) => a - b)[Math.floor(values.length / 2)] * 10) / 10
}

test(
  'mission history keeps the pending reply reachable and the question draft focused under updates',
  { timeout: 90000 },
  async (t) => {
    const assets = await bundle()
    const browser = await chromium.launch()
    t.after(() => browser.close())
    for (const [total, linked, stages] of [
      [500, 500, 1],
      [5000, 500, 1],
      [5000, 5000, 1],
      [5000, 5000, 10],
    ]) {
      const project = history(total, linked, stages)
      const runs = []
      for (let i = 0; i < 3; i++) runs.push(await measure(browser, assets, project))
      const { controls, beforeReply } = runs[0]
      assert.ok(runs.every((r) => r.controls === controls && r.beforeReply === beforeReply))
      t.diagnostic(
        'mission-history ' +
          JSON.stringify({
            total,
            linked,
            stages,
            controls,
            beforeReply,
            expandMedianMs: median(runs.map((r) => r.expand)),
            typingMedianMs: median(runs.flatMap((r) => r.control)),
            snapshotMedianMs: median(runs.flatMap((r) => r.input)),
          }),
      )
    }
  },
)
