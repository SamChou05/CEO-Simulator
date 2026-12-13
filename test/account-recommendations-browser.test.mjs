import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const account = (id, name, efforts) => ({
  id,
  name,
  provider: 'codex',
  online: true,
  signedIn: true,
  models: [{ id: 'A', name: 'A', efforts }],
  defaultModel: 'A',
})
const primary = account('default', 'Default', ['medium', 'high'])
const studio = account('work', 'Studio', ['high', 'xhigh'])
const order = [studio, primary].map(({ id, name }) => ({ id, name }))
const worker = {
  id: 'w',
  name: 'Sam',
  role: 'Dev',
  skin: 0,
  chat: [],
  model: 'A',
  effort: 'medium',
  nextSettings: { model: 'A', effort: 'medium' },
}
const base = {
  id: 'one',
  name: 'Design',
  cwd: '/fixture',
  workers: [worker],
  issues: [],
  tasks: [],
  messages: [],
  usage: { workers: [{ worker: 'w', active: false }], limits: { concurrent: 2, turns: 0, peer: 0 } },
}
const plan = {
  missionId: 'draft',
  goal: 'Release checks',
  steps: [1, 2].map((i) => ({
    id: 's' + i,
    title: 'Review ' + i,
    worker: 'w',
    context: '',
    expected: '',
    files: 'part' + i,
    deps: [],
    codeDeps: [],
    review: false,
  })),
}

