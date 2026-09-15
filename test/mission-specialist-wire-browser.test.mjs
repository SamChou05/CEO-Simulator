import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const ref = { task: 'planning', proposal: 'proposal', stage: 'verify' }
const key = 'relay:missions:proposal:' + JSON.stringify(['forms', ref.task, ref.proposal])
const specialist = {
  stage: ref.stage,
  name: 'Rae',
  role: 'Tester',
  reason: 'Mobile coverage',
  instructions: 'Test the narrow layout',
}
const steps = [
  { id: 'design', title: 'Design', worker: 'Bo', review: true, deps: [], codeDeps: [] },
  { id: 'verify', title: 'Verify', worker: 'Cy', review: false, deps: ['design'], codeDeps: ['design'] },
].map((s) => ({ ...s, files: 'form.ts', context: 'Preserve styles', expected: 'Mobile layout' }))

function project() {
  const proposal = {
    id: ref.proposal,
    goal: 'Build form',
    worker: 'Ada',
    steps,
    at: 10,
    attempt: 'run',
    specialist,
  }
  return {
    id: 'forms',
    name: 'Forms',
    branch: 'main',
    messages: [],
    notes: [],
    events: [],
    tasks: [
      {
        id: ref.task,
        title: 'Plan form',
        worker: 'Ada',
        planOnly: true,
        status: 'blocked',
        deps: [],
        proposal,
      },
    ],
    issues: [
      {
        id: 'review',
        kind: 'review',
        task: ref.task,
        proposalId: ref.proposal,
        worker: 'Ada',
        title: 'Review plan',
      },
    ],
    workers: ['Ada', 'Bo', 'Cy'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Engineer',
      lead: !skin,
      chat: [],
    })),
  }
}

