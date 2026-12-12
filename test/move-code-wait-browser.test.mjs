import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

async function mount(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test reassignment waits')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/missions/missions.css'
        import {Office} from './src/Office'
        import {Work} from './src/Work'
        import {Details} from './src/Details'
        import {useSettings} from './src/preferences'
        import Progress from './src/missions/Progress'
        const root=createRoot(document.getElementById('root'))
        window.calls=[]
        const open=panel=>window.calls.push(panel)
        const act=async(type,data)=>window.calls.push({type,data})
        function App({p,view}){
          const ui=useSettings()
          if(view==='office')return <Office p={p} ui={ui} act={act} open={open} toggleFocus={()=>{}} focusMode={false}/>
          if(view==='list')return <Work p={p} page="list" projects={[p]} history={{}} ui={ui} go={open}/>
          if(view==='mission')return <div className="missions"><Progress p={p} open={open} missions={p.missions}
            display={{view:'list',change:()=>{}}} show={()=>{}} plan={()=>{}}/></div>
          return <div className="shade panel-task"><div className="modal">
            <Details p={p} panel={view} open={open} act={act} close={()=>{}}/>
          </div></div>
        }
        window.show=([p,view])=>flushSync(()=>root.render(<App p={p} view={view}/>))
      `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1060, height: 760 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="root" style="display:flex;width:100%;height:100dvh"></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (p, view) => page.evaluate((args) => window.show(args), [p, view])
  const calls = () => page.evaluate(() => window.calls.splice(0))
  return { page, show, calls, errors }
}

test('Office, List and Mission point to the receiving task, with no automatic recheck or connection to the former owner', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, calls, errors } = ui
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['Dev', 'QA'].map((name, skin) => ({
    name,
    skin,
    id: name,
    role: 'Engineer',
    chat: [],
    missionVersion: 'profile-' + name,
  }))
  const task = {
    id: 'verify',
    worker: 'QA',
    title: 'Verify release',
    status: 'waiting',
    deps: [],
    at: 1,
    assignmentVersion: 'reviewed',
    waitReason: 'Integrate the required commit and recheck this checkout.',
    attempts: [{ id: 'old', worker: 'Dev', status: 'interrupted', startedAt: 1, endedAt: 2 }],
    moveCommit: {
      attempt: 'old',
      worker: 'QA',
      branch: 'release',
      revision: 'a'.repeat(40),
      base: 'b'.repeat(40),
      count: 1,
      files: ['api.ts'],
    },
  }
  p.tasks.push(task)
  p.missions = [{ id: 'launch', goal: 'Release', at: 1, steps: [{ id: 'v', task: task.id }] }]
  const panel = { kind: 'task', id: task.id }
  async function follow(button) {
    await button.press('Enter')
    assert.deepEqual(await calls(), [panel])
  }
  await show(p, 'office')
  const station = page.locator('.station').filter({ hasText: 'QA' })
  assert.equal(await station.locator('.pill').innerText(), 'Needs code')
  assert.equal(await page.locator('.route').count(), 0)
  await follow(station.getByRole('button', { name: /QA · Reassignment commit.*recheck code/ }))
  await show(p, 'list')
  const row = page.locator('.thread-item').filter({ hasText: 'Verify release' })
  assert.match(await row.innerText(), /Needs code · Reassignment commit/)
  await follow(row.getByRole('button', { name: /Waiting · QA · Reassignment commit.*recheck code/ }))
  await page.setViewportSize({ width: 320, height: 660 })
  await show(p, 'mission')
  const stage = page.locator('.ms-update')
  assert.match(await stage.innerText(), /QA · Reassignment commit/)
  await page.getByRole('button', { name: 'Review blockers (1)' }).press('Enter')
  await follow(page.locator('.ms-blocker-action').filter({ hasText: 'QA' }))
  await follow(stage.getByRole('button', { name: /Open task to inspect or recheck code/ }))
  assert.ok(await stage.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await show(p, panel)
  await page.getByRole('button', { name: 'Inspect code prerequisites' }).press('Enter')
  assert.deepEqual(await calls(), [{ kind: 'codeReview', tab: 'consumer', id: task.id }])
  await page.getByRole('button', { name: 'Recheck code' }).press('Enter')
  assert.deepEqual(await calls(), [
    {
      type: 'recheck',
      data: { task: task.id, expectedAssignmentVersion: 'reviewed', expectedOwner: 'profile-QA' },
    },
  ])
  delete task.waitReason
  p.workers[1].run = { task: task.id, key: 'new', checking: true }
  await show(p, 'mission')
  assert.match(await stage.innerText(), /Verifying code/)
  assert.equal(await page.locator('.ms-blocker-toggle').count(), 0)
  delete task.moveCommit
  task.status = 'working'
  p.workers[1].run = { task: task.id, key: 'new', turn: 'turn' }
  await show(p, 'mission')
  assert.doesNotMatch(await stage.innerText(), /Reassignment commit|recheck code/)
  await show(p, 'list')
  assert.doesNotMatch(await row.innerText(), /Needs code|Reassignment commit/)
  await show(p, 'office')
  assert.equal(await station.locator('.pill').innerText(), 'Working')
  assert.equal(await page.locator('.thought.wait, .route').count(), 0)
  assert.deepEqual(await calls(), [])
  assert.deepEqual(errors, [])
})

test('the mission blocker and waiting lead both open the lead editor for a cancelled code dependency', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, calls, errors } = ui
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['QA', 'Dev'].map((id, skin) => ({
    id,
    name: id,
    skin,
    lead: !skin,
    role: 'Engineer',
    chat: [],
  }))
  const task = {
    id: 'verify',
    worker: 'QA',
    title: 'Review build',
    status: 'waiting',
    at: 1,
    deps: ['build'],
    codeDeps: ['build'],
    moveCommit: { worker: 'QA', attempt: 'old', revision: 'a'.repeat(40) },
    waitReason: '“Build” cannot provide a verified commit.',
  }
  p.tasks.push(task, {
    id: 'build',
    parent: task.id,
    worker: 'Dev',
    title: 'Build',
    status: 'cancelled',
    deps: [],
    at: 2,
  })
  p.missions = [{ id: 'launch', goal: 'Release', at: 1, steps: [{ id: 'v', task: task.id }] }]
  const edit = async (button) => {
    await button.press('Enter')
    assert.deepEqual(await calls(), [{ kind: 'task', id: task.id, tab: 'edit' }])
  }
  await show(p, 'office')
  assert.equal(await page.locator('.route').count(), 0)
  await edit(page.getByRole('button', { name: /Build.*Edit prerequisites/ }))
  await show(p, 'list')
  await edit(page.getByRole('button', { name: /Waiting · QA · .*Build.*Edit prerequisites/ }))
  await page.setViewportSize({ width: 320, height: 660 })
  await show(p, 'mission')
  await page.getByRole('button', { name: 'Review blockers (1)' }).press('Enter')
  await edit(page.locator('.ms-blocker-action'))
  await edit(page.locator('.ms-update').getByRole('button', { name: 'Edit prerequisites' }))
  assert.deepEqual(errors, [])
})
