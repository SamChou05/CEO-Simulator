import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
const work = { ...primary, id: 'work', name: 'Studio' }
const steps = ['Ada', 'Ben'].map((worker, i) => ({
  id: 's' + i,
  title: 'Stage ' + i,
  worker,
  context: '',
  expected: '',
  files: '',
  review: false,
  deps: i ? ['s0'] : [],
  codeDeps: [],
}))
const proposal = { id: 'plan', task: 'planning' }

test('only confirmed stage account conflicts block new missions and reviewed proposals', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Chromium for mission browser checks')
  }
  t.after(() => browser.close())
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
        const root=createRoot(document.querySelector('.modal'))
        window.calls=[]
        const open=panel=>window.opened=panel
        const act=async(type,data)=>{
          window.calls.push({type,data})
          throw Object.assign(new Error('Fixture response'),{rejected:window.rejected})
        }
        window.show=([p,panel,snapshot])=>flushSync(()=>root.render(
          <Missions p={p} panel={panel} snapshot={snapshot} open={open} act={act} close={()=>{}}/>
        ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 600 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const p = makeProject('Review', '/fixture', 'main')
  p.workers = ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    role: 'Dev',
    skin,
    chat: [],
    missionVersion: 'v' + skin,
    lead: !skin,
    accountId: skin ? 'work' : 'default',
  }))
  const panel = { kind: 'missions', tab: 'plan' }
  const show = (accounts, extra = {}) =>
    page.evaluate(
      (args) => window.show(args),
      [p, panel, { projects: [p], online: true, signedIn: true, accounts, ...extra }],
    )
  const calls = () => page.evaluate(() => window.calls)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const launch = button('Launch mission')
  const alert = page.getByRole('alert').filter({ hasText: 'New launch blocked' })
  const goal = page.getByLabel('Mission goal')
  const owner = page.locator('select[name=worker]')
  await page.evaluate(
    ([id, steps]) =>
      localStorage.setItem(
        'relay:missions:draft:' + id,
        JSON.stringify({ missionId: 'manual', goal: 'Manual', steps }),
      ),
    [p.id, steps],
  )
  for (const accounts of [
    [primary],
    [primary, { ...work, online: false }],
    [primary, { ...work, signedIn: false }],
  ]) {
    await show(accounts)
    assert.ok(await launch.isEnabled())
  }
  await show(undefined, { accountChanged: true })
  assert.ok(await launch.isDisabled())
  assert.match(await alert.innerText(), /Stage 1.*Ada.*Sign-in changed/)
  await show([primary, { ...work, provider: 'claude', name: 'Replacement' }])
  assert.ok(await launch.isDisabled())
  assert.match(await alert.innerText(), /Stage 2.*Ben.*Thread and account do not match/)
  assert.doesNotMatch(await alert.innerText(), /Replacement/)
  p.workers[1].threadAccountMismatch = true
  await show([primary, work])
  assert.ok(await launch.isDisabled())
  delete p.workers[1].threadAccountMismatch
  const held = { ...work, accountChanged: true }
  await show([primary, held])
  await goal.fill('Keep manual edits')
  await button('Connection settings').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'settings', tab: 'account' })
  await button('Launch preview').press('Enter')
  await button('Change stage owner').press('Enter')
  assert.ok(await owner.evaluate((el) => el === document.activeElement))
  assert.equal(await owner.inputValue(), 'Ben')
  await owner.selectOption('Ada')
  assert.ok(await launch.isEnabled())
  assert.equal(await goal.inputValue(), 'Keep manual edits')
  assert.deepEqual(await calls(), [])

  panel.proposal = proposal
  const task = {
    id: proposal.task,
    title: 'Plan',
    worker: 'Ada',
    planOnly: true,
    status: 'blocked',
    deps: [],
    assignmentVersion: 'v1',
    proposal: { ...proposal, worker: 'Ada', goal: 'Proposed', steps, at: 1 },
  }
  p.tasks.push(task)
  p.issues.push({ id: 'review', kind: 'review', worker: 'Ada', task: task.id, proposalId: proposal.id })
  await show([primary, held])
  assert.ok(await launch.isDisabled())
  assert.match(await alert.innerText(), /Stage 2.*Ben.*Sign-in changed/)
  assert.ok(await page.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await goal.fill('Retain proposal edits')
  await show([primary, work])
  assert.ok(await launch.isEnabled())
  await launch.press('Enter')
  await page.getByText('Fixture response').waitFor()
  await show([primary, held])
  const retry = button('Retry same launch')
  assert.ok(await retry.isEnabled())
  await page.evaluate(() => (window.rejected = true))
  await retry.press('Enter')
  await launch.waitFor()
  assert.ok(await launch.isDisabled())
  const requests = await calls()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(requests[0].type, 'launchMission')
  assert.deepEqual(requests[0].data.proposal, proposal)
  assert.equal(requests[0].data.goal, 'Retain proposal edits')
  assert.equal(await goal.inputValue(), 'Retain proposal edits')

  // A different draft must never reuse permission to replay a lost receipt.
  await show([primary, work])
  await page.evaluate(() => (window.rejected = false))
  await launch.press('Enter')
  await show([primary, held])
  await retry.waitFor()
  await goal.fill('Different proposal draft')
  assert.ok(await launch.isDisabled())
  assert.equal(await retry.count(), 0)
  const accepted = requests[0].data
  task.status = 'completed'
  task.proposal.mission = accepted.missionId
  p.issues[0].closed = 'Mission launched'
  const rows = steps.map(({ id }) => ({ id, task: 'task-' + id }))
  p.missions = [
    { id: accepted.missionId, goal: accepted.goal, steps: rows, proposal, proposalEdited: true, at: 3 },
  ]
  p.tasks.push(...steps.map((step, i) => ({ ...step, id: rows[i].task, status: 'queued', at: 3 })))
  await show([primary, held])
  await page.getByText('Edited before launch', { exact: true }).waitFor()
  assert.equal(await alert.count(), 0)
  assert.equal((await calls()).length, 3)
  assert.ok(
    await page.evaluate(() =>
      Object.values(localStorage).some((text) => text.includes('Different proposal draft')),
    ),
  )
  assert.deepEqual(errors, [])
})
