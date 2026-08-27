import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const now = Date.UTC(2026, 11, 12, 17)
const at = now - 60000
const minute = 60000
const origin = 'http://127.0.0.1:49884/'
const store = (id) => 'relay:attention:project:v1:' + JSON.stringify([false, id])

function project(id, name, extra = []) {
  const workers = ['shared', ...extra].map((key, skin) => ({
    id: key,
    name: key === 'shared' ? name + ' lead' : key,
    role: 'Engineer',
    skin,
    chat: [],
  }))
  return {
    id,
    name,
    workers,
    issues: [],
    messages: [],
    events: [],
    tasks: [
      {
        id: 'task',
        worker: 'shared',
        status: 'completed',
        title: name + ' result',
        deps: [],
        at,
        attempts: [{ status: 'completed', endedAt: at }],
      },
    ],
    notes: [{ id: 'note', text: name + ' finding', worker: 'shared', at }],
  }
}

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Attention from './src/attention/Attention'
        import {useAttention} from './src/attention/useAttention'
        const root=createRoot(document.querySelector('.app'))
        window.calls=[]
        window.jumps=[]
        function Sidebar({projects}){
          const focus=useAttention(projects)
          return <output hidden>{projects.flatMap(p=>p.workers.filter(w=>focus.hidden(p,w)).map(w=>p.id+'/'+w.id)).join(',')}</output>
        }
        window.render=({projects,current})=>{
          const p=projects.find(p=>p.id===current)
          root.render(<>
            <Sidebar projects={projects} />
            <div className="shade panel-attention"><div className="modal" role="dialog">
              <Attention snapshot={{projects}} p={p} panel={{kind:'attention',tab:'threads'}}
                act={(...args)=>window.calls.push(args)} jump={(p,panel)=>window.jumps.push([p.id,panel])} />
            </div></div>
          </>)
        }
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div class="app"></div><script>${code('.js')}</script>`
}

const button = (page, name) => page.getByRole('button', { name })
const report = (page) => page.locator('.ac-report strong').allTextContents()
async function fits(page) {
  const containers = page.locator(
    '.attention-center, .ac-scroll, .ac-tabs, .ac-project-snooze, .ac-snooze-status, .ac-filter-fields, .ac-catchup',
  )
  assert.deepEqual(
    await containers.evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
    ),
    [],
  )
}

test('Attention project snooze', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for Attention checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function setup(t, width = 1180) {
    const context = await browser.newContext({
      viewport: { width, height: 800 },
      locale: 'en-US',
      timezoneId: 'UTC',
    })
    const errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (r) =>
      r.request().url() === origin ? r.fulfill({ contentType: 'text/html', body }) : r.abort(),
    )
    const p = project('a', 'Garden', ['Sam', 'Ari', 'Luz', 'Max', 'Nia'])
    const projects = [p, project('b', 'Harbor'), { ...project('d', 'Example'), demo: true }]
    const render = (page, current = 'a') =>
      page.evaluate((data) => window.render(data), { projects, current })
    async function tab() {
      const page = await context.newPage()
      page.setDefaultTimeout(3500)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.clock.install({ time: now })
      await page.goto(origin)
      if (width < 500)
        await page.evaluate(() => {
          document.documentElement.dataset.theme = 'dark'
          document.documentElement.style.setProperty('--accent', '#ae9cff')
        })
      await render(page)
      await page.locator('.ac-project-snooze').waitFor()
      return page
    }
    return { p, projects, tab, render, page: await tab() }
  }

  const controls = (page) => ({
    choose: page.getByLabel('Filter by project'),
    agent: page.getByLabel('Filter by agent'),
    kind: page.getByLabel('Filter updates'),
    query: page.getByRole('searchbox', { name: 'Search updates' }),
    clear: button(page, 'Clear filters'),
  })
  const storage = (page) =>
    page.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)])

  await t.test('search covers all available excerpts and keeps each exact evidence route', async (t) => {
    const { p, projects, page, render } = await setup(t)
    const second = projects[1]
    p.name = second.name
    p.cwd = '/work/client/harbor'
    second.cwd = '/work/server/harbor'
    p.workers[0].name = p.workers[1].name = second.workers[0].name = 'Rowan'
    p.tasks[0].result = 'Found an evidence excerpt ' + 'x'.repeat(165) + ' tailSecret'
    p.tasks[0].context = 'rawSecret'
    p.messages.push({
      id: 'handoff',
      at,
      from: 'Ari',
      to: 'shared',
      kind: 'handoff',
      text: 'Migration plan',
      remaining: 'Confirm rollout',
      state: 'sent',
    })
    second.issues.push({ id: 'permission', worker: 'shared', kind: 'permission', title: 'Allow deploy?', at })
    const third = project('third', 'Atlas')
    third.notes.push(
      ...Array.from({ length: 25 }, (_, i) => ({
        id: 'doc' + i,
        at: at + i + 1,
        text: 'Release note ' + i,
        worker: 'shared',
      })),
    )
    projects.push(third)
    await render(page)
    await button(page, /^Catch up/).click()
    const { choose, agent, kind, query, clear } = controls(page)
    await page.waitForFunction(() => !!localStorage.getItem('relay:attention:visit:v1'))
    const before = await storage(page)
    assert.equal((await report(page)).length, 20)
    assert.ok(!(await report(page)).includes('Garden result'))
    await button(page, /Show \d+ more/).click()
    assert.ok((await report(page)).length > 20)
    await query.fill('  EVIDENCE   Rowan  ')
    assert.deepEqual(await report(page), ['Garden result'])
    await button(page, /Garden result/).press('Enter')
    for (const text of ['tailSecret', 'rawSecret', 'Example result']) {
      await query.fill(text)
      await page.getByRole('heading', { name: 'No matching updates' }).waitFor()
    }
    assert.deepEqual(await storage(page), before)
    await page.evaluate(() =>
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) window.calls.push('close')
      }),
    )
    await query.press('Escape')
    assert.equal(await query.inputValue(), '')
    assert.equal((await report(page)).length, 20)
    await agent.selectOption({ label: 'Rowan · shared · Harbor · /work/client/harbor' })
    assert.deepEqual((await report(page)).sort(), ['Garden finding', 'Garden result', 'Handoff from Ari'])
    projects.reverse()
    await render(page)
    await choose.selectOption({ label: 'Harbor · /work/client/harbor' })
    assert.equal(await agent.inputValue(), JSON.stringify(['a', 'shared']))
    await kind.selectOption('message')
    await query.fill('Ari rollout')
    assert.deepEqual(await report(page), ['Handoff from Ari'])
    await button(page, /Handoff from Ari/).click()
    await button(page, '1 permission').click()
    await choose.selectOption('b')
    assert.equal(await agent.inputValue(), '')
    await clear.press('Enter')
    assert.ok(await query.evaluate((el) => document.activeElement === el))
    assert.equal(await choose.inputValue(), '')
    assert.equal(await kind.inputValue(), '')
    assert.deepEqual(await storage(page), before)
    assert.deepEqual(await page.evaluate(() => window.jumps), [
      ['a', { kind: 'task', id: 'task' }],
      ['a', { kind: 'message', id: 'handoff' }],
      ['b', { kind: 'issue', id: 'permission' }],
    ])
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await fits(page)
  })

  await t.test(
    '320px dark keyboard filters never substitute an archived, missing or renamed target',
    async (t) => {
      const { p, projects, page, render } = await setup(t, 320)
      const second = projects[1]
      second.name = p.name = 'Harbor'
      p.cwd = second.cwd = '/work/same'
      p.workers[0].name = second.workers[0].name = 'Lee'
      await render(page)
      await button(page, /^Catch up/).press('Enter')
      const { choose, agent, query, clear } = controls(page)
      await query.press('Tab')
      await page.keyboard.press('Tab')
      assert.ok(await choose.evaluate((el) => document.activeElement === el))
      await choose.selectOption({ label: 'Harbor · b' })
      assert.equal(await choose.inputValue(), 'b')
      await choose.press('Tab')
      assert.ok(await agent.evaluate((el) => document.activeElement === el))
      await agent.selectOption({ label: 'Lee' })
      await query.fill('finding')
      assert.deepEqual(await report(page), ['Harbor finding'])
      await fits(page)
      second.workers[0].name = 'New name'
      await render(page)
      await button(page, /New name/).waitFor()
      second.workers[0].archived = true
      await render(page)
      await page.getByRole('heading', { name: 'Agent archived' }).waitFor()
      assert.deepEqual(await report(page), [])
      await agent.selectOption('')
      await button(page, /New name · Archived/).click()
      assert.deepEqual(await page.evaluate(() => window.jumps), [['b', { kind: 'brief', id: 'note' }]])
      second.workers[0].archived = false
      await render(page)
      await agent.selectOption({ label: 'New name' })
      second.workers[0].id = 'replacement'
      await render(page)
      await page.getByRole('heading', { name: 'Agent unavailable' }).waitFor()
      assert.deepEqual(await report(page), [])
      projects.splice(1, 1)
      await render(page)
      await page.getByRole('heading', { name: 'Project unavailable' }).waitFor()
      assert.equal(await choose.inputValue(), 'b')
      assert.deepEqual(await report(page), [])
      await fits(page)
      await clear.press('Space')
      await button(page, /Garden finding/).waitFor()
      assert.equal(await query.inputValue(), '')
      await fits(page)
    },
  )

  await t.test(
    'filters never advance visit or review markers, widen the window or carry a snooze reveal',
    async (t) => {
      const { p, page, render } = await setup(t, 390)
      const since = at - 1
      p.notes.push(
        { id: 'earlier', at: since, worker: 'shared', text: 'Earlier summary' },
        { id: 'hidden', at, worker: 'Sam', text: 'Private manual finding' },
      )
      await page.evaluate((since) => {
        localStorage.setItem('relay:attention:visit:v1', String(since))
        localStorage.setItem('relay:recap:review:v1:[false,"a"]', String(since - 1))
      }, since)
      await page.reload()
      await render(page)
      const b = (name) => button(page, name)
      await b('Snooze Sam').click()
      const projectTimer = page.getByLabel('Project for snooze')
      for (const id of ['a', 'b']) {
        await projectTimer.selectOption(id)
        await b('Snooze progress').click()
      }
      const badge = await b(/^Catch up/).textContent()
      await b(/^Catch up/).click()
      await b('Show 4 snoozed').waitFor()
      await page.waitForFunction(
        (since) => Number(localStorage.getItem('relay:attention:visit:v1')) > since,
        since,
      )
      const before = await storage(page)
      await page.clock.fastForward(10000)
      const { choose, query, kind, clear } = controls(page)
      await choose.selectOption('a')
      await kind.selectOption('finding')
      await query.fill('finding')
      await b('Show 1 snoozed').click()
      assert.deepEqual(await report(page), ['Garden finding'])
      await choose.selectOption('b')
      await page.getByText('Routine updates are snoozed').waitFor()
      assert.deepEqual(await report(page), [])
      await b('Show 1 snoozed').press('Enter')
      assert.deepEqual(await report(page), ['Harbor finding'])
      await query.fill('earlier')
      await choose.selectOption('a')
      await page.getByText('No matching updates').waitFor()
      await b('All recent').click()
      await b('Show 1 snoozed').click()
      assert.deepEqual(await report(page), ['Earlier summary'])
      await clear.click()
      await b('Since last visit').waitFor()
      await b('Show 5 snoozed').waitFor()
      await choose.selectOption('b')
      await b('Manage snoozes').click()
      assert.equal(await projectTimer.inputValue(), 'b')
      await b(/^Catch up/).click()
      assert.equal(await query.inputValue(), '')
      // A query alone can isolate a project other than the first timer.
      await query.fill('Harbor')
      await b('Show 2 snoozed').waitFor()
      await b('Manage snoozes').click()
      assert.equal(await projectTimer.inputValue(), 'b')
      assert.equal(await b(/^Catch up/).textContent(), badge)
      assert.deepEqual(await storage(page), before)
      assert.deepEqual(await page.evaluate(() => window.calls), [])
      await fits(page)
    },
  )

  await t.test(
    '390px keyboard controls preserve badges, manual timers, active conversations and other projects',
    async (t) => {
      const { page, p, render } = await setup(t, 390)
      p.workers[0].chat.push({ id: 'chat', role: 'agent', text: 'Still in the conversation', at: at + 1 })
      p.workers[2].run = { key: 'running' }
      p.notes.push(
        { id: 'active', at, text: 'Active turn', worker: 'Ari' },
        { id: 'manual', at, text: 'Manual finding', worker: 'Sam' },
        { id: 'peer', at, text: 'Open conversation', worker: 'Luz' },
      )
      p.messages.push({
        id: 'q',
        at,
        from: 'Max',
        to: 'Luz',
        state: 'sent',
        kind: 'question',
        text: 'Which branch?',
      })
      await render(page)
      const b = (name) => button(page, name)
      await page.getByLabel('Snooze for').selectOption('240')
      await b('Snooze Sam').click()
      await page.getByLabel('Snooze for').selectOption('60')
      const badge = await b(/^Catch up/).textContent()
      await b('Snooze progress').press('Enter')
      await b('Resume progress').waitFor()
      await fits(page)
      assert.equal(await page.locator('output').textContent(), 'a/Sam')
      assert.equal(await b(/^Catch up/).textContent(), badge)
      await b(/^Catch up/).click()
      await b('Show 2 snoozed').waitFor()
      await fits(page)
      const rows = await report(page)
      for (const title of ['Garden result', 'Garden finding', 'Manual finding', 'Example result'])
        assert.ok(!rows.includes(title))
      for (const title of [
        'Harbor result',
        'Harbor finding',
        'Still in the conversation',
        'Active turn',
        'Open conversation',
        'Question from Max',
      ])
        assert.ok(rows.includes(title), title)
      await b('Show 2 snoozed').click()
      await b(/Garden result/).click()
      assert.deepEqual(await page.evaluate(() => window.jumps.at(-1)), ['a', { kind: 'task', id: 'task' }])
      assert.ok(!(await report(page)).includes('Manual finding'))
      await b('Hide again').click()
      await b('Manage').click()
      assert.equal(await b(/^Threads/).evaluate((el) => document.activeElement === el), true)
      await b('Resume progress').press('Space')
      await b('Wake Sam').waitFor()
      await b(/^Catch up/).click()
      await b(/Garden result/).waitFor()
      assert.equal(await page.locator('output').textContent(), 'a/Sam')
      assert.deepEqual(await page.evaluate(() => window.calls), [])
    },
  )

  await t.test('New issues, blocked work, failures and deadlines override routine suppression', async (t) => {
    const { p, page, render } = await setup(t)
    const b = (name) => button(page, name)
    await page.getByLabel('Snooze for').selectOption('240')
    await b('Snooze progress').click()
    p.tasks.push({
      id: 'due',
      worker: 'Nia',
      title: 'Upcoming release',
      at,
      deps: [],
      status: 'queued',
      dueAt: now + 75 * minute,
    })
    p.notes.push({ id: 'due', worker: 'Nia', text: 'Deadline context', at })
    await render(page)
    await b(/^Catch up/).click()
    await b('Show 3 snoozed').waitFor()
    p.issues.push(
      { id: 'req', at, kind: 'approval', title: 'Allow tests?', worker: 'shared' },
      { id: 'ask', at, kind: 'question', title: 'Use staging?', worker: 'Sam' },
    )
    p.tasks.push(
      { id: 'blocked', worker: 'Ari', title: 'Blocked checkout', status: 'blocked', at, deps: [] },
      {
        id: 'failed',
        worker: 'Max',
        title: 'Build failed',
        status: 'failed',
        at,
        deps: [],
        attempts: [{ status: 'failed', endedAt: at }],
      },
    )
    p.messages.push({
      id: 'failure',
      kind: 'message',
      state: 'received',
      failed: true,
      at,
      to: 'Luz',
      text: 'Delivery stalled',
    })
    await render(page)
    await b('Show 1 snoozed').waitFor()
    await b(/Garden result/).waitFor()
    await b(/^Needs you\s*5$/).click()
    await b('1 permission').waitFor()
    const list = page.locator('.ac-list')
    for (const title of [
      'Allow tests?',
      'Use staging?',
      'Blocked checkout',
      'Build failed',
      'Delivery stalled',
    ])
      assert.ok((await list.innerText()).includes(title), title)
    await page.clock.fastForward(16 * minute)
    await b(/^Needs you\s*6$/).waitFor()
    await list.getByText('Due soon', { exact: true }).waitFor()
    await page.clock.fastForward(60 * minute)
    await list.getByText('Overdue', { exact: true }).waitFor()
    await b(/^Catch up/).click()
    await b(/Deadline context/).waitFor()
    await fits(page)
    assert.deepEqual(await page.evaluate(() => window.calls), [])
  })

  await t.test(
    'One hour default, cross-tab resume, independent durations, expiry and demo isolation',
    async (t) => {
      const { page, tab, render } = await setup(t)
      const other = await tab()
      assert.equal(await page.getByLabel('Snooze for').inputValue(), '60')
      await button(page, 'Snooze progress').click()
      await button(other, 'Resume progress').waitFor()
      await button(other, 'Resume progress').click()
      await button(page, 'Snooze progress').waitFor()
      await button(page, 'Snooze progress').click()
      await button(other, 'Resume progress').waitFor()
      await other.getByLabel('Project for snooze').selectOption('b')
      await other.getByLabel('Snooze for').selectOption('240')
      await button(other, 'Snooze progress').click()
      await button(page, /^Catch up/).click()
      await button(page, 'Show 4 snoozed').waitFor()
      await page.getByText('Routine updates are snoozed').waitFor()
      await page.clock.fastForward(59 * minute)
      await button(page, 'Show 4 snoozed').click()
      await button(page, /Harbor result/).waitFor()
      await page.clock.fastForward(2 * minute)
      await button(page, 'Show 2 snoozed').waitFor()
      await button(page, /Garden result/).waitFor()
      assert.equal(await button(page, /Harbor result/).count(), 0)
      await render(page, 'd')
      await button(page, /^Catch up/).click()
      await button(page, /Example result/).waitFor()
      assert.equal(await page.locator('.ac-snooze-status').count(), 0)
      await render(page)
      await button(page, 'Resume progress').waitFor()
      await page.clock.fastForward(180 * minute)
      await button(page, 'Snooze progress').waitFor()
    },
  )

  await t.test(
    'Recovering from a rejected write preserves another project set in a second tab',
    async (t) => {
      const { page, tab, render } = await setup(t, 320)
      await page.evaluate((key) => {
        localStorage.setItem(key, '{broken')
        const set = Storage.prototype.setItem
        Storage.prototype.setItem = function (name, value) {
          if (name !== key) return set.call(this, name, value)
          Storage.prototype.setItem = set
          throw new DOMException('Full', 'QuotaExceededError')
        }
      }, store('a'))
      await render(page)
      await button(page, 'Snooze progress').click()
      await page.getByRole('alert').waitFor()
      await fits(page)
      const other = await tab()
      await button(other, 'Snooze progress').waitFor()
      await other.getByLabel('Project for snooze').selectOption('b')
      await button(other, 'Snooze progress').click()
      await button(page, 'Resume progress').click()
      await page.getByRole('alert').waitFor({ state: 'hidden' })
      await page.reload()
      await render(page)
      await button(page, 'Resume progress').waitFor()
      assert.equal(await page.getByLabel('Project for snooze').inputValue(), 'b')
      await button(page, /^Catch up/).click()
      await button(page, 'Show 2 snoozed').waitFor()
      await button(page, /Garden result/).waitFor()
      await page.reload()
      await render(page)
      await button(page, /^Catch up/).click()
      await button(page, 'All recent').click()
      await button(page, 'Show 2 snoozed').waitFor()
      await page.clock.fastForward(61 * minute)
      await button(page, /Harbor result/).waitFor()
    },
  )
})