async function setup(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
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
   import './src/themes.css'
   import {PreferencesPanel} from './src/PreferencesPanel'
   import {defaults} from './src/preferences'
   import Missions from './src/missions/Missions'
   import AccountUsage from './src/usage/AccountUsage'
   import {pruneQuota} from './src/usage/quotaObservation'
   const root=createRoot(document.querySelector('.modal'))
   window.sent=[]
   async function act(type,data){
      window.sent.push({type,...data})
      if(type==='readQuota' && window.delay) await new Promise(resolve=>window.complete=resolve)
      if(type==='readQuota') return {status:'ok',checkedAt:Date.now(),buckets:window.buckets ?? [{label:'Codex',windows:[{kind:'primary',usedPercent:100,resetsAt:null,minutes:300}]}]}
   }
   window.show=({view,p,snapshot,proposal})=>{
      document.querySelector('.shade').className='shade panel-'+view
      pruneQuota(p.activityStale ? undefined : snapshot.accounts)
      const props={p,snapshot,act,open:()=>{},close:()=>{},panel:{kind:view,proposal}}
      flushSync(()=>root.render(
         view==='settings'? <PreferencesPanel {...props} s={{...snapshot,projects:[p]}} ui={{prefs:defaults,view:()=>{}}}/>:
         view==='usage'? <AccountUsage {...props} data={{rows:[]}}/>:<Missions {...props}/>
      ))
   }
   `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 740 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html data-theme="dark"><div class="app"><div class="shade"><div class="modal"></div></div></div></html>',
    }),
  )
  await page.goto('https://relay.test/')
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const draft = 'relay:missions:draft:one'
  await page.evaluate(([key, plan]) => localStorage.setItem(key, JSON.stringify(plan)), [draft, plan])
  const show = (view, p = base, second = studio, { proposal, occupied = 3 } = {}) =>
    page.evaluate((input) => window.show(input), {
      view,
      proposal,
      p,
      snapshot: {
        ...primary,
        accounts: [primary, second],
        workspaceCapacity: { limit: 3, occupied, connecting: 0, revision: 1 },
      },
    })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const enter = (name) => button(name).press('Enter')
  const sent = () => page.evaluate(() => window.sent)
  const fits = (selector) => page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth)
  return { page, errors, show, enter, button, sent, fits, draft }
}

test('approve an order explicitly and compare accounts without changing the selected mission owner', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, errors, show, enter, button, sent, fits, draft } = ui
  await show('settings')
  await enter('Review accounts')
  await enter('Approve Default')
  await enter('Approve Studio')
  await enter('Move Studio up')
  assert.equal(await button('Move Studio down').evaluate((el) => document.activeElement === el), true)
  assert.ok(await fits('.account-order'))
  assert.deepEqual(await sent(), [])
  await enter('Save order')
  assert.equal(await button('Review accounts').evaluate((el) => document.activeElement === el), true)
  assert.deepEqual(await sent(), [{ type: 'accountRecommendations', expectedRevision: 0, order }])
  const p = { ...base, effortPolicy: 'medium', accountRecommendations: { revision: 1, order } }
  await show('settings', p)
  await enter('Review accounts')
  await enter('Remove Default')
  await show('settings', { ...p, accountRecommendations: { revision: 2, order } })
  assert.ok(await button('Save order').isDisabled())
  await enter('Reload order')
  assert.ok(await button('Remove Default').isVisible())

  const preview = async () => {
    await enter('Launch preview')
    await page.locator('.ms-accounts > summary').press('Space')
  }
  const advice = page.locator('.ms-account-advice')
  const text = () => advice.innerText()
  await show('missions')
  await preview()
  assert.equal(await advice.count(), 0)
  await show('missions', p)
  assert.match(await text(), /Consider Studio.*high reasoning \(worker policy\).*Quota unchecked/)
  assert.match(await page.locator('.ms-accounts').innerText(), /0 workspace slots free/)
  await advice.locator('summary').press('Enter')
  await show('missions', p, { ...studio, online: false })
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio · Offline/)
  await show('missions', p, { ...studio, models: [] })
  assert.match(await text(), /Studio · Model support unknown/)
  await show('missions', p, { ...studio, name: 'Renamed' })
  assert.match(await text(), /Studio · Missing or renamed/)
  await show('missions', { ...p, workers: [{ ...worker, nextSettings: {} }] })
  assert.match(await text(), /Next model unknown/)
  await show('missions', p, { ...studio, signedIn: false })
  assert.match(await text(), /Studio · Signed out/)
  await show('missions', p, account('work', 'Studio', ['low']))
  assert.match(await text(), /Studio · Choose a model supporting Medium or High/)
  await show('missions', { ...p, effortPolicy: 'off' })
  assert.match(await text(), /Studio · medium reasoning not listed/)
  await show('missions', {
    ...p,
    workers: [{ ...worker, lead: true, nextSettings: { model: 'A', effort: 'high' } }],
  })
  assert.match(await text(), /Consider Studio.*xhigh reasoning \(lead policy\)/)
  // Resolve the actual role choice on each account. Studio lists A but
  // defaults to B, so inheriting the account default cannot preserve A.
  const dual = {
    ...studio,
    defaultModel: 'B',
    models: [...studio.models, { id: 'B', name: 'B', efforts: ['high', 'xhigh'] }],
  }
  const inherited = { ...worker, model: undefined }
  await show('missions', { ...p, workers: [inherited] }, dual)
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio · Would use B instead of A/)
  const roles = { ...p, workerModel: 'A', leadModel: 'B' }
  await show('missions', { ...roles, workers: [inherited] }, dual)
  assert.match(await text(), /Consider Studio.*A · high reasoning/)
  const heldLead = {
    ...inherited,
    lead: true,
    nextSettings: { model: 'B' },
    effortHold: 'Role model unavailable',
  }
  await show('missions', { ...roles, workers: [heldLead] }, dual)
  assert.match(await text(), /Consider Studio.*B · xhigh reasoning/)
  await show('missions', { ...roles, workers: [heldLead] }, studio)
  assert.match(await text(), /No confirmed match/)
  await show(
    'missions',
    { ...roles, workers: [{ ...worker, lead: true, nextSettings: { model: 'A', effort: 'high' } }] },
    dual,
  )
  assert.match(await text(), /Consider Studio.*A · xhigh reasoning/)
  // A projected model from an older policy must not override the new role.
  await show('missions', { ...roles, workers: [{ ...inherited, lead: true }] }, dual)
  assert.match(await text(), /Next settings changed/)
  assert.doesNotMatch(await text(), /Consider|Keep Default/)
  await show(
    'missions',
    { ...roles, workers: [{ ...inherited, nextSettings: { model: 'A', effort: 'high' } }] },
    dual,
  )
  assert.match(await text(), /Next settings changed/)
  await show('missions', { ...p, storageHold: { id: 'retry', since: 1 } })
  assert.match(await text(), /Wait for a current/)
  await show('missions', { ...p, activityStale: true })
  assert.match(await text(), /Wait for a current/)
  assert.doesNotMatch(await text(), /Consider|Keep Default/)
  await show('missions', p)
  for (const i of [1, 2]) await page.getByLabel('Pin stage ' + i + ' to Default').press('Space')
  assert.match(await text(), /Pinned for this preview/)
  await enter('Launch preview')
  await enter('Launch preview')
  await page.locator('.ms-accounts > summary').press('Enter')
  assert.doesNotMatch(await text(), /Consider Studio/)
  await page.getByLabel('Pin stage 1 to Default').press('Space')
  assert.match(await text(), /Unpinned stages only · Consider Studio/)
  assert.ok(await fits('.ms-preview-details'))
  assert.ok(await button('Launch mission').isEnabled())
  assert.deepEqual(
    (await sent()).map((a) => a.type),
    ['accountRecommendations'],
  )
  assert.deepEqual(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).steps.map((s) => s.worker), draft),
    ['w', 'w'],
  )

  await show('usage', p)
  await page.getByLabel('Quota for').selectOption('work')
  await enter('Check quota')
  await show('missions', p)
  await preview()
  assert.match(await text(), /Keep Default/)
  await advice.locator('summary').press('Space')
  assert.match(await text(), /Studio .*Quota window reported 100%/)
  await page.evaluate(() => {
    const now = Date.now()
    Date.now = () => now + 300001
  })
  await show('missions', p)
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio .*Quota check expired/)
  await show('missions', p, { ...studio, online: false })
  await show('missions', p)
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio .*Quota needs a new check/)
  assert.doesNotMatch(await text(), /Consider Studio|100%/)
  assert.deepEqual((await sent()).slice(1), [{ type: 'readQuota', accountId: 'work' }])
  // A late read cannot restore a report after this connection went away.
  await show('usage', p)
  await page.evaluate(() => (window.delay = true))
  await page.getByLabel('Quota for').selectOption('work')
  await enter('Check quota')
  await show('missions', p, { ...studio, online: false })
  await show('missions', p)
  await preview()
  await page.evaluate(() => window.complete())
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio .*Quota needs a new check/)
  assert.doesNotMatch(await text(), /Consider Studio|100%/)
  // An anonymous additional bucket may constrain the model even when
  // the main window looks healthy. Recheck explicitly after reconnect.
  await page.evaluate(() => {
    window.delay = false
    window.buckets = ['Codex', 'Additional limit 1'].map((label, i) => ({
      label,
      windows: [{ kind: 'primary', usedPercent: i ? 100 : 2, minutes: 300, resetsAt: null }],
    }))
  })
  await show('usage', p)
  await page.getByLabel('Quota for').selectOption('work')
  await enter('Check quota')
  await show('missions', p)
  await preview()
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Additional limit reported 100%.*applicability unknown/)
  await show('usage', p)
  await page.getByLabel('Quota for').selectOption('work')
  await page.evaluate(() => (window.buckets[1].windows[0].usedPercent = 12))
  await enter('Check quota')
  assert.equal(await page.getByRole('meter').count(), 2)
  await show('usage', { ...p, activityStale: true })
  assert.equal(await page.getByRole('meter').count(), 0)
  await show('usage', p)
  assert.equal(await page.getByLabel('Quota for').inputValue(), 'work')
  assert.equal(await page.getByRole('meter').count(), 0)
  await show('missions', p)
  await preview()
  assert.match(await text(), /Keep Default/)
  assert.match(await text(), /Studio .*Quota needs a new check/)
  await show('usage', p)
  await page.getByLabel('Quota for').selectOption('work')
  await enter('Check quota')
  await show('missions', p)
  await preview()
  assert.match(await text(), /Consider Studio.*Quota checked/)
  assert.deepEqual(
    (await sent()).slice(1),
    Array.from({ length: 5 }, () => ({ type: 'readQuota', accountId: 'work' })),
  )
  await page.getByLabel('Pin stage 1 to Default').press('Space')
  await enter('Launch mission')
  assert.deepEqual((await sent()).at(-1), { type: 'launchMission', ...plan })
  // Changing the approval list while editing a role never commits or
  // discards the role draft, even if its only supporting account goes away.
  await show('settings', p, dual)
  const workerModel = page.getByLabel('Worker model', { exact: true })
  await workerModel.selectOption('B')
  await enter('Review accounts')
  await enter('Move Default up')
  await show('settings', p, studio)
  await enter('Save order')
  assert.deepEqual((await sent()).at(-1), {
    type: 'accountRecommendations',
    expectedRevision: 1,
    order: [...order].reverse(),
  })
  assert.equal(await workerModel.inputValue(), 'B')
  assert.ok(await button('Save settings').isDisabled())
  const reordered = { ...p, accountRecommendations: { revision: 2, order: [...order].reverse() } }
  await show('settings', reordered, dual)
  assert.ok(await button('Save settings').isEnabled())
  await enter('Review accounts')
  await show('settings', { ...reordered, leadModel: 'A' }, dual)
  await enter('Back to project')
  assert.ok(await button('Save settings').isDisabled())
  assert.equal(await workerModel.inputValue(), 'B')
  assert.deepEqual(errors, [])
})

test('role preferences follow explicit approvals and respect stage pins, agent binding and eligibility', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, errors, show, enter, button, sent, fits } = ui
  const lead = page.getByLabel('Preferred lead account')
  const developer = page.getByLabel('Preferred worker account')
  const p = { ...base, effortPolicy: 'medium', accountRecommendations: { revision: 1, order } }
  await show('settings', p)
  await enter('Review accounts')
  assert.equal(await developer.inputValue(), '')
  await lead.selectOption('work')
  await developer.selectOption('default')
  assert.ok(await fits('.account-order'))
  await enter('Save order')
  const rolePreferences = { lead: 'work', worker: 'default' }
  assert.deepEqual(await sent(), [
    { type: 'accountRecommendations', expectedRevision: 1, order, rolePreferences },
  ])
  const saved = { ...p, accountRecommendations: { revision: 2, order, rolePreferences } }
  await show('settings', saved)
  await enter('Review accounts')
  assert.equal(await lead.inputValue(), 'work')
  await lead.selectOption('')
  await enter('Remove Default')
  assert.equal(await developer.inputValue(), '')
  assert.deepEqual(await developer.locator('option').allTextContents(), ['Approved order', 'Studio'])
  await enter('Approve Default')
  assert.equal(await developer.inputValue(), '')
  const newer = {
    ...saved,
    accountRecommendations: {
      ...saved.accountRecommendations,
      revision: 3,
      rolePreferences: { worker: 'work' },
    },
  }
  await show('settings', newer)
  assert.ok(await button('Save order').isDisabled())
  await enter('Reload order')
  assert.equal(await developer.inputValue(), 'work')
  const renamed = { ...studio, name: 'Renamed' }
  await show('settings', newer, renamed)
  assert.match(await developer.locator('option:checked').innerText(), /unavailable/)
  await lead.selectOption('default')
  assert.ok(await button('Save order').isDisabled())
  await enter('Remove Studio')
  assert.equal(await developer.inputValue(), '')
  await enter('Save order')
  assert.deepEqual((await sent())[1], {
    type: 'accountRecommendations',
    expectedRevision: 3,
    order: [order[1]],
    rolePreferences: { lead: 'default' },
  })

  await show('missions', saved)
  await enter('Launch preview')
  await page.locator('.ms-accounts > summary').press('Space')
  const advice = page.locator('.ms-account-advice')
  const text = () => advice.innerText()
  assert.match(await text(), /Keep Default · Worker preference/)
  await advice.locator('summary').press('Enter')
  assert.match(await text(), /1\. Default · Worker preference/)
  await show('missions', {
    ...saved,
    workers: [{ ...worker, lead: true, nextSettings: { model: 'A', effort: 'high' } }],
  })
  assert.match(await text(), /Consider Studio · Lead preference.*xhigh reasoning/)
  await show('missions', newer, { ...studio, online: false })
  assert.match(await text(), /Keep Default · First approved match/)
  assert.match(await text(), /Skipped Studio · Worker preference · Offline/)
  await show('missions', newer, renamed)
  assert.match(await text(), /Skipped Studio · Worker preference · Missing or renamed/)
  await show('missions', newer)
  for (const i of [1, 2]) await page.getByLabel('Pin stage ' + i + ' to Default').press('Space')
  await show('missions', saved)
  assert.match(await text(), /Pinned for this preview/)
  assert.doesNotMatch(await text(), /Consider |Keep |preference/)
  await page.getByLabel('Pin stage 2 to Default').press('Space')
  await show('missions', newer)
  assert.match(await text(), /Unpinned stages only · Consider Studio · Worker preference/)
  assert.ok(await fits('.ms-preview-details'))
  await enter('Launch mission')
  assert.equal((await sent()).length, 3)
  assert.deepEqual((await sent())[2], { type: 'launchMission', ...plan })
  assert.deepEqual(errors, [])
})

// Same model and effort for every candidate. Only Cam has a separate checkout.
async function occupiedCheckout(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Scope', '/fixture', 'main')
  p.effortPolicy = 'medium'
  p.workers = ['Ada', 'Ben', 'Cam', 'Dee'].map((name) => ({
    id: name,
    name,
    role: 'Dev',
    skin: 0,
    chat: [],
    ...(name === 'Ben' ? { accountId: 'work', queuePaused: true } : { codex: name }),
    ...(name === 'Cam' && { cwd: '/isolated', branch: 'independent' }),
  }))
  db.save(p)
  const starts = []
  const pool = new CodexPool(
    order.map((a) => ({
      ...a,
      client: Object.assign(new EventEmitter(), {
        online: true,
        signedIn: true,
        models: primary.models,
        accountDefault: 'A',
        async rpc(method, { threadId, cwd }) {
          if (method === 'thread/name/set') return {}
          assert.equal(method, 'turn/start')
          starts.push([a.id, threadId, cwd])
          return { turn: { id: id() } }
        },
      }),
    })),
  )
  const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
  // Prebound synthetic threads skip Git and require no provider.
  c.bind = async () => {}
  const act = async (type, data) => {
    await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
  }
  await act('accountRecommendations', { order, expectedRevision: 0 })
  await act('usageLimits', { concurrent: 2, turns: 0, peer: 0 })
  await act('task', { worker: 'Dee', title: 'Edit source', files: 'src/' })
  assert.deepEqual(starts, [['default', 'Dee', p.cwd]])
  return {
    snapshot: c.snapshot(),
    starts,
    launch: async (data) => {
      await act('launchMission', data)
      return db.load()[0]
    },
  }
}

const scopes = ['src/api.ts', 'src2/api.ts']

test('one free slot still requires an overlap review on the same checkout', async (t) => {
  for (const [owner, files, blocked] of [
    ['Ada', scopes[0], true],
    ['Cam', scopes[0], false],
    ['Ada', scopes[1], false],
  ]) {
    const { launch, starts } = await occupiedCheckout(t)
    const p = await launch({ ...plan, steps: [{ ...plan.steps[0], worker: owner, files }] })
    const task = p.tasks.find((row) => row.worker === owner)
    assert.equal(task.status, blocked ? 'blocked' : 'working')
    if (blocked) {
      assert.equal(starts.length, 1)
      assert.equal(p.issues[0].kind, 'overlap')
      assert.equal(p.issues[0].task, task.id)
      assert.equal(p.issues[0].other, p.tasks.find((row) => row.worker === 'Dee').id)
    } else {
      assert.deepEqual(starts.slice(1), [['default', owner, owner === 'Cam' ? '/isolated' : p.cwd]])
    }
  }
})

async function openCheckoutDraft(page, snapshot, enter) {
  const draft = { ...plan, steps: plan.steps.map((s, i) => ({ ...s, worker: 'Ben', files: scopes[i] })) }
  await page.evaluate(
    ({ snapshot, draft }) => {
      const [p] = snapshot.projects
      localStorage.setItem('relay:missions:draft:' + p.id, JSON.stringify(draft))
      window.show({ view: 'missions', p, snapshot })
    },
    { snapshot, draft },
  )
  await enter('Launch preview')
  await page.locator('.ms-accounts > summary').press('Space')
  return draft
}

test('mission advice checks only unpinned scopes against active work without reassigning Ben', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, enter, sent, errors } = ui
  const { snapshot, starts, launch } = await occupiedCheckout(t)
  const draft = await openCheckoutDraft(page, snapshot, enter)
  const advice = page.locator('.ms-account-advice')
  const pin = (i) => page.getByLabel('Pin stage ' + i + ' to Studio')
  assert.match(await page.locator('.ms-accounts').innerText(), /1 project slot free/)
  // Compare one stage at a time against the very same snapshot and owner.
  await pin(1).check()
  const nonoverlap = await advice.innerText()
  await pin(2).check()
  assert.doesNotMatch(await advice.innerText(), /Idle alternative/)
  await pin(1).uncheck()
  const overlap = await advice.innerText()
  assert.ok(await pin(2).isChecked())
  assert.deepEqual(await sent(), [])
  await enter('Launch mission')
  const requests = await sent()
  assert.deepEqual(
    requests.map((r) => r.type),
    ['launchMission'],
  )
  const [request] = requests
  assert.deepEqual(request.steps, draft.steps)
  const p = await launch(request)
  assert.deepEqual(
    p.tasks.filter((row) => row.worker === 'Ben').map((row) => row.status),
    ['queued', 'queued'],
  )
  assert.equal(starts.length, 1)
  assert.deepEqual(errors, [])
  assert.match(nonoverlap, /Ben · Agent queue paused.*Idle alternative · Ada on Default/s)
  assert.match(overlap, /Ben · Agent queue paused.*Idle alternative · Cam on Default/s)
})

test('an explicit switch to an isolated checkout starts once and leaves pinned work with its original owner', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, enter, button, sent, errors } = ui
  const { snapshot, starts, launch } = await occupiedCheckout(t)
  const draft = await openCheckoutDraft(page, snapshot, enter)
  await page.getByLabel('Pin stage 2 to Studio').check()
  await enter('Review switch')
  const review = page.getByRole('region', { name: 'Draft owner switch' })
  assert.match(await review.innerText(), /From · Ben.*To · Cam.*independent.*\/isolated.*Review 1/s)
  assert.ok(await button('Launch mission').isDisabled())
  await enter('Apply to draft')
  const notice = page.getByText('Stage 1 assigned to Cam in this draft.')
  await notice.waitFor()
  assert.ok(await notice.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await sent(), [])
  assert.equal(starts.length, 1)
  await enter('Launch mission')
  const [request] = await sent()
  assert.equal(request.type, 'launchMission')
  assert.notEqual(request.missionId, draft.missionId)
  assert.deepEqual(request.steps, [{ ...draft.steps[0], worker: 'Cam' }, draft.steps[1]])
  const p = await launch(request)
  assert.equal(p.tasks.find((t) => t.worker === 'Ben').status, 'queued')
  assert.equal(p.tasks.find((t) => t.worker === 'Cam').status, 'working')
  await launch(request)
  assert.deepEqual(starts.slice(1), [['default', 'Cam', '/isolated']])
  assert.deepEqual(errors, [])
})

test('proposal account advice releases only the planning review’s file scope', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, errors, show, enter, sent } = ui
  const lead = { ...worker, id: 'lead', name: 'Ada', lead: true }
  const proposal = { task: 'planning', id: 'proposal' }
  const planning = {
    id: proposal.task,
    title: 'Plan release',
    worker: lead.id,
    status: 'blocked',
    files: 'part1',
    planOnly: true,
    proposal: { id: proposal.id, worker: lead.id, goal: plan.goal, steps: plan.steps, at: 10 },
  }
  const workers = [worker, lead]
  const p = {
    ...base,
    workers,
    usage: { ...base.usage, workers: workers.map(({ id }) => ({ worker: id, active: false })) },
    accountRecommendations: { revision: 1, order: [order[1]] },
    issues: [{ id: 'review', kind: 'review', task: planning.id, worker: lead.id, proposalId: proposal.id }],
  }
  const preview = (tasks) => show('missions', { ...p, tasks }, studio, { proposal, occupied: 0 })
  await preview([planning])
  await enter('Launch preview')
  await page.locator('.ms-accounts > summary').press('Space')
  const advice = page.locator('.ms-account-advice')
  assert.match(await advice.innerText(), /Sam · Idle queue/)
  assert.doesNotMatch(await advice.innerText(), /Files in use/)
  await preview([planning, { id: 'other', title: 'Fix', worker: lead.id, status: 'blocked', files: 'part2' }])
  assert.match(await advice.innerText(), /Sam · Stage 2 · Files in use/)
  assert.deepEqual(await sent(), [])
  assert.deepEqual(errors, [])
})
