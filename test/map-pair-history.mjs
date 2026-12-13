import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project(total) {
  const workers = ['a', 'b'].map((id, skin) => ({
    id,
    skin,
    name: id.toUpperCase(),
    role: 'Developer',
    chat: [],
    accountId: skin ? 'default' : 'work',
  }))
  const tasks = [{ id: 'job', worker: 'a', title: 'Verify change', at: 1, deps: [], status: 'queued' }]
  const messages = []
  for (let i = total; i >= 0; i--) {
    const at = 10 * i + 10
    const text = i ? 'Checked release ' + i : 'The exact reply'
    const reply = { id: 'r' + i, from: 'b', to: 'a', replyTo: 'q' + i, kind: 'message', text, at: at + 2 }
    messages.push(
      i
        ? { ...reply, state: 'acted', receivedAt: at + 3, actedAt: at + 4, result: 'Done' }
        : { ...reply, resume: 'job', state: 'sent' },
      {
        id: 'q' + i,
        from: 'a',
        to: 'b',
        kind: 'question',
        text: 'Review release ' + i + '?',
        at,
        actedAt: at + 2,
        state: 'acted',
        result: text,
        ...(!i && { task: 'job' }),
      },
    )
  }
  return {
    id: 'p',
    name: 'Fixture',
    cwd: '/fixture',
    workers,
    tasks,
    messages,
    issues: [],
    events: [],
    missions: [],
  }
}

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import { TeamMap } from './src/office/TeamMap'
      const root = createRoot(document.getElementById('root'))
      const accounts=['default','work'].map(id=>({id,name:id,provider:'codex',online:id==='default', signedIn:id==='default'}))
      window.opened = []
      const open=panel=>window.opened.push(panel)
      window.setup = p=>{
        const draw=()=>flushSync(()=>root.render(<TeamMap p={p} accounts={accounts} motion={false} open={open}/>))
        draw()
        window.refresh=()=>{
          const start=performance.now()
          p=structuredClone(p)
          p.events.unshift({id:'event'+p.events.length,at:Date.now(),text:'Updated'})
          draw()
          document.querySelector('.mi-scroll').scrollHeight
          return performance.now()-start
        }
      }
      window.measure=()=>new Promise(resolve=>{
        document.addEventListener('keydown',e=>requestAnimationFrame(()=>{
          document.querySelector('.mi-scroll').scrollHeight
          resolve(performance.now()-e.timeStamp)
        }),{once:true})
      })
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
}
async function run(browser, assets, total) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await page.setContent(
      '<!doctype html><body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
    )
    await page.addStyleTag({ content: assets('.css') })
    await page.addScriptTag({ content: assets('.js') })
    await page.evaluate((p) => window.setup(p), project(total))
    const edge = page.locator('.team-map-link')
    await edge.focus()
    const refresh = () =>
      page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(window.refresh()))))
    const collapsed = [await refresh(), await refresh(), await refresh()]
    const press = async (key) => {
      await page.evaluate(() => {
        window.timing = window.measure()
      })
      await page.keyboard.press(key)
      return page.evaluate(() => window.timing)
    }
    const expand = await press('Enter')
    const info = await page.evaluate(() => ({
      controls: document.querySelectorAll('.mi-list button').length,
      nodes: document.querySelectorAll('.mi-list *').length,
      edgeLabel: document.querySelector('.team-map-link').getAttribute('aria-label').length,
      first: document.activeElement.textContent,
    }))
    const title = await edge.getAttribute('title')
    assert.equal(title.split('\n').length, 4)
    assert.equal(title.split('\n').at(-1), 2 * total - 1 + ' more links')
    assert.equal(await edge.getAttribute('aria-label'), 'Reply · ' + title)
    // Reply, original question, account link, 40 recent receipts and Show more.
    assert.equal(info.controls, 44)
    assert.match(info.first, /The exact reply/)
    assert.match(info.first, /Account offline/)
    const snapshot = [await refresh(), await refresh(), await refresh()]
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('.mi-row')))
    const activate = await press('Enter')
    const tab = await press('Tab')
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('.mi-recovery')))
    await refresh()
    await press('Enter')
    assert.deepEqual(await page.evaluate(() => window.opened), [
      { kind: 'message', id: 'r0' },
      { kind: 'settings', tab: 'account' },
    ])
    assert.deepEqual(errors, [])
    return { ...info, collapsed, expand, snapshot, activate, tab }
  } finally {
    await page.close()
  }
}

test(
  'offline Team Map keeps the pending reply first under a long shared history',
  { timeout: 150000 },
  async (t) => {
    const assets = await bundle()
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const median = (items) => +items.sort((a, b) => a - b)[Math.floor(items.length / 2)].toFixed(1)
    for (const total of [500, 5000]) {
      const runs = []
      for (let i = 0; i < 3; i++) runs.push(await run(browser, assets, total))
      const { controls, nodes, edgeLabel } = runs[0]
      const medians = Object.fromEntries(
        ['collapsed', 'expand', 'snapshot', 'activate', 'tab'].map((k) => [
          k,
          median(runs.flatMap((r) => r[k])),
        ]),
      )
      t.diagnostic(
        'map-pair-history ' + JSON.stringify({ exchanges: total, controls, nodes, edgeLabel, medians }),
      )
    }
  },
)
