import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const source = { task: 'planning', id: 'proposal' }
const steps = [
  { id: 'design', title: 'Design form', worker: 'Bo', review: true, deps: [], codeDeps: [] },
  { id: 'verify', title: 'Test form', worker: 'Cy', review: false, deps: ['design'], codeDeps: ['design'] },
].map((step) => ({ ...step, context: 'Use existing styles', files: 'src/form', expected: 'Mobile layout' }))
const normal = JSON.stringify({
  missionId: 'manual',
  goal: 'Manual work',
  steps: [{ ...steps[0], id: 'copy', title: 'Write copy' }],
  turnLimit: 3,
})
const copyKey = (project, { task, id }) => 'relay:missions:proposal:' + JSON.stringify([project, task, id])

function project(id = 'forms', ref = source) {
  const proposal = { id: ref.id, goal: 'Build form', worker: 'Ada', steps, at: 10, attempt: 'run' }
  const task = {
    id: ref.task,
    title: 'Plan the new form',
    worker: 'Ada',
    status: 'blocked',
    planOnly: true,
    attempts: [{ id: 'run', worker: 'Ada', status: 'completed' }],
    deps: [],
    proposal,
  }
  const other = { ...steps[0], id: 'other', title: 'Separate work', status: 'completed' }
  const review = { id: 'review', kind: 'review', task: ref.task, worker: 'Ada', proposalId: ref.id }
  return {
    id,
    name: 'Forms',
    branch: 'main',
    tasks: [task, other],
    missions: [{ id: 'later', at: 30, goal: 'Unrelated', steps: [{ id: 'other', task: other.id }] }],
    issues: [{ ...review, title: 'Review plan' }],
    messages: [],
    notes: [],
    events: [],
    workers: ['Ada', 'Bo', 'Cy'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Engineer',
      lead: name === 'Ada',
      chat: [],
    })),
  }
}

