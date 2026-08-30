import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { decisionAlerts, reviewChanges } from '../server/project-notes.mjs'

async function mount(page) {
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
        import { useModalFocus } from './src/ModalFocus'
        import Missions from './src/missions/Missions'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('#root'))
        const mission = {kind:'missions', id:'ship'}
        window.routes = []
        window.actions = []
        function Shell({p, panel = mission}) {
          const focus = useModalFocus('panel', panel)
          const props = {
            panel, p, open: next => window.routes.push(next),
            act: type => window.actions.push(type), close: () => window.actions.push('close'),
            snapshot: {online:true,signedIn:true,projects:[p]}
          }
          return <div {...focus} className="app">
            <div className={'shade panel-' + panel.kind}>
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                {panel.kind === 'missions' ? <Missions {...props}/> : <Details {...props}/>}
              </div>
            </div>
          </div>
        }
        window.render = props => flushSync(() => root.render(<Shell {...props}/>))
        window.addEventListener('keydown', e => {
          if (e.key === 'Escape' && !e.defaultPrevented) window.actions.push('Escape')
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const body = '<!doctype html><style>' + output('.css') + '</style><div id="root"></div>'
  await page.route('https://relay.invalid/', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://relay.invalid/')
  await page.addScriptTag({ content: output('.js') })
}

const taskId = (n) => 'mission:ship:s' + n
function project() {
  const policy = (revision) => ({ id: 'policy', revision })
  const core = { id: 'core', revision: 3 }
  const retired = { id: 'retired', revision: 1 }
  const text = 'Publish ' + 'z'.repeat(260)
  const stage = (status, ...pins) => ({ status, decisionRefs: [core, ...pins] })
  const rows = [
    stage('queued', policy(1), retired),
    stage('waiting', policy(3)),
    stage('completed', policy(1)),
    stage('cancelled', policy(2)),
    stage('blocked', policy(2)),
    stage('queued', retired),
    stage('working', policy(1)),
    ...Array.from({ length: 5 }, () => stage('waiting')),
  ]
  const tasks = rows.map((row, i) => ({
    ...row,
    id: taskId(i + 1),
    mission: 'ship',
    step: 's' + (i + 1),
    title: 'Verify release',
    worker: i === 4 ? 'Bo' : i === 6 ? 'Cy' : 'Ari',
    at: 1,
    assignmentVersion: 'assignment-' + i,
    deps: row.status === 'waiting' ? [taskId(1)] : [],
  }))
  const steps = tasks.map((t) => ({ id: t.step, task: t.id }))
  const p = {
    id: 'project',
    name: 'Garden',
    cwd: '/fixture',
    branch: 'main',
    missions: [
      { id: 'ship', goal: 'Release', at: 2, steps, decisionRefs: [core, policy(1)] },
      { id: 'prior', goal: 'Release', at: 1, steps: [{ id: 's1', task: 'other' }] },
    ],
    workers: ['Ari', 'Bo', 'Cy'].map((id, skin) => ({ id, name: id, skin, chat: [], role: 'Engineer' })),
    notes: [
      { ...core, text, decision: true, at: 1 },
      {
        ...policy(3),
        text,
        decision: true,
        at: 1,
        history: [
          { revision: 1, text: 'First rule' },
          { revision: 2, text: 'Second rule' },
        ],
      },
      {
        id: 'retired',
        text: 'Former rule',
        decision: true,
        revision: 2,
        at: 1,
        withdrawn: true,
        history: [{ revision: 1, text: 'Former rule' }],
      },
      { id: 'finding', text: 'Unrelated finding', at: 2 },
    ],
    tasks: [...tasks].reverse(),
    messages: [],
    issues: [],
  }
  p.workers[2].run = { task: taskId(7), turn: 'active' }
  p.tasks.push({ ...tasks[0], mission: 'prior', id: 'other', decisionRefs: [] })
  p.issues.push({
    id: 'review',
    kind: 'review',
    worker: 'Bo',
    title: 'Review release',
    result: 'The checks passed.',
    at: 5,
    task: taskId(5),
    reviewChanges: reviewChanges(p, tasks[4]),
  })
  return p
}

const focused = (target) => target.evaluate((el) => document.activeElement === el)

test('mission decision status links each changed, withdrawn or historical stage to its own review', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission decision status checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mount(page)
  const render = (p, panel) =>
    page.evaluate((data) => window.render(data), {
      p: { ...p, issues: [...p.issues, ...decisionAlerts(p)] },
      panel,
    })
  const p = project()
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await render(p)
  const toggle = page.getByRole('button', { name: 'Decision status', exact: true })
  const region = page.getByRole('region', { name: 'Required decisions by stage' })
  const decision = (id) => region.locator('article[data-decision-id="' + id + '"]')
  const stage = (id, n) => decision(id).locator('button[data-stage="' + n + '"]')
  const routes = () => page.evaluate(() => window.routes.splice(0))
  const fits = () =>
    region.evaluate((el) =>
      [el.closest('.missions'), el, ...el.querySelectorAll('article,button')].every((node) => {
        const { left, right } = node.getBoundingClientRect()
        return left >= -1 && right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1
      }),
    )

  // The same long excerpt and stage title appear on distinct decision IDs.
  // Stages 1, 5, 6 and 7 have drift. Stage 1 has two changes and six
  // dependents, but still contributes exactly once.
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.match(await toggle.innerText(), /1 shared by all/)
  assert.match(await toggle.innerText(), /4 open stages affected/)
  const description = (target) =>
    target.evaluate((el) =>
      el
        .getAttribute('aria-describedby')
        .split(' ')
        .map((id) => document.getElementById(id).textContent)
        .join(' '),
    )
  assert.match(await description(toggle), /4 open stages affected/)
  for (let i = 0; i < 20 && !(await focused(toggle)); i++) await page.keyboard.press('Tab')
  assert.ok(await focused(toggle))
  await page.keyboard.press('Enter')
  assert.ok(await focused(region))
  assert.ok(await fits())
  await page.keyboard.press('Tab')
  assert.ok(
    await region.evaluate((el) => {
      const button = document.activeElement
      if (!el.contains(button) || button.tagName !== 'BUTTON') return false
      const { left, top, width, height } = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    }),
    'Tab reaches a visible individual action in the phone layout',
  )
  assert.equal(await region.locator('article').count(), 3)
  assert.doesNotMatch(await region.innerText(), /Unrelated finding|Approve all|Confirm all|Use v3/i)
  assert.match(await decision('retired').innerText(), /Withdrawn/i)
  assert.match(await decision('core').innerText(), /Current v3.*All 12 stages/i)
  assert.match(await description(stage('policy', 1)), /policy.*Changed.*v1.*v3.*Review decision/i)
  assert.match(await description(stage('core', 1)), /core.*Current v3/i)
  assert.ok(await stage('policy', 1).isVisible())
  assert.ok(await stage('policy', 3).isHidden())
  const otherStages = decision('policy').locator('summary')
  assert.match(await otherStages.innerText(), /1 current.*6 removed.*2 historical/i)
  await otherStages.press('Enter')
  assert.match(await description(stage('policy', 3)), /Completed.*Historical v1/i)
  const mixed = await decision('policy').innerText()
  for (const label of [
    'Mixed versions',
    'Changed',
    'Completed',
    'Cancelled',
    'No longer required',
    'v1',
    'v2',
    'v3',
  ])
    assert.ok(mixed.includes(label), label)
  assert.equal(await stage('retired', 8).count(), 0)
  assert.equal(await stage('core', 12).count(), 1)
  const jump = async (id, n, expected) => {
    await stage(id, n).press('Enter')
    const actual = await routes()
    assert.deepEqual(actual, [expected])
    return actual[0]
  }
  const task = (n) => ({ kind: 'task', id: taskId(n) })
  const confirm = await jump('policy', 1, task(1))
  const edit = await jump('retired', 6, { ...task(6), tab: 'edit' })
  const review = await jump('policy', 5, { kind: 'issue', id: 'review' })
  const history = await jump('policy', 3, task(3))
  await jump('policy', 4, task(4))
  await jump('policy', 7, task(7))
  await jump('policy', 8, task(8))
  await page.keyboard.press('Escape')
  assert.ok(await focused(toggle))
  assert.ok(await region.isHidden())

  // A long inline summary and a separate blockers control must leave
  // enough scrollable space to reach a graph card at the tablet breakpoint.
  await page.setViewportSize({ width: 761, height: 571 })
  await toggle.press('Enter')
  const card = page.getByRole('group', { name: 'Stage dependencies' }).getByRole('button').first()
  await card.focus()
  assert.ok(
    await card.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    }),
    'A focused card is visible while the decision summary is open',
  )
  await toggle.press('Enter')
  await page.setViewportSize({ width: 1260, height: 810 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await toggle.press('Space')
  assert.ok(await fits())
  const updated = structuredClone(p)
  const assignment = (n) => updated.tasks.find((t) => t.id === taskId(n))
  // The review ID and the first changed version stay the same, but its
  // scope grows to a second changed decision while Space is held.
  const broader = structuredClone(p)
  broader.notes.find((n) => n.id === 'core').revision = 4
  broader.issues[0].reviewChanges = reviewChanges(
    broader,
    broader.tasks.find((t) => t.id === taskId(5)),
  )
  const edited = structuredClone(p)
  edited.tasks.find((t) => t.id === taskId(1)).assignmentVersion = 'different'
  for (const [n, snapshot] of [
    [5, broader],
    [1, edited],
  ]) {
    await stage('policy', n).focus()
    await page.keyboard.down('Space')
    await render(snapshot)
    await page.keyboard.up('Space')
    assert.deepEqual(await routes(), [])
    assert.ok(await focused(region))
    await render(p)
  }
  // A review resolves mid-keypress. Never send Space to a replacement.
  await stage('policy', 5).focus()
  await page.keyboard.down('Space')
  updated.issues[0].closed = 'Accept result'
  assignment(5).status = 'completed'
  await render(updated)
  await page.keyboard.up('Space')
  assert.deepEqual(await routes(), [])
  assert.ok(await focused(region))
  assert.match(await toggle.innerText(), /3 open stages affected/)
  await otherStages.press('Enter')
  await jump('policy', 5, task(5))
  // A blocked review for an earlier revision cannot offer confirmation.
  assignment(5).status = 'blocked'
  delete updated.issues[0].closed
  updated.issues[0].reviewChanges[0].revision = 2
  await render(updated)
  await jump('policy', 5, task(5))
  assignment(6).mission = 'prior'
  await render(updated)
  assert.equal(await stage('retired', 6).count(), 0)
  // Stages 1, 5 (blocked again) and 7 still have known changes.
  assert.match(await toggle.innerText(), /3 open stages affected.*1 unknown/)
  assert.match(await decision('retired').innerText(), /1 known pin.*1 unknown/)
  const finished = structuredClone(p)
  for (const t of finished.tasks) if (t.status !== 'cancelled') t.status = 'completed'
  delete finished.workers[2].run
  finished.issues[0].closed = 'Accept result'
  await render(finished)
  assert.match(await toggle.innerText(), /History only/i)
  await page.locator('.ms-picker select').selectOption('prior')
  assert.equal(await toggle.count(), 0)

  // Resolve the exact routes through Relay’s existing panels. No action is
  // submitted merely by opening a task, assignment editor or result review.
  await render(p, confirm)
  assert.ok(await page.getByRole('button', { name: 'Use v3', exact: true }).isEnabled())
  await render(p, edit)
  assert.ok(await page.getByRole('checkbox', { name: /Former rule/ }).isChecked())
  await render(p, review)
  assert.equal(
    await page.getByRole('checkbox', { name: /I reviewed the changed decisions/ }).isChecked(),
    false,
  )
  await render(p, history)
  await page.getByText(/Completed work keeps these versions/).waitFor()
  assert.equal(await page.getByRole('button', { name: /^Use v/ }).count(), 0)
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  assert.deepEqual(errors, [])
})
