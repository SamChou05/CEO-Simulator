import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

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
      import { useModalFocus } from './src/ModalFocus'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('#root'))
      const panel = {kind:'missions'}
      function Shell({p,snapshot}) {
        const focus = useModalFocus('panel', panel)
        return <div className="app" {...focus}>
          <div className="shade panel-missions">
            <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
              <Missions p={p} panel={panel} snapshot={snapshot}
                open={panel=>window.opened=panel} close={()=>root.unmount()}
                act={async(type,data)=>{window.sent.push({type,data});throw Error('Retry fixture')}} />
            </div>
          </div>
        </div>
      }
      window.sent = []
      window.update = ([p,snapshot,draft]) => {
        if (draft) localStorage.setItem('relay:missions:draft:'+p.id,JSON.stringify(draft))
        root.render(<Shell p={p} snapshot={snapshot}/>)
      }
      window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)root.unmount()})
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style>
    <div id="root"></div>
    <script>${code('.js')}</script>`
}

const agent = (id, skin) => ({ id, name: id, skin, role: 'Engineer', chat: [] })
const project = {
  id: 'fixture',
  name: 'Orbit',
  cwd: '/repo',
  workers: [agent('Sam', 1), agent('Ari', 2), { ...agent('Maya', 3), run: { task: 'active' } }],
  tasks: [
    { id: 'active', worker: 'Maya', title: 'Update theme', status: 'working', files: 'src/theme' },
    { id: 'held', worker: 'Sam', title: 'Test layout', status: 'blocked', files: 'lib' },
  ],
  issues: [{ id: 'review', worker: 'Sam', title: 'Review layout', kind: 'review' }],
  messages: [{ id: 'question', kind: 'question', from: 'Ari', to: 'Sam', state: 'sent' }],
  usage: {
    workers: ['Sam', 'Ari', 'Maya'].map((worker) => ({ worker, active: worker === 'Maya' })),
    limits: { concurrent: 3, turns: 8, peer: 2 },
  },
}
const step = (id, worker, files) => ({
  id,
  title: id,
  files,
  worker,
  context: '',
  expected: '',
  review: false,
  deps: [],
  codeDeps: [],
})
const draft = {
  missionId: 'draft',
  goal: 'Ship pricing',
  steps: [
    { ...step('Style', 'Sam', 'src'), review: true },
    step('Implement', 'Ari', 'src/form'),
    { ...step('Check', 'Sam', 'test'), deps: ['Style'], codeDeps: ['Style'] },
  ],
}
const online = { online: true, signedIn: true }

const focused = (control) => control.evaluate((el) => el === document.activeElement)

async function tabTo(page, control) {
  for (let i = 0; i < 60; i++) {
    if (await focused(control)) return
    await page.keyboard.press('Tab')
  }
  assert.fail('Tab did not reach ' + control)
}

// Playwright considers controls under the sticky footer visible. Check the actual keyboard target.
async function focusedAboveFooter(control) {
  assert.ok(await focused(control), control + ' did not receive keyboard focus')
  const { top, bottom, start, end } = await control.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    const panel = el.closest('.missions')
    const { top: start, bottom: edge } = panel.getBoundingClientRect()
    const end = Math.min(edge, panel.querySelector('.ms-footer').getBoundingClientRect().top)
    return { top, bottom, start, end }
  })
  assert.ok(top >= start && bottom <= end, `${control} at ${top}–${bottom} outside ${start}–${end}`)
}

test('advisory launch preview in an isolated planner', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for preflight checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function setup(t, p, plan, mobile = false) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 320, height: 568 } : { width: 1250, height: 810 },
    })
    context.setDefaultTimeout(4000)
    const page = await context.newPage()
    const errors = []
    context.on('weberror', (e) => errors.push(e.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    await page.goto('http://127.0.0.1:49453/')
    if (mobile)
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark'
        document.documentElement.style.setProperty('--accent', '#ae9cff')
      })
    const refresh = (...args) => page.evaluate((args) => window.update(args), args)
    await refresh(p, online, plan)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const toggle = button('Launch preview')
    const launch = button('Launch mission')
    await toggle.waitFor()
    return { page, refresh, button, toggle, launch }
  }

  await t.test(
    'agent pauses hold new work at every trial cap without changing active slots or the launch',
    async (t) => {
      const p = structuredClone(project)
      p.workers[0].queuePaused = true
      p.workers[2].queuePaused = true
      p.workers[2].name = 'May'
      p.tasks[1].status = 'queued'
      p.issues = []
      p.messages = [{ id: 'm', to: 'Sam', state: 'sent' }]
      p.usage.limits.concurrent = 2
      const plan = {
        ...draft,
        steps: [
          step('Docs', 'Maya', 'docs'),
          step('Style', 'Sam', 'src'),
          step('Build', 'Ari', 'app'),
          { ...step('Check', 'Sam', 'test'), deps: ['Style'] },
        ],
      }
      const { page, toggle, button, refresh, launch } = await setup(t, p, plan, true)
      const summary = page.locator('.ms-preview-summary')
      assert.match(await summary.innerText(), /1 of 2 slots free/)
      assert.match(await summary.innerText(), /2 agent queues paused/)
      assert.doesNotMatch(await summary.innerText(), /1 waiting/)
      assert.ok(await launch.isEnabled())
      assert.match(await page.locator('[name=worker] option:checked').innerText(), /May · Queue paused/)
      await button('List').press('Enter')
      const rows = page.getByRole('list', { name: 'Workflow stages' }).getByRole('listitem')
      assert.match(await rows.first().innerText(), /Agent queue paused/)
      assert.doesNotMatch(await rows.first().innerText(), /At launch/)
      await toggle.press('Enter')
      const estimates = page.getByRole('list', { name: 'Stage estimates' })
      await page.getByText('1 of 4 could start').waitFor()
      await page.getByLabel('Try a concurrent turn cap').fill('0')
      await page.getByText(/Trial · 1 of 4 could start/).waitFor()
      assert.equal(await estimates.getByText(/Agent queue paused/).count(), 3)
      assert.doesNotMatch(await estimates.innerText(), /Needs a free slot/)
      await page.getByText(/current turn keeps its slot/).waitFor()
      // A pause can also happen before dispatch, while connecting.
      p.workers[2].run.key = 'binding'
      p.usage.workers[2].active = false
      await refresh(p, online)
      await page.getByText(/No slot held now/).waitFor()
      assert.match(await summary.innerText(), /2 of 2 slots free/)
      assert.doesNotMatch(
        await page.locator('.ms-preview-details').innerText(),
        /current turn keeps its slot|Availability unknown/,
      )
      await button('Open May to resume').press('Enter')
      assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'thread', id: 'Maya' })
      assert.ok(await page.locator('.ms-preview-details').evaluate((el) => el.scrollWidth <= el.clientWidth))
      const competing = structuredClone(p)
      competing.workers[0].queuePaused = false
      competing.workers[0].run = { key: 'sent', delivery: 'm' }
      competing.workers[2].queuePaused = false
      competing.usage.limits.concurrent = 1
      Object.assign(competing.usage.workers[0], { active: true, startedAt: 1 })
      await refresh(competing, online)
      await page.getByLabel('Try a concurrent turn cap').fill('2')
      await page.getByText(/One connecting agent would reserve a slot/).waitFor()
      await page.getByText(/Trial · 0 of 4 could start/).waitFor()
      await page.getByText(/0 free slots/).waitFor()
      p.workers[0].queuePaused = false
      p.workers[0].queueRevision = 2
      await refresh(p, online)
      await summary.getByText(/1 agent queue paused/).waitFor()
      assert.match(await estimates.innerText(), /Message ahead/)
      assert.deepEqual(await page.evaluate(() => window.sent), [])
      await launch.click()
      await page.getByText('Retry fixture').waitFor()
      assert.deepEqual(await page.evaluate(() => window.sent), [{ type: 'launchMission', data: plan }])
    },
  )

  await t.test('delegate settings and queued stages follow their own accounts after a refresh', async (t) => {
    const p = structuredClone(project)
    p.workerLimit = 4
    p.model = 'Primary'
    p.effort = 'low'
    Object.assign(p.workers[0], { lead: true, accountId: 'work', nextSettings: { model: 'Planner' } })
    p.issues = []
    p.messages = []
    p.tasks = []
    delete p.workers[2].run
    p.usage.workers[2].active = false
    const primary = { ...online, id: 'default', name: 'Personal', defaultModel: 'Primary' }
    const work = {
      ...online,
      id: 'work',
      name: 'Work',
      defaultModel: 'Builder',
      models: [{ id: 'Builder', efforts: ['high'], defaultEffort: 'high' }],
    }
    const { page, button, refresh, toggle } = await setup(t, p, draft, true)
    await refresh(p, { ...online, accounts: [primary, work] })
    await toggle.click()
    const owner = page.locator('.ms-owner-line').first()
    await owner.getByText('Owner settings', { exact: true }).click()
    const details = await owner.innerText()
    assert.match(details, /Planner .*Account Work/)
    assert.match(details, /1 new agent · Builder · high reasoning · Account Work/)
    assert.match(details, /Ari .*Account Personal/)
    await toggle.click()

    p.tasks = draft.steps.slice(0, 2).map((s) => ({ ...s, status: 'queued' }))
    p.missions = [{ id: 'run', goal: draft.goal, at: 1, steps: p.tasks.map(({ id }) => ({ task: id })) }]
    p.usage.waits = [{ task: 'Style', worker: 'Sam', kind: 'capacity', reason: 'All slots in use' }]
    await refresh(p, { ...online, accounts: [primary, { ...work, signedIn: false }] })
    await button('Progress (1)').click()
    const update = (title) => page.locator('.ms-update').filter({ hasText: title })
    await update('Style').getByText('Waiting for Work to sign in.').waitFor()
    assert.match(await update('Implement').innerText(), /Queued for the next available turn/)
    p.usage.waits = []
    await refresh(p, online)
    await update('Style').getByText('Waiting for this agent’s Codex account to be restored.').waitFor()
    await refresh(p, { ...online, accounts: [] })
    await update('Implement').getByText('Queued for the next available turn.').waitFor()
    assert.match(await update('Style').innerText(), /account to be restored/)
    await refresh(p, { ...online, accounts: [{ ...primary, online: false }, work] })
    await update('Implement').getByText('Waiting for Personal to connect.').waitFor()
    assert.match(await update('Style').innerText(), /Queued for the next available turn/)
    assert.deepEqual(await page.evaluate(() => window.sent), [])
  })

  await t.test(
    'progress keeps active turns and gates distinct from paused queues and undelivered questions',
    async (t) => {
      const { page, button, refresh } = await setup(t, project, draft)
      const p = structuredClone(project)
      p.workers[2].queuePaused = true
      p.workers[0].queuePaused = true
      p.workers[0].run = { checking: true, task: 'Verify' }
      p.usage.workers[0].active = true
      p.usage.limits.concurrent = 2
      p.usage.waits = [{ task: 'Next', worker: 'Maya', kind: 'capacity', reason: 'All slots in use' }]
      const stage = (id, status, worker = 'Maya', deps = []) => ({ ...step(id, worker, ''), status, deps })
      p.tasks = [
        stage('active', 'working'),
        stage('Next', 'queued'),
        stage('Later', 'waiting', 'Maya', ['active']),
        stage('Check', 'waiting'),
        stage('Done', 'completed'),
        stage('Verify', 'waiting', 'Sam'),
        stage('Asking', 'waiting', 'Ari'),
      ]
      p.issues = [{ id: 'check', kind: 'check', worker: 'Maya', task: 'Check', title: 'Run check' }]
      const question = { kind: 'question', from: 'Ari', to: 'Maya', state: 'sent', task: 'Asking' }
      p.messages = [
        { ...question, id: 'a' },
        { ...question, id: 'b' },
      ]
      p.missions = [
        { id: 'run', goal: draft.goal, at: 1, steps: p.tasks.map(({ id }) => ({ id, task: id })) },
      ]
      await refresh(p, online)
      await button('Progress (1)').click()
      const row = (index) =>
        page
          .locator('.ms-update')
          .filter({ has: page.locator('.ms-title strong', { hasText: new RegExp('^' + index + '\\.') }) })
      await page.getByText('1 stage needs attention').waitFor()
      for (const i of [1, 5, 6]) assert.doesNotMatch(await row(i).innerText(), /Queue paused/)
      assert.match(await row(1).innerText(), /Working/)
      assert.match(await row(6).innerText(), /Verifying code/)
      assert.doesNotMatch(await row(2).innerText(), /slots|Usage|next available turn/)
      assert.match(await row(3).innerText(), /Waiting for active/)
      await row(4).getByRole('button', { name: 'Review check' }).click()
      assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'task', id: 'Check' })
      for (const i of [2, 3, 4, 7]) {
        const link = row(i).getByRole('button', { name: 'Queue paused · Open Maya to resume' })
        assert.equal(await link.count(), 1)
      }
      await row(2)
        .getByRole('button', { name: /Open Maya/ })
        .click()
      assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'thread', id: 'Maya' })
      p.messages[0].state = 'received'
      p.messages[1].attempt = 'active'
      await refresh(p, online)
      await row(7)
        .getByRole('button', { name: /Open Maya/ })
        .waitFor({ state: 'detached' })
      assert.match(await row(7).innerText(), /Waiting for a reply/)
      p.workers[2].queuePaused = false
      await refresh(p, online)
      await row(2).getByText('All slots in use').waitFor()
      await row(2).getByRole('button', { name: 'Usage & limits' }).waitFor()
      p.usage.waits[0].workspace = true
      p.usage.waits[0].reason = 'Waiting for a workspace turn slot.'
      await refresh(p, online)
      await row(2)
        .getByText(/Waiting for a workspace turn slot.*Overview/)
        .waitFor()
      assert.equal(await row(2).getByRole('button', { name: 'Usage & limits' }).count(), 0)
      assert.deepEqual(await page.evaluate(() => window.sent), [])
    },
  )

  await t.test(
    'live updates and local comparisons keep project controls and the retry payload intact',
    async (t) => {
      const { page, refresh, button, toggle, launch } = await setup(t, project, draft)
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert.match(await page.locator('.ms-preview-summary').innerText(), /2 independent · 2 of 3 slots free/)
      await toggle.press('Enter')
      const details = page.getByRole('region', { name: 'Launch details' })
      const content = await details.innerText()
      for (const fact of [
        'Stages 1, 2 · No prerequisites',
        'Your review',
        'verified commit',
        'Busy',
        'One at a time',
        'Turns 8',
        'Peer turns 2',
        'Possible overlaps',
      ])
        assert.ok(content.includes(fact), fact)
      for (const [name, kind, id] of [
        ['Review layout', 'issue', 'review'],
        ['Waiting for a reply', 'message', 'question'],
        ['Update theme · src/theme (working)', 'task', 'active'],
      ]) {
        await button(name).click()
        assert.deepEqual(await page.evaluate(() => window.opened), { kind, id })
      }
      const cap = page.getByLabel('Try a concurrent turn cap')
      await cap.fill('-1')
      await page.getByText(/whole number/).waitFor()
      await cap.fill('1')
      await page.getByText('Preview only · 0 free slots').waitFor()
      await cap.fill('0')
      await page.getByText('Preview only · no slot cap').waitFor()
      await cap.fill('6')
      await page.getByText('Preview only · 5 free slots').waitFor()
      assert.equal(await page.getByText(/2 of 3 slots free/).count(), 1)
      await refresh({ ...project, usage: undefined }, { online: false })
      await page.getByText(/Codex offline/).waitFor()
      await page.getByText('Preview only · free slots unknown').waitFor()
      await refresh({ ...project, paused: true }, { online: true, signedIn: false })
      await page.getByText(/Codex signed out/).waitFor()
      await page.getByText(/Project paused/).waitFor()
      assert.deepEqual(await page.evaluate(() => window.sent), [])
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem('relay:missions:draft:fixture'))),
        draft,
      )
      await launch.click()
      await page.getByText('Retry fixture').waitFor()
      await launch.click()
      assert.deepEqual(
        await page.evaluate(() => window.sent),
        Array(2).fill({ type: 'launchMission', data: draft }),
      )
    },
  )

  await t.test('320×568 dark mode, keyboard return, file and owner corrections', async (t) => {
    const { page, button, toggle, launch } = await setup(t, project, draft, true)
    const fits = async () =>
      assert.ok(
        await page.evaluate(() =>
          [...document.querySelectorAll('.missions,.ms-preflight,.ms-preview-details')].every(
            (el) => el.scrollWidth <= el.clientWidth,
          ),
        ),
      )
    await fits()
    await toggle.click()
    await fits()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    assert.ok(await focused(toggle))
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.press('Space')
    await button('Stage 2 · src/form').click()
    await focusedAboveFooter(page.locator('[name=files]'))
    assert.equal(await page.locator('[name=title]').inputValue(), 'Implement')
    await page.locator('[name=files]').fill('form')
    await page.getByText(/1 overlap ·/).waitFor()
    await toggle.click()
    await button('Change owner for stage 3').click()
    await focusedAboveFooter(page.locator('[name=worker]'))
    assert.equal(await page.locator('[name=title]').inputValue(), 'Check')
    await fits()
    assert.ok(await launch.isEnabled())
    assert.deepEqual(await page.evaluate(() => window.sent), [])
  })

  await t.test('320×568 expanded paused preview keeps review in sight on Tab', async (t) => {
    const { page, toggle } = await setup(t, { ...project, paused: true }, { ...draft, turnLimit: 10 }, true)
    await tabTo(page, toggle)
    await page.keyboard.press('Space')
    const details = page.getByRole('region', { name: 'Launch details' })
    const controls = await toggle.getAttribute('aria-controls')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.ok(controls)
    assert.equal(controls, await details.getAttribute('id'))
    const review = page.getByRole('checkbox', { name: 'Require my review before completion' })
    await tabTo(page, review)
    await focusedAboveFooter(review)
    assert.ok(await review.isChecked())
    await page.keyboard.press('Space')
    assert.equal(await review.isChecked(), false)
    assert.deepEqual(await page.evaluate(() => window.sent), [])
  })

  await t.test(
    '320×568 JSON preview tabs through visible fields and returns to the missing owner',
    async (t) => {
      const { page, button, launch } = await setup(
        t,
        project,
        { ...draft, steps: draft.steps.slice(0, 2) },
        true,
      )
      await button('JSON').press('Enter')
      await page.keyboard.press('Control+Enter')
      const preview = page.getByRole('complementary', { name: 'Import preview' })
      await preview.locator('h3:focus').waitFor()
      for (const stage of [1, 2]) {
        await page.keyboard.press('Tab')
        await focusedAboveFooter(preview.locator('summary').nth(stage - 1))
        await page.keyboard.press('Tab')
        await focusedAboveFooter(preview.getByRole('combobox', { name: 'Owner for stage ' + stage }))
      }
      await page.keyboard.press('Tab')
      assert.ok(await focused(button('Apply to draft')))
      await page.keyboard.press('Enter')
      await focusedAboveFooter(page.locator('[name=worker]'))
      assert.ok(await launch.isDisabled())
      assert.deepEqual(await page.evaluate(() => window.sent), [])
    },
  )

  await t.test(
    'Escape asks before discarding JSON when another tab invalidates the focused preview',
    async (t) => {
      const { page, button } = await setup(t, project, draft, true)
      const other = await page.context().newPage()
      await other.goto(page.url())
      await other.evaluate((args) => window.update(args), [project, online])
      await button('JSON').press('Enter')
      const editor = page.getByLabel('Workflow JSON', { exact: true })
      const edited = (await editor.inputValue()).replace('Ship pricing', 'Ship pricing and refunds')
      await editor.fill(edited)
      await editor.press('Control+Enter')
      await page.getByRole('complementary', { name: 'Import preview' }).locator('h3:focus').waitFor()
      await page.getByRole('combobox', { name: 'Owner for stage 1' }).focus()
      await other.getByRole('checkbox', { name: 'Require my review before completion' }).uncheck()
      await page
        .getByRole('alert')
        .filter({ hasText: /changed elsewhere/ })
        .waitFor()
      await page.keyboard.press('Escape')
      assert.ok(await editor.isVisible(), 'Escape closed Missions with unsaved JSON')
      assert.ok(await focused(button('Keep editing')))
      await page.keyboard.press('Enter')
      assert.equal(await editor.inputValue(), edited)
      assert.deepEqual(await page.evaluate(() => window.sent), [])
    },
  )

  await t.test(
    'Progress links a parked question to its asker without holding unrelated stages',
    async (t) => {
      const { page, button, refresh } = await setup(t, project, draft)
      const tasks = [
        { ...step('Asking', 'Sam', ''), status: 'waiting' },
        { ...step('Independent', 'Sam', ''), status: 'queued' },
        { ...step('Recipient', 'Ari', ''), status: 'queued' },
      ]
      const p = {
        ...project,
        tasks,
        missions: [{ id: 'run', goal: draft.goal, at: 1, steps: tasks.map(({ id }) => ({ task: id })) }],
        issues: [
          { id: 'check', kind: 'check', title: 'Run check', worker: 'Sam', task: 'outside' },
          {
            id: 'pair',
            kind: 'exchange',
            title: 'Review exchange',
            worker: 'Ari',
            message: 'announcement',
            deliveries: ['announcement', 'question'],
          },
        ],
        messages: [
          { id: 'question', kind: 'question', from: 'Sam', to: 'Ari', state: 'sent', task: 'Asking' },
        ],
      }
      await refresh(p, online)
      await button('Progress (1)').click()
      await page.getByText('1 stage needs attention').waitFor()
      const alert = page.locator('.ms-update[data-alert="true"]')
      assert.match(await alert.innerText(), /Asking/)
      await alert.getByRole('button', { name: 'Review exchange' }).click()
      assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'issue', id: 'pair' })
      const queued = page.locator('.ms-update[data-alert="false"]')
      assert.equal(await queued.count(), 2)
      for (const text of await queued.allInnerTexts())
        assert.match(text, /Queued for the next available turn/)

      p.issues[1].closed = 'Allowed'
      p.issues.push({ id: 'permission', kind: 'permission', worker: 'Ari', title: 'Allow command' })
      await refresh(p, online)
      await alert.getByRole('button', { name: 'Allow command' }).waitFor()
      assert.match(await alert.innerText(), /Recipient/)
      await page.getByText('Waiting for a reply.').first().waitFor()
      assert.deepEqual(await page.evaluate(() => window.sent), [])
    },
  )

  await t.test('a single valid demo stage launches directly without opening the preview', async (t) => {
    const plan = { ...draft, steps: [step('Read', 'Sam', '')] }
    const { page, launch } = await setup(
      t,
      {
        ...project,
        demo: true,
        workers: [agent('Sam', 1)],
        usage: undefined,
        tasks: [],
        messages: [],
        issues: [],
      },
      plan,
      true,
    )
    await page.getByText(/Demo tasks use no model calls/).waitFor()
    await launch.click()
    await page.getByText('Retry fixture').waitFor()
    assert.deepEqual(await page.evaluate(() => window.sent), [{ type: 'launchMission', data: plan }])
  })
})