// The server may publish a newer, unrelated run before the launch response is displayed.
function consumed(p, data, proposalEdited) {
  const state = structuredClone(p)
  const { missionId: id, goal, proposal, turnLimit } = data
  const task = (step) => 'mission:' + id + ':' + step
  state.tasks[0].proposal.mission = id
  state.tasks[0].status = 'completed'
  state.issues[0].closed = 'Mission launched'
  state.missions.push({
    id,
    at: 20,
    goal,
    proposal,
    proposalEdited,
    turnLimit,
    steps: data.steps.map(({ id }) => ({ id, task: task(id) })),
  })
  for (const step of data.steps) {
    state.tasks.push({
      ...step,
      id: task(step.id),
      status: 'queued',
      deps: step.deps.map(task),
      codeDeps: step.codeDeps.map(task),
    })
  }
  return state
}

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('.modal'))
        window.sent = []
        window.show = ([p, panel, fail]) => {
          const act = async (type,data) => {
            window.sent.push({type,data})
            if (fail) throw Error('Retry fixture')
            return data.missionId
          }
          flushSync(() => root.render(<Missions p={p} panel={{kind:'missions',...panel}}
            open={panel=>window.opened=panel} act={act} close={()=>{}} />))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style>
    <div class="app"><div class="shade panel-missions"><div class="modal" role="dialog"></div></div></div>
    <script>${code('.js')}</script>`
}

test('mission planner proposal copies, explicit launch and recovery', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission proposal checks')
  }
  t.after(() => browser.close())
  const body = await bundle()

  async function setup(t) {
    const context = await browser.newContext()
    context.setDefaultTimeout(4000)
    const errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    async function newTab() {
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto('http://127.0.0.1:49457/')
      const show = (p, panel = { proposal: source }, fail = false) =>
        page.evaluate((args) => window.show(args), [p, panel, fail])
      const stored = (key) => page.evaluate((key) => localStorage.getItem(key), key)
      const button = (name) => page.getByRole('button', { name, exact: true })
      return {
        page,
        show,
        stored,
        newTab,
        goal: page.locator('[name=goal]'),
        launch: button('Launch mission'),
        sent: () => page.evaluate(() => window.sent),
        async checkSource() {
          await button('Open planning task').click()
          assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'task', id: source.task })
        },
      }
    }
    const first = await newTab()
    await first.page.evaluate((text) => localStorage.setItem('relay:missions:draft:forms', text), normal)
    return first
  }

  function history() {
    const p = consumed(project(), { missionId: 'prior', goal: 'Build form', steps, proposal: source })
    const run = p.missions.at(-1)
    for (const step of run.steps) {
      const task = p.tasks.find((t) => t.id === step.task)
      Object.assign(task, { mission: run.id, step: step.id, assignmentVersion: 'before' })
    }
    return p
  }

  await t.test(
    'consuming a different proposal preserves unapplied JSON in the separate layout planner',
    async (t) => {
      const { page, show, sent } = await setup(t)
      const previous = history()
      const p = project()
      const run = previous.missions.at(-1)
      delete run.proposal
      p.missions = [run]
      p.tasks.push(...previous.tasks.slice(-2))
      await show(p)
      const click = (name) => page.getByRole('button', { name, exact: true }).click()
      await click('Progress (1)')
      await click('Reuse stage layout')
      await click('Create separate draft')
      await click('JSON')
      const json = page.locator('.ms-json-source textarea')
      await json.fill('Unapplied edit')
      await show(consumed(p, { missionId: 'another', goal: 'New work', steps, proposal: source }))
      assert.equal(await json.inputValue(), 'Unapplied edit')
      await click('Back to plan')
      await click('Discard edits')
      await click('Back to progress')
      assert.equal(await page.locator('.ms-picker select').inputValue(), run.id)
      assert.deepEqual(await sent(), [])
    },
  )

  await t.test(
    'a layout blocks hidden decision requirements and sends only visible settings after correction',
    async (t) => {
      const { page, show, launch, sent } = await setup(t)
      const p = history()
      const key = 'relay:missions:layout:' + JSON.stringify([p.id, 'prior'])
      const plan = { missionId: 'separate', goal: 'Independent plan', steps }
      const github = { repo: 'org/forms', kind: 'issue', number: 7 }
      // Existing layout drafts can contain extra fields. Never silently
      // strip decision requirements or send hidden sources to the host.
      const draft = {
        ...plan,
        proposal: source,
        source: { github, stepId: 'design' },
        steps: steps.map((s) => ({
          ...s,
          github,
          requireCheck: true,
          parent: 'other',
          decisionRefs: [{ id: 'pin', revision: 2 }],
        })),
      }
      await page.evaluate(([key, draft]) => localStorage.setItem(key, JSON.stringify(draft)), [key, draft])
      await show(p, { proposal: source }, true)
      await page.getByRole('button', { name: 'Reuse stage layout' }).click()
      const resume = page.getByRole('button', { name: 'Resume draft' })
      const saved = page.getByLabel('Saved draft')
      await saved.waitFor()
      assert.equal(await resume.count(), 0)
      assert.deepEqual(JSON.parse(await saved.inputValue()), draft)
      assert.deepEqual(await sent(), [])

      // Correct only the unsupported pins. All other extra fields still
      // have to be excluded from the request on resume.
      for (const step of draft.steps) delete step.decisionRefs
      await page.evaluate(
        ([key, draft]) => {
          localStorage.setItem(key, JSON.stringify(draft))
          window.dispatchEvent(new StorageEvent('storage', { key }))
        },
        [key, draft],
      )
      await resume.click()
      await launch.click()
      await page.getByText('Retry fixture').waitFor()
      assert.deepEqual(await sent(), [{ type: 'launchMission', data: plan }])
    },
  )

  await t.test(
    'a separate layout from proposal progress requires current review and protects edits in a second tab',
    async (t) => {
      const { page, show, goal, launch, stored, sent, newTab } = await setup(t)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const p = history()
      const run = p.missions.at(-1)
      const key = 'relay:missions:layout:' + JSON.stringify([p.id, run.id])
      await page.setViewportSize({ width: 320, height: 568 })
      await show(p)
      const reuse = button('Reuse stage layout')
      await reuse.click()
      assert.ok(await page.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth))
      const create = button('Create separate draft')
      await create.focus()
      await page.keyboard.down('Space')
      p.tasks.at(-1).assignmentVersion = 'after'
      await show(p)
      await page.keyboard.up('Space')
      await button('Review updated layout').click()
      assert.equal(await stored(key), null)
      await create.click()
      await goal.fill('Separate plan')
      assert.ok(await launch.isDisabled())
      assert.equal(await button('Open planning task').count(), 0)
      await button('Back to progress').click()
      assert.ok(await reuse.evaluate((el) => el === document.activeElement))
      await reuse.click()
      await button('Discard draft').click()
      await button('Confirm discard').waitFor()

      const other = await newTab()
      await other.show(p)
      await other.page.getByRole('button', { name: 'Reuse stage layout' }).click()
      await other.page.getByRole('button', { name: 'Resume draft' }).click()
      await other.goal.fill('Edited elsewhere')
      await page.getByText('Edited elsewhere', { exact: true }).waitFor()
      assert.equal(await button('Confirm discard').count(), 0)
      await button('Resume draft').click()
      assert.equal(await goal.inputValue(), 'Edited elsewhere')
      assert.equal(await stored('relay:missions:draft:forms'), normal)
      assert.equal(await stored(copyKey(p.id, source)), null)
      assert.deepEqual(await sent(), [])
      assert.deepEqual(await other.sent(), [])
    },
  )

  await t.test(
    'copies are scoped to project, task and proposal and survive reload without templates',
    async (t) => {
      const { page, goal, show, sent, stored } = await setup(t)
      const cases = [
        ['forms', source],
        ['forms', { ...source, task: 'second-planning' }],
        ['forms', { ...source, id: 'replacement' }],
        ['billing', source],
      ]
      const copies = new Map()
      for (const [id, ref] of cases) {
        await show(project(id, ref), { proposal: ref })
        assert.equal(await goal.inputValue(), 'Build form')
        const key = copyKey(id, ref)
        const initial = JSON.parse(await stored(key))
        assert.deepEqual(initial.steps, steps)
        assert.ok(initial.missionId && initial.missionId !== 'manual')
        await goal.fill('Edit ' + copies.size)
        const copy = JSON.parse(await stored(key))
        assert.notEqual(copy.missionId, initial.missionId)
        assert.deepEqual(copy.steps, steps)
        assert.equal(copy.turnLimit, undefined)
        assert.equal(copy.goal, 'Edit ' + copies.size)
        copies.set(key, copy)
      }
      assert.deepEqual(await sent(), [])
      await page.reload()
      for (const [id, ref] of cases) {
        await show(project(id, ref), { proposal: ref })
        const key = copyKey(id, ref)
        assert.equal(await goal.inputValue(), copies.get(key).goal)
        assert.deepEqual(JSON.parse(await stored(key)), copies.get(key))
        assert.equal(await stored('relay:missions:templates:' + id), null)
      }
      assert.equal(await stored('relay:missions:draft:forms'), normal)
      assert.deepEqual(await sent(), [])
    },
  )

  await t.test(
    'repair an archived owner, explicitly retry one launch and track its edited proposal',
    async (t) => {
      const { page, show, launch, stored, sent, checkSource } = await setup(t)
      const p = project()
      await page.setViewportSize({ width: 320, height: 568 })
      await show(p)
      await page.getByText('Lead proposal', { exact: true }).waitFor()
      await checkSource()
      p.workers[1].archived = true
      await show(p, { proposal: source }, true)
      assert.ok(await launch.isDisabled())
      assert.equal(await page.locator('[name=worker]').inputValue(), '')
      await page.locator('[name=worker]').selectOption('Ada')
      await page.getByLabel('Mission turn limit').fill('8')
      const draft = JSON.parse(await stored(copyKey(p.id, source)))
      assert.deepEqual(draft.steps, [{ ...steps[0], worker: 'Ada' }, steps[1]])
      assert.deepEqual(await sent(), [])
      await launch.click()
      await page.getByText('Retry fixture').waitFor()
      const data = {
        missionId: draft.missionId,
        goal: 'Build form',
        steps: draft.steps,
        turnLimit: 8,
        proposal: source,
      }
      const request = { type: 'launchMission', data }
      assert.deepEqual(await sent(), [request])
      await page.reload()
      await show(p)
      await launch.click()
      assert.deepEqual(await sent(), [request])
      await show(consumed(p, data, true))
      await page.getByText('Edited before launch', { exact: true }).waitFor()
      assert.equal(await page.locator('.ms-picker select').inputValue(), draft.missionId)
      await checkSource()
      assert.equal(await stored('relay:missions:draft:forms'), normal)
      assert.equal(await stored('relay:missions:templates:forms'), null)
      assert.deepEqual(await sent(), [request])
    },
  )

  await t.test('promoting a proposed owner invalidates the open plan without losing its edits', async (t) => {
    const { page, show, launch, goal, sent, stored } = await setup(t)
    const p = project()
    p.tasks[0].assignmentVersion = 'original'
    for (const w of p.workers) w.missionVersion = w.id
    await show(p)
    await goal.fill('Build accessible form')
    const draft = JSON.parse(await stored(copyKey(p.id, source)))
    await launch.focus()
    await page.keyboard.down('Space')
    p.workers[0].lead = false
    p.workers[1].lead = true
    p.workers[1].missionVersion = 'new-lead'
    await show(p)
    await page.keyboard.up('Space')
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Review owner changes').click()
    await page
      .getByRole('region', { name: 'Changed owner settings' })
      .getByText(/Team lead/)
      .waitFor()
    await button('Use current settings').click()
    assert.deepEqual(await sent(), [])
    await launch.click()
    const [{ data }] = await sent()
    assert.deepEqual(data, {
      ...draft,
      proposal: source,
      expectedAssignmentVersion: 'original',
      expectedOwners: [
        { id: 'Bo', version: 'new-lead' },
        { id: 'Cy', version: 'Cy' },
      ],
    })
    assert.equal(await stored('relay:missions:draft:forms'), normal)
  })

  await t.test('a launch in another tab routes the original editor to that exact run', async (t) => {
    const first = await setup(t)
    const p = project()
    await first.show(p)
    const initial = JSON.parse(await first.stored(copyKey(p.id, source)))
    await first.page.reload()
    await first.show(p)
    const second = await first.newTab()
    await second.show(p)
    assert.deepEqual(JSON.parse(await second.stored(copyKey(p.id, source))), initial)
    await first.launch.focus()
    await first.page.keyboard.down('Space')
    assert.deepEqual(await second.sent(), [])
    await second.launch.click()
    const [request] = await second.sent()
    assert.equal(request.type, 'launchMission')
    assert.equal(request.data.missionId, initial.missionId)
    assert.equal(request.data.turnLimit, undefined)
    assert.deepEqual(request.data.proposal, source)
    assert.deepEqual(request.data.steps, steps)
    const snapshot = consumed(p, request.data, false)
    await second.show(snapshot)
    await first.show(snapshot)
    await first.page.keyboard.up('Space')
    for (const tab of [first, second]) {
      assert.equal(await tab.page.locator('.ms-picker select').inputValue(), request.data.missionId)
      await tab.page.getByText('Launched as proposed', { exact: true }).waitFor()
      await tab.checkSource()
    }
    assert.deepEqual(await first.sent(), [])
    assert.deepEqual(await second.sent(), [request])
    assert.equal(await first.stored('relay:missions:draft:forms'), normal)
  })

  await t.test(
    'a consumed proposal waits for its run and explicit mission links select the right run',
    async (t) => {
      const { page, show, goal, sent, stored } = await setup(t)
      const data = { missionId: 'launched', goal: 'Build form', steps, proposal: source }
      const snapshot = consumed(project(), data, false)
      await show({ ...snapshot, missions: [] })
      assert.equal(
        await page.getByRole('button', { name: /^(Plan a mission|Launch mission|Plan)$/ }).count(),
        0,
      )
      assert.equal(await goal.count(), 0)
      await show(snapshot)
      const picker = page.locator('.ms-picker select')
      assert.equal(await picker.inputValue(), data.missionId)
      for (const id of ['later', data.missionId]) {
        await show(snapshot, { id })
        assert.equal(await picker.inputValue(), id)
      }
      assert.equal(await stored('relay:missions:draft:forms'), normal)
      assert.deepEqual(await sent(), [])
    },
  )

  await t.test(
    'a confirmed assignment change invalidates the open review but retains the edited draft',
    async (t) => {
      const { page, show, goal, launch, stored, sent } = await setup(t)
      const p = project()
      p.tasks[0].assignmentVersion = 'before'
      await show(p)
      await goal.fill('Audit the new form')
      const key = copyKey(p.id, source)
      const draft = await stored(key)
      await launch.focus()
      await page.keyboard.down('Space')
      p.issues[0].reviewChanges = [{ id: 'scope', revision: 2 }]
      await show(p)
      p.issues[0].reviewChanges = []
      p.tasks[0].assignmentVersion = 'after'
      await show(p)
      await page.keyboard.up('Space')
      assert.equal(await launch.count(), 0)
      assert.match(await page.getByRole('alert').innerText(), /planning assignment changed/i)
      assert.equal(await stored(key), draft)
      assert.deepEqual(await sent(), [])

      await page.reload()
      await show(p)
      assert.equal(await goal.inputValue(), 'Audit the new form')
      await launch.click()
      const [request] = await sent()
      assert.equal(request.data.expectedAssignmentVersion, 'after')
      assert.equal(request.data.missionId, JSON.parse(draft).missionId)
    },
  )

  await t.test('a closed proposal cannot launch or fall back to a regular plan', async (t) => {
    const { show, goal, launch, stored, sent } = await setup(t)
    const p = project()
    await show(p)
    await goal.fill('Unlaunched edit')
    p.tasks[0].status = 'cancelled'
    p.tasks[0].proposal.declinedAt = 40
    p.issues[0].closed = 'Declined proposal'
    await show(p)
    assert.equal(await goal.count(), 0)
    assert.ok(!(await launch.isVisible()) || (await launch.isDisabled()))
    assert.equal(await stored('relay:missions:draft:forms'), normal)
    assert.deepEqual(await sent(), [])
  })

  await t.test('a decision revision pauses Apply without losing unapplied JSON', async (t) => {
    const { page, show, sent, stored } = await setup(t)
    const p = project()
    await show(p)
    const key = copyKey(p.id, source)
    const before = await stored(key)
    await page.getByRole('button', { name: 'JSON', exact: true }).click()
    const editor = page.getByLabel('Workflow JSON', { exact: true })
    const apply = page.getByRole('button', { name: 'Apply to draft' })
    const text = JSON.stringify({ ...JSON.parse(await editor.inputValue()), goal: 'Build accessible form' })
    await editor.fill(text)
    await editor.press('Control+Enter')
    await apply.focus()
    p.issues[0].reviewChanges = [{ id: 'decision', revision: 2 }]
    await show(p)
    assert.equal(await editor.inputValue(), text)
    await editor.press('Control+Enter')
    assert.equal(await apply.count(), 0)
    p.issues[0].reviewChanges = []
    await show(p)
    assert.ok(await apply.isEnabled())
    assert.equal(await editor.inputValue(), text)
    assert.equal(await stored(key), before)
    assert.deepEqual(await sent(), [])
  })
})