async function bundle() {
  const { outputFiles } = await build({
    // Exercise the real planner independently of the specialist form's own confirmation UI.
    plugins: [
      {
        name: 'specialist-contract',
        setup(b) {
          b.onLoad({ filter: /[/\\]SpecialistReview\.tsx$/ }, () => ({
            loader: 'tsx',
            contents: `
        export function SpecialistReview({p,taskId,original,act,disabled,onSelect}) {
          const create = async () => {
            const specialistFor={task:taskId,proposal:original.id,stage:original.specialist.stage}
            const worker=await act('worker',{specialistFor})
            onSelect(worker)
          }
          return <fieldset disabled={disabled}>
            <button onClick={()=>onSelect(p.workers[1].id)}>Use existing</button>
            <button onClick={create}>Create specialist</button>
          </fieldset>
        }
      `,
          }))
        },
      },
    ],
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {Details} from './src/Details'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('.modal'))
      window.sent=[]
      const act=async(type,data)=>{
        sent.push({type,data})
        return type==='worker' ? new Promise(resolve=>window.finish=()=>resolve('new')) : data.missionId
      }
      window.show=(p,panel={kind:'missions',proposal:{task:'planning',id:'proposal'}})=>{
        window.source=p.tasks[0].proposal
        const Component=panel.kind==='missions'?Missions:Details
        flushSync(()=>root.render(<Component p={p} panel={panel} open={next=>window.show(p,next)} close={()=>{}} act={act}/>))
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

test('specialist choices belong only to the exact pending proposal draft', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for specialist planner checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function fixture(t) {
    const context = await browser.newContext({ offline: true, viewport: { width: 390, height: 844 } })
    context.setDefaultTimeout(4500)
    const errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    async function tab() {
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto('https://relay.invalid/')
      const show = (p = project(), panel) => page.evaluate(([p, panel]) => window.show(p, panel), [p, panel])
      const button = (name) => page.getByRole('button', { name, exact: true })
      const draft = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
      return { page, show, button, draft, tab, launch: button('Launch mission') }
    }
    return tab()
  }

  await t.test(
    'inbox suggestion is advisory and an explicit selection preserves edits through reload, template and launch',
    async (t) => {
      const { page, show, button, draft, launch } = await fixture(t)
      await show(project(), { kind: 'issue', id: 'review' })
      await page.locator('summary').filter({ hasText: 'Optional specialist · Stage 2' }).press('Enter')
      await page.getByText(specialist.reason).waitFor()
      await page.getByText('Instructions · ' + specialist.instructions).waitFor()
      await button('Edit and launch…').click()
      assert.deepEqual((await draft()).steps, steps)
      await page.locator('[name=title]').fill('Keep my edit')
      await page.locator('[name=turnLimit]').fill('4')
      await button('Use existing').click()
      const edited = [
        { ...steps[0], title: 'Keep my edit' },
        { ...steps[1], worker: 'Bo' },
      ]
      const plan = await draft()
      assert.deepEqual(plan.steps, edited)
      assert.equal(plan.turnLimit, 4)
      assert.equal(plan.specialist, undefined)
      assert.deepEqual(await page.evaluate(() => window.source), project().tasks[0].proposal)
      assert.deepEqual(await page.evaluate(() => window.sent), [])
      await page.reload()
      await show()
      assert.deepEqual(await draft(), plan)
      await button('Templates').click()
      await button('Save as template').click()
      await page.getByPlaceholder('Name this workflow').fill('Mobile')
      await button('Save template').click()
      const [template] = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('relay:missions:templates:forms')),
      )
      assert.deepEqual(template.steps, edited)
      assert.doesNotMatch(JSON.stringify(template), /specialist|Mobile coverage/)
      await launch.click()
      const sent = await page.evaluate(() => window.sent)
      assert.equal(sent.length, 1)
      assert.equal(sent[0].type, 'launchMission')
      assert.deepEqual(sent[0].data.steps, edited)
      assert.deepEqual(sent[0].data.proposal, { task: ref.task, id: ref.proposal })
      assert.doesNotMatch(JSON.stringify(sent), /specialist|Mobile coverage/)
    },
  )

  await t.test('an action reply waits for the linked worker, with no automatic launch', async (t) => {
    const { page, show, button, draft, launch } = await fixture(t)
    await show()
    await button('Create specialist').click()
    assert.ok(await launch.isDisabled())
    await page.evaluate(() => window.finish())
    await button('Keep current owner').waitFor()
    assert.ok(await launch.isDisabled())
    assert.deepEqual((await draft()).steps, steps)
    const p = project()
    p.workers.push({ ...p.workers[1], id: 'new', name: specialist.name, specialistFor: ref })
    await show(p)
    assert.equal((await draft()).steps[1].worker, 'new')
    assert.ok(await launch.isEnabled())
    assert.deepEqual(await page.evaluate(() => window.sent), [
      { type: 'worker', data: { specialistFor: ref } },
    ])
  })

  await t.test('reload during catch-up keeps the draft owner until a new explicit choice', async (t) => {
    const { page, show, button, draft, launch } = await fixture(t)
    await show()
    const before = await draft()
    await button('Create specialist').click()
    await page.evaluate(() => window.finish())
    await button('Keep current owner').waitFor()
    await page.reload()
    const p = project()
    p.workers.push({ ...p.workers[1], id: 'new', specialistFor: ref })
    await show(p)
    assert.deepEqual(await draft(), before)
    assert.deepEqual(await page.evaluate(() => window.sent), [])
    await launch.click()
    const [request] = await page.evaluate(() => window.sent)
    assert.equal(request.type, 'launchMission')
    assert.deepEqual(request.data.steps, steps)
  })

  await t.test('a mismatched worker arriving before the response cannot claim the stage', async (t) => {
    const { page, show, button, draft } = await fixture(t)
    await show()
    const before = await draft()
    await button('Create specialist').click()
    const p = project()
    p.workers.push({ ...p.workers[1], id: 'new', specialistFor: { ...ref, stage: 'design' } })
    await show(p)
    await page.evaluate(() => window.finish())
    await page.getByText(/could not be matched/).waitFor()
    assert.deepEqual(await draft(), before)
  })

  await t.test('changing the suggestion during creation cannot redirect the selection', async (t) => {
    const { page, show, button, draft } = await fixture(t)
    await show()
    const before = await draft()
    await button('Create specialist').click()
    const p = project()
    p.tasks[0].proposal.specialist = { ...specialist, stage: 'design' }
    p.workers.push({ ...p.workers[1], id: 'new', specialistFor: ref })
    await show(p)
    await page.evaluate(() => window.finish())
    await page.getByText(/Review the suggested stage/).waitFor()
    assert.deepEqual(await draft(), before)
  })

  await t.test('the delayed selection cannot overwrite another tab or follow a removed stage', async (t) => {
    const { page, show, button, draft, tab } = await fixture(t)
    await show()
    const other = await tab()
    await other.show()
    await button('Create specialist').click()
    await other.page.locator('[name=goal]').fill('Changed elsewhere')
    const newer = await other.draft()
    await button('Review updated plan').waitFor()
    assert.ok(await button('Use existing').isDisabled())
    await page.evaluate(() => window.finish())
    await button('Review updated plan').click()
    assert.deepEqual(await draft(), newer)
    await button('Use existing').click()
    await button('Remove stage').click()
    await button('Confirm removal').click()
    await page.getByText(/stage is no longer in this draft/).waitFor()
    assert.equal(await button('Create specialist').count(), 0)
    assert.deepEqual((await draft()).steps, [steps[0]])
  })
})
