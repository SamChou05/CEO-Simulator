import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { usageEnded, usageGate, usageSnapshot, usageStarted } from '../server/usage/index.mjs'

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Usage from './src/usage/Usage'
        const root = createRoot(document.querySelector('.app'))
        window.actions = []
        window.opened = []
        async function act(type, data) {
          window.actions.push([type, data])
          if (type === 'readQuota') return {status:'ok',checkedAt:Date.now(),buckets:[
            {label:'Codex',windows:[{kind:'primary',minutes:300,usedPercent:24,resetsAt:null}]}
          ]}
        }
        window.refresh = ({p, id}) => root.render(
          <div className="shade panel-usage">
            <div className="modal" role="dialog">
              <Usage p={p} panel={{kind:'usage', id}} act={act} close={()=>{}}
                snapshot={{online:true,signedIn:true,projects:[p,{...p,id:'other'}]}}
                open={panel=>window.opened.push(panel)} />
            </div>
          </div>
        )
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div class="app"></div><script>${code('.js')}</script>`
}

function project() {
  const goal = 'Release checks'
  const run = (id, ...tasks) => ({
    id,
    goal,
    at: Date.now(),
    steps: tasks.map((task, i) => ({ id: String(i), task })),
  })
  const p = {
    id: 'here',
    name: 'Release engineering',
    workers: ['Jules', 'Kai', 'Elena', 'Rae', 'Sid'].map((name, skin) => ({ id: name, name, skin })),
    issues: [],
    tasks: [
      { id: 'a', title: 'Test release', worker: 'Kai', status: 'completed' },
      { id: 'child', title: 'Replay', parent: 'a', worker: 'Jules', status: 'completed' },
      { id: 'c', title: 'Check packaging', worker: 'Kai', status: 'queued' },
    ],
    messages: [
      { id: 'peer', task: 'child', from: 'Jules', to: 'Elena', state: 'acted' },
      { id: 'a', to: 'Kai', state: 'acted' },
    ],
    missions: [{ ...run('new', 'c'), turnLimit: 4 }, run('old', 'a', 'b', 'b')],
  }
  const [jules, kai, elena, rae] = p.workers
  let next = 0
  function start(w, run, times = 1) {
    for (let i = 0; i < times; i++) {
      const now = Date.now()
      w.run = { key: String(++next), ...run }
      usageStarted(p, w, { now })
      usageEnded(p, w, now + 42000)
      delete w.run
    }
  }
  start(kai, { task: 'a' })
  start(jules, { task: 'child' }, 2) // Delegation and retry.
  start(elena, { delivery: 'peer' }, 3)
  start(kai, { task: 'b' }, 3)
  start(kai, { task: 'c' }, 4)
  start(rae, { task: 'other' }, 2)
  start(kai, { delivery: 'a' }) // A message ID can also be a task ID.
  elena.archived = true
  p.usage.limits = { concurrent: 3, turns: 0, peer: 0 }
  Object.assign(p.usage.roots['task:a'], { turns: 1, peer: 1 }) // Earlier budget renewed.
  usageGate(p, kai, p.tasks[2])
  const usage = usageSnapshot(p)
  Object.assign(usage.workers[0], { tokens: 0, partial: false })
  Object.assign(usage.workers[1], { tokens: 430, partial: true })
  Object.assign(usage.workers[3], { tokens: 920, partial: false })
  return { ...p, usage }
}

test('Project usage breakdown', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for Usage checks')
  }
  t.after(() => browser.close())
  const html = await bundle()
  async function setup(t, width = 390, height = 844) {
    const page = await browser.newPage({ viewport: { width, height }, locale: 'en-US' })
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => route.abort())
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.setContent(html)
    const p = project()
    const waits = p.usage.waits
    p.usage.waits = []
    const refresh = (id) =>
      page.evaluate(
        ({ p, id }) => {
          document.documentElement.dataset.theme = innerWidth <= 390 ? 'dark' : 'light'
          document.documentElement.style.setProperty('--accent', innerWidth <= 390 ? '#ae9cff' : '#6755e7')
          window.refresh({ p, id })
          return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        },
        { p, id },
      )
    const button = (name) => page.getByRole('button', { name, exact: true })
    const fits = async () =>
      assert.deepEqual(
        await page
          .locator(
            '.usage-body,.usage-monitor,.usage-switch,.usage table,.usage th,.usage td,.usage-stats,.usage-sources',
          )
          .evaluateAll((els) =>
            els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.outerHTML.slice(0, 100)),
          ),
        [],
      )
    await refresh()
    return { page, p, waits, refresh, button, fits }
  }

  await t.test('Rank starts and reported tokens, preserving zero, partial and missing values', async (t) => {
    const { page, p, button, fits, refresh } = await setup(t)
    const agents = page.getByRole('table', { name: 'Usage by agent' })
    const names = () => agents.locator('tbody th span[title]').evaluateAll((els) => els.map((el) => el.title))
    await fits()
    assert.deepEqual(await names(), ['Kai', 'Elena', 'Jules', 'Rae', 'Sid'])
    assert.deepEqual(await page.locator('.usage-stats dd').allTextContents(), ['0 / 3', '16', '1,350'])
    assert.equal(await page.locator('.usage-stats dt').last().textContent(), 'Tokens · Partial')
    assert.deepEqual(await agents.locator('td:last-child').allInnerTexts(), [
      '430\nPartial',
      'Unknown',
      '0',
      '920',
      '—',
    ])
    await button('Tokens').press('Enter')
    assert.deepEqual(await names(), ['Rae', 'Kai', 'Jules', 'Elena', 'Sid'])
    await button('Tokens').press('Space')
    assert.deepEqual(await names(), ['Jules', 'Kai', 'Rae', 'Elena', 'Sid'])
    await button('Turns').press('Enter')
    assert.equal(await agents.locator('th[aria-sort]').getAttribute('aria-sort'), 'descending')
    assert.deepEqual(await names(), ['Kai', 'Elena', 'Jules', 'Rae', 'Sid'])
    await agents.getByRole('button', { name: /Elena/ }).click()
    assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: 'Elena' }])
    p.usage.workers.forEach((w) => delete w.tokens)
    await refresh()
    assert.equal(await page.locator('.usage-stats dd').last().textContent(), 'Unknown')
    assert.deepEqual(await page.evaluate(() => window.actions), [])
  })

  await t.test('Count distinct lifetime starts and keep quota and mission review mounted', async (t) => {
    const { page, p, button, refresh, waits, fits } = await setup(t)
    await button('Check quota').click()
    await button('Refresh quota').waitFor()
    await button('Turns started').press('Enter')
    assert.equal(await button('Turn sources').evaluate((el) => el === document.activeElement), true)
    await fits()
    assert.deepEqual(await page.locator('.usage-sources dd').allTextContents(), ['13', '2', '1'])
    const runs = page.getByRole('table', { name: 'Turns by mission run' })
    assert.deepEqual(await runs.locator('button').allTextContents(), [
      'Run 1 · Release checks',
      'Run 2 · Release checks',
    ])
    assert.deepEqual(await runs.locator('td').allTextContents(), ['9', '4'])
    await button('Run 1 · Release checks').press('Enter')
    assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'missions', id: 'old' }])
    p.missions.unshift({ ...p.missions[0], id: 'newest', steps: [] })
    p.usage.waits = waits
    await refresh('budget:mission:new')
    assert.equal(
      await page.locator('.usage-hold:focus').getAttribute('aria-label'),
      'Budget decision for Run 2 · Release checks',
    )
    await fits()
    await page.getByLabel('Additional turns').fill('3')
    await button('Task budgets').click()
    await button('Agents').click()
    await button('Refresh quota').waitFor()
    await button('Increase mission limit').click()
    assert.deepEqual(await page.evaluate(() => window.actions), [
      ['readQuota', undefined],
      ['usageMissionIncrease', { missionId: 'new', total: 4, turnLimit: 4, additional: 3 }],
    ])
  })

  await t.test('Withhold ambiguous or inconsistent attribution', async (t) => {
    const { page, p, button, refresh, fits } = await setup(t, 1250, 810)
    const counts = () => page.locator('.usage-sources dd').allTextContents()
    await button('Turn sources').click()
    await fits()
    const message = p.usage.roots.find((row) => row.root === 'message:a')
    p.usage.roots.push({ ...message })
    await refresh()
    assert.deepEqual(await counts(), ['13', '2', '1'])
    p.usage.roots.at(-1).total += 1
    await refresh()
    assert.match(await page.locator('.usage-monitor').innerText(), /Unattributed turns · 1/)
    p.usage.roots.pop()
    p.missions.unshift({ ...p.missions[0], id: 'newest', steps: [{ id: 'shared', task: 'b' }] })
    await refresh()
    assert.deepEqual(await counts(), ['10', '2', '1'])
    assert.match(await page.locator('.usage-monitor').innerText(), /Unattributed turns · 3/)
    p.missions[0].id = 'old'
    await refresh()
    assert.deepEqual(await counts(), ['4', '2', '1'])
    message.total = 100
    await refresh()
    assert.match(await page.locator('.usage-monitor').innerText(), /recorded totals disagree/)
    p.usage.roots = []
    for (const w of p.usage.workers) w.turns = 0
    await refresh()
    assert.match(await page.locator('.usage-monitor').innerText(), /No turns have started/)
  })

  await t.test('Long names, large counts and demo controls fit a narrow phone', async (t) => {
    const { page, p, button, refresh, fits } = await setup(t, 320, 568)
    p.workers[1].name = 'Kai — platform compatibility, security and deployment'
    for (const m of p.missions) m.goal = 'Release ' + 'engineering'.repeat(20)
    p.usage.workers[1].tokens = 145678952
    await refresh()
    await button('Turn sources').click()
    await fits()
    assert.deepEqual(
      await page
        .locator('.usage-runs button')
        .evaluateAll((buttons) => buttons.map((b) => b.innerText.slice(0, 5))),
      ['Run 1', 'Run 2'],
    )
    await button('Agents').click()
    await fits()
    assert.equal(
      await page
        .locator('.usage-agents tbody td:last-child')
        .first()
        .evaluate((cell) => {
          const range = document.createRange()
          range.selectNodeContents(cell.firstChild)
          return range.getClientRects().length
        }),
      1,
    )
    p.demo = true
    await refresh()
    assert.equal(await page.locator('.usage-stats dd').last().textContent(), '—')
    assert.equal(await page.locator('.usage-quota').count(), 0)
  })
})
