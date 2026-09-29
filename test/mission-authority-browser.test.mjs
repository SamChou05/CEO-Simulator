import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function panels() {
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
        import { Details } from './src/Details'
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('.modal'))
        const editing = location.pathname === '/worker'
        const Panel = editing ? Details : Missions
        const panel = editing ? { kind:'worker', id:'Sam' } : { kind:'missions', tab:'plan' }
        const act = async (type,data) => {
          const result = await window.dispatch(type,data)
          window.saved = type
          return result
        }
        window.show = snapshot => flushSync(() => root.render(
          <Panel panel={panel} p={snapshot.projects[0]} snapshot={snapshot}
            act={act} open={()=>{}} close={()=>{}} />
        ))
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
    <div class="app"><div class="shade panel-missions"><div class="modal" role="dialog"></div></div></div>
    <script>${code('.js')}</script>`
}

test('manual launch reviews changed owners and keeps the plan when a later edit beats the POST', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Profiles', '/fixture', 'main')
  p.paused = true
  p.workers = ['Sam', 'Jamie'].map((id, skin) => ({ id, name: id, role: 'Engineer', skin, chat: [] }))
  Object.assign(p.workers[1], { model: 'FixtureModel', effort: 'high' })
  db.save(p)
  const c = new Coordinator(
    db,
    Object.assign(new EventEmitter(), {
      online: false,
      models: [
        { id: 'FixtureModel', efforts: ['high'] },
        { id: 'HelperModel', efforts: ['medium'] },
      ],
    }),
  )
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission owner checks')
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  context.setDefaultTimeout(5000)
  const errors = []
  context.on('weberror', (event) => errors.push(event.error().message))
  t.after(() => assert.deepEqual(errors, []))
  const body = await panels()
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
  const launches = []
  await context.exposeFunction('dispatch', (type, data) => {
    if (type === 'launchMission') launches.push(data)
    return c.action({ type, key: id(), project: p.id, ...data })
  })
  const refresh = (page) => page.evaluate((s) => window.show(s), c.snapshot())
  async function tab(path) {
    const page = await context.newPage()
    await page.goto('https://relay.invalid/' + path)
    await refresh(page)
    return page
  }
  const plan = await tab('plan')
  await plan.setViewportSize({ width: 320, height: 568 })
  const editor = await tab('worker')
  const goal = (worker, text, expectedRevision = 0) =>
    editor.evaluate((data) => window.dispatch('workerGoal', data), { worker, text, expectedRevision })
  const button = (name) => plan.getByRole('button', { name, exact: true })
  const launch = button('Launch mission')
  const review = button('Review owner changes')
  const accept = button('Use current settings')
  const title = plan.getByLabel('Stage goal')
  await plan.getByLabel('Mission goal').fill('Ship pricing')
  await title.fill('Check pricing')
  await plan.locator('select[name=worker]').selectOption('Sam')
  await button('Launch preview').click()
  await goal('Jamie', 'Unrelated task')
  await refresh(plan)
  assert.ok(await launch.isEnabled())

  await editor.getByLabel('Role or purpose').fill('Reviewer')
  await editor.getByLabel('Team lead').check()
  await editor.locator('.rd-agent-options summary').click()
  await editor.getByLabel('Model', { exact: true }).selectOption('FixtureModel')
  await editor.getByLabel('Reasoning effort').selectOption('high')
  await editor.getByLabel('Custom instructions', { exact: true }).fill('Only review staged files')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await editor.waitForFunction(() => window.saved === 'editWorker')
  await refresh(plan)
  await review.waitFor()
  await title.fill('Check pricing and refunds')
  assert.ok(!(await launch.count()) || (await launch.isDisabled()))
  await review.press('Enter')
  await accept.waitFor()
  const settings = plan.getByRole('region', { name: 'Changed owner settings' })
  const focused = (element) => element.evaluate((el) => el === document.activeElement)
  assert.ok(await focused(settings))
  const details = await settings.innerText()
  for (const match of [/Reviewer/, /lead/i, /Jamie/, /Only review staged files/, /FixtureModel/, /high/i])
    assert.match(details, match)
  assert.ok(await plan.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // Repeated snapshots must neither steal focus nor leave a stale confirmation usable.
  await accept.focus()
  await refresh(plan)
  assert.ok(await focused(accept))
  await goal('Sam', 'Verify test coverage')
  await refresh(plan)
  await review.waitFor()
  assert.equal(await accept.count(), 0)
  await review.press('Enter')
  assert.match(await settings.innerText(), /Verify test coverage/)
  await accept.click()
  await launch.waitFor()
  assert.equal(launches.length, 0)

  // Tab B commits again before tab A receives its next snapshot.
  const version = () => c.snapshot().projects[0].workers.find((w) => w.id === 'Sam').missionVersion
  const reviewed = version()
  assert.ok(reviewed)
  await goal('Sam', 'Verify release notes', 1)
  await launch.click()
  await plan
    .getByRole('alert')
    .filter({ hasText: /changed/i })
    .waitFor()
  assert.deepEqual(launches[0].expectedOwners, [{ id: 'Sam', version: reviewed }])
  assert.equal(db.load()[0].tasks.length, 0)
  await refresh(plan)
  await review.click()
  assert.match(await settings.innerText(), /Verify release notes/)
  // Jamie is eligible for delegation but owns no stage. Changing only
  // Jamie’s turn settings must invalidate Sam’s open review.
  const helper = settings.locator('p').filter({ hasText: 'Jamie' })
  assert.match(await helper.innerText(), /FixtureModel · high reasoning/)
  await editor.evaluate(() =>
    window.dispatch('editWorker', {
      id: 'Jamie',
      name: 'Jamie',
      role: 'Engineer',
      skin: 1,
      model: 'HelperModel',
      effort: 'medium',
    }),
  )
  await refresh(plan)
  assert.equal(await accept.count(), 0, 'A stale helper review must not remain actionable')
  assert.ok(!(await launch.count()) || (await launch.isDisabled()))
  await review.press('Enter')
  assert.match(await helper.innerText(), /HelperModel · medium reasoning/)
  await accept.click()
  assert.equal(await title.inputValue(), 'Check pricing and refunds')
  const draft = await plan.evaluate((id) => localStorage.getItem('relay:missions:draft:' + id), p.id)
  const ownerData = [
    'Only review staged files',
    'Verify test coverage',
    'Verify release notes',
    reviewed,
    version(),
  ]
  assert.ok(
    ownerData.every((value) => !draft.includes(value)),
    'Owner settings leaked into the draft',
  )
  assert.equal(launches.length, 1)
  await launch.click()
  await plan.waitForFunction(() => window.saved === 'launchMission')
  assert.equal(launches.length, 2)
  assert.equal(launches[1].missionId, launches[0].missionId)
  assert.deepEqual(launches[1].expectedOwners, [{ id: 'Sam', version: version() }])
  assert.deepEqual(
    db.load()[0].tasks.map((t) => t.title),
    ['Check pricing and refunds'],
  )
})
