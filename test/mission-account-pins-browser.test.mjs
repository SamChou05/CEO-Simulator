import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { missionVersion } from '../server/missions/authority.mjs'

const plan = {
  missionId: 'revision-a',
  goal: 'Check release',
  steps: [1, 2].map((n) => ({
    id: 'step-' + n,
    worker: 'qa',
    title: 'Check ' + n,
    files: 'part' + n,
    expected: '',
    context: '',
    review: false,
    deps: [],
    codeDeps: [],
  })),
}
const order = [
  { id: 'default', name: 'Default' },
  { id: 'account-private-id', name: 'Studio' },
]
const catalog = {
  online: true,
  signedIn: true,
  models: [{ id: 'A', efforts: ['medium'] }],
  defaultModel: 'A',
}
function project(id = 'first') {
  const workers = ['qa', 'docs'].map((id, skin) => ({
    id,
    name: id,
    skin,
    role: 'Engineer',
    chat: [],
    accountId: order[1].id,
    nextSettings: { model: 'A', effort: 'medium' },
  }))
  return {
    id,
    name: id,
    workers,
    accountRecommendations: { revision: 1, order },
    issues: [],
    messages: [],
    tasks: [],
    events: [],
    notes: [],
    branch: 'main',
  }
}

function switchProject(backupAccount = 'default') {
  const p = project()
  p.cwd = '/fixture'
  p.effort = 'medium'
  p.accountRecommendations.order = [...order].reverse()
  const [current, candidate] = p.workers
  Object.assign(current, {
    name: 'Ava',
    accountId: 'default',
    run: { key: 'busy', task: 'active', turn: 'turn' },
  })
  candidate.name = 'Bea'
  // Bea shares Ava's checkout. Only stage 2 fits until the active work ends.
  p.tasks.push({
    id: 'active',
    title: 'Ongoing work',
    worker: current.id,
    status: 'working',
    files: 'part1/index.ts',
    deps: [],
  })
  p.workers.push({
    ...candidate,
    id: 'backup',
    name: 'Cole',
    accountId: backupAccount,
    cwd: '/backup',
    branch: 'next',
  })
  p.usage = {
    limits: { concurrent: 2 },
    workers: p.workers.map((w) => ({ worker: w.id, active: w === current })),
    waits: [],
  }
  const snapshot = { ...catalog, accounts: order.map((account) => ({ ...catalog, ...account })) }
  for (const worker of p.workers) worker.missionVersion = missionVersion(p, worker, snapshot)
  return p
}
const draft = (id) => 'relay:missions:draft:' + id
const button = (page, name) => page.getByRole('button', { name, exact: true })
const enter = (page, name) => button(page, name).press('Enter')
const pin = (page, n = 1, account = 'Studio') =>
  page.getByLabel('Pin stage ' + n + ' to ' + account, { exact: true })
const saved = (page, id = 'first') => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), draft(id))
const show = (page, p = project(), extra = {}) => page.evaluate((args) => window.show(args), [p, extra])
async function expand(page) {
  await enter(page, 'Launch preview')
  await page.locator('.ms-accounts > summary').press('Enter')
}
async function load(page, p = project(), extra) {
  await page.reload()
  await show(page, p, extra)
  await expand(page)
}

test('account preferences belong to one browser draft, never its launch or workflow', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for account pin tests')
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
        import Missions from './src/missions/Missions'
        const root=createRoot(document.querySelector('.modal'))
        window.calls=[]
        const act=async(type,data)=>{
          window.calls.push({type,data})
          if(window.lost) throw Error('No receipt')
        }
        window.show=([p,{panel,offline,workspaceCapacity}])=>{
          const catalog=${JSON.stringify(catalog)}
          const accounts=p.accountRecommendations.order.map(account=>({...catalog,...account,online:!offline || account.id==='default'}))
          flushSync(()=>root.render(<Missions p={p} panel={{kind:'missions',...panel}} snapshot={{...catalog,accounts,projects:[p],workspaceCapacity}}
            act={act} open={()=>{}} close={()=>{}}/>))
        }
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const body =
    '<!doctype html><style>' +
    output('.css') +
    '</style><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div><script>' +
    output('.js') +
    '</script>'
  async function setup(t, initial = plan) {
    const context = await browser.newContext({ offline: true, viewport: { width: 320, height: 680 } })
    t.after(() => context.close())
    const errors = []
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    async function tab() {
      const page = await context.newPage()
      page.setDefaultTimeout(3500)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto('https://relay.invalid/')
      return page
    }
    const page = await tab()
    if (initial)
      await page.evaluate(
        ([key, value]) => localStorage.setItem(key, JSON.stringify(value)),
        [draft('first'), initial],
      )
    t.after(() => assert.deepEqual(errors, []))
    return { page, tab }
  }

  const capacity = { workspaceCapacity: { limit: 2, occupied: 1, connecting: 0, revision: 1 } }
  async function reviewSwitch(t, beforeMount) {
    const { page, tab } = await setup(t)
    const p = switchProject()
    await page.reload()
    if (beforeMount) await page.evaluate(beforeMount)
    await show(page, p, capacity)
    await expand(page)
    const status = page.locator('.ms-account-advice > [role=status]')
    assert.match(await status.innerText(), /Idle alternative · Cole/)
    await pin(page, 1, 'Default').press('Space')
    assert.match(await status.innerText(), /Bea · Idle queue/)
    // The native details toggle event enables review after the suggestion renders.
    await button(page, 'Review switch').waitFor()
    await enter(page, 'Review switch')
    await button(page, 'Apply to draft').waitFor()
    assert.deepEqual(await saved(page), plan)
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    return { page, p, tab }
  }

  await t.test(
    'independent stages prefer separate queues and a slot change requires a fresh review',
    async (t) => {
      const initial = { ...plan, steps: [{ ...plan.steps[0], worker: 'docs' }, plan.steps[1]] }
      const { page } = await setup(t, initial)
      const p = switchProject('account-private-id')
      p.tasks[0].files = 'unrelated'
      p.usage.limits.concurrent = 3
      const room = { workspaceCapacity: { ...capacity.workspaceCapacity, limit: 3 } }
      await load(page, p, room)
      const advice = page.locator('.ms-account-advice').filter({ hasText: 'Pin stage 2' })
      const review = advice.getByRole('button', { name: 'Review switch' })
      await advice.getByText(/Keeps stage 1 on a separate queue/).waitFor()
      await review.click()
      const preview = page.getByRole('region', { name: 'Draft owner switch' })
      assert.match(await preview.innerText(), /To · Cole/)
      await show(page, p, capacity)
      assert.equal(await button(page, 'Apply to draft').count(), 0)
      assert.deepEqual(await saved(page), initial)
      await review.click()
      assert.match(await preview.innerText(), /To · Bea/)
      await enter(page, 'Keep owner')
      await show(page, p, room)
      await review.click()
      await enter(page, 'Apply to draft')
      assert.deepEqual(
        (await saved(page)).steps.map((s) => s.worker),
        ['docs', 'backup'],
      )
      assert.deepEqual(await page.evaluate(() => window.calls), [])
    },
  )

  await t.test('review and switch only unpinned stages, then reload before explicit launch', async (t) => {
    const { page, p } = await reviewSwitch(t)
    await enter(page, 'Keep owner')
    assert.deepEqual(await saved(page), plan)
    assert.ok(await pin(page, 1, 'Default').isChecked())
    await enter(page, 'Review switch')
    await enter(page, 'Apply to draft')
    const changed = await saved(page)
    assert.ok(changed.missionId && changed.missionId !== plan.missionId)
    assert.deepEqual(changed, {
      ...plan,
      missionId: changed.missionId,
      steps: [plan.steps[0], { ...plan.steps[1], worker: 'docs' }],
    })
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await load(page, p, capacity)
    assert.deepEqual(await saved(page), changed)
    assert.ok(await pin(page, 1, 'Default').isChecked())
    assert.equal(await pin(page, 2, 'Studio').isChecked(), false)
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await enter(page, 'Launch mission')
    const expectedOwners = p.workers.slice(0, 2).map((w) => ({ id: w.id, version: w.missionVersion }))
    assert.deepEqual(await page.evaluate(() => window.calls), [
      { type: 'launchMission', data: { ...changed, expectedOwners } },
    ])
  })

  await t.test(
    'a remote pin blocks Apply even before the reviewing tab processes storage events',
    async (t) => {
      const { page, p, tab } = await reviewSwitch(t, () => {
        // Register before React subscribes. Delay notification, leaving
        // both the published pin and its recovery copy visible to Apply.
        function delay(event) {
          event.stopImmediatePropagation()
        }
        window.addEventListener('storage', delay)
        window.resumeStorage = () => {
          window.removeEventListener('storage', delay)
          window.dispatchEvent(new StorageEvent('storage'))
        }
      })
      const other = await tab()
      await load(other, p, capacity)
      assert.ok(await pin(other, 1, 'Default').isChecked())
      await pin(other, 2, 'Default').press('Space')
      const storage = (tab) => tab.evaluate(() => ({ ...localStorage }))
      const remote = await storage(other)
      assert.ok(await pin(other, 2, 'Default').isChecked())
      assert.deepEqual(await saved(other), plan)
      await page.waitForFunction(
        (expected) => Object.entries(expected).every(([key, value]) => localStorage.getItem(key) === value),
        remote,
      )
      assert.deepEqual(await storage(page), remote)
      assert.equal(await pin(page, 2, 'Default').isChecked(), false)
      await enter(page, 'Apply to draft')
      assert.deepEqual(await storage(page), remote)
      await page.evaluate(() => window.resumeStorage())
      await pin(page, 2, 'Default').and(page.locator(':checked')).waitFor()
      assert.equal(await button(page, 'Apply to draft').count(), 0)
      assert.ok(await button(page, 'Launch mission').isEnabled())

      await pin(other, 2, 'Default').press('Space')
      await button(page, 'Review switch').waitFor()
      await enter(page, 'Review switch')
      const summary = page.locator('.ms-accounts > summary')
      await summary.press('Enter')
      await button(page, 'Launch mission').and(page.locator(':enabled')).waitFor()
      await summary.press('Enter')
      await enter(page, 'Review switch')
      await enter(page, 'Apply to draft')
      const changed = await saved(page)
      assert.notEqual(changed.missionId, plan.missionId)
      assert.deepEqual(changed.steps, [plan.steps[0], { ...plan.steps[1], worker: 'docs' }])
      assert.ok(await pin(page, 1, 'Default').isChecked())
      for (const tab of [page, other]) assert.deepEqual(await tab.evaluate(() => window.calls), [])
    },
  )

  const slot = 'relay:missions:account-pins:v1:' + draft('first')
  const backup = 'relay:missions:revision:' + JSON.stringify([slot, plan.missionId])
  await t.test('a same-run pin copy ahead of the primary blocks Apply until a fresh selection', async (t) => {
    const { page, p, tab } = await reviewSwitch(t)
    const other = await tab()
    await load(other, p, capacity)
    // Stop the second tab's real pin write after the recovery copy. No timers
    // or assumptions about which storage event Chromium will deliver first.
    await other.evaluate((slot) => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key !== slot) save.call(this, key, value)
      }
    }, slot)
    await pin(other, 2, 'Default').press('Space')
    const partial = await other.evaluate(() => ({ ...localStorage }))
    const original = JSON.parse(partial[slot])
    assert.equal(original.pins.length, 1)
    assert.deepEqual(JSON.parse(partial[backup]), {
      ...original,
      pins: [...original.pins, JSON.stringify(['first', 'step-2', 'qa', 'default'])],
    })
    await page.waitForFunction(
      ([key, value]) => localStorage.getItem(key) === value,
      [backup, partial[backup]],
    )
    await enter(page, 'Apply to draft')
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), partial)
    assert.deepEqual(await saved(page), plan)
    assert.equal(await button(page, 'Apply to draft').count(), 0)

    // A deliberate selection in the original tab reconciles the two copies.
    await pin(page, 2, 'Default').press('Space')
    assert.ok(await pin(page, 2, 'Default').isChecked())
    await pin(page, 2, 'Default').press('Space')
    await enter(page, 'Review switch')
    await enter(page, 'Apply to draft')
    assert.deepEqual((await saved(page)).steps, [plan.steps[0], { ...plan.steps[1], worker: 'docs' }])
    assert.ok(await pin(page, 1, 'Default').isChecked())
    for (const tab of [page, other]) assert.deepEqual(await tab.evaluate(() => window.calls), [])
  })

  for (const [source, missing] of [
    ['legacy primary', backup],
    ['recovered copy', slot],
  ]) {
    await t.test('a switch accepts a current pin from the ' + source + ' alone', async (t) => {
      const { page } = await reviewSwitch(t)
      await page.evaluate((key) => localStorage.removeItem(key), missing)
      await enter(page, 'Apply to draft')
      assert.deepEqual((await saved(page)).steps, [plan.steps[0], { ...plan.steps[1], worker: 'docs' }])
      assert.ok(await pin(page, 1, 'Default').isChecked())
      assert.deepEqual(await page.evaluate(() => window.calls), [])
    })
  }

  await t.test('a temporary pin takes precedence over a leftover recovery copy', async (t) => {
    const { page } = await reviewSwitch(t, () => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.includes('account-pins:')) throw new DOMException('Full', 'QuotaExceededError')
        save.call(this, key, value)
      }
    })
    assert.match(await page.locator('.ms-accounts').innerText(), /Pin storage unavailable/)
    // Simulate an external copy for the same run. The temporary pin is
    // explicitly local to this tab and must continue working until reload.
    await page.evaluate(
      ([key, missionId]) => {
        localStorage[key] = JSON.stringify({
          missionId,
          pins: [JSON.stringify(['first', 'step-2', 'qa', 'default'])],
        })
      },
      [backup, plan.missionId],
    )
    await enter(page, 'Apply to draft')
    assert.deepEqual((await saved(page)).steps, [plan.steps[0], { ...plan.steps[1], worker: 'docs' }])
    assert.ok(await pin(page, 1, 'Default').isChecked())
    assert.deepEqual(await page.evaluate(() => window.calls), [])
  })

  await t.test(
    'a disconnected review cannot apply its old target or silently switch to a fallback',
    async (t) => {
      const { page, p } = await reviewSwitch(t)
      const apply = button(page, 'Apply to draft')
      const original = await apply.elementHandle()
      await show(page, p, { ...capacity, offline: true })
      const status = page.locator('.ms-account-advice > [role=status]')
      assert.match(await status.innerText(), /Idle alternative · Cole/)
      // Exercise a retained button as well as any replacement rendered at its location.
      await original.evaluate((el) => {
        if (el.textContent.includes('Apply to draft')) el.click()
      })
      if (await apply.isVisible()) assert.ok(await apply.isDisabled())
      assert.deepEqual(await saved(page), plan)
      assert.ok(await pin(page, 1, 'Default').isChecked())
      assert.deepEqual(await page.evaluate(() => window.calls), [])
    },
  )

  await t.test('reload, reopen, offline and held accounts, edits and explicit unpin', async (t) => {
    const { page } = await setup(t)
    await show(page)
    await expand(page)
    await pin(page).press('Space')
    assert.deepEqual(await saved(page), plan)
    await load(page, project(), { offline: true })
    assert.ok(await pin(page).isChecked())
    assert.equal(await pin(page, 2).isChecked(), false)
    assert.match(await page.locator('.ms-accounts').innerText(), /Studio · Offline/)
    const p = project()
    p.workers[0].effortHold = 'Needs a supported effort'
    await show(page, p)
    assert.ok(await pin(page).isChecked())
    assert.match(await page.locator('.ms-accounts').innerText(), /Needs a supported effort/)
    await enter(page, 'Launch preview')
    await page.locator('[name=goal]').fill('Check all releases')
    const updated = await saved(page)
    assert.notEqual(updated.missionId, plan.missionId)
    await enter(page, 'Progress (0)')
    await enter(page, 'Plan')
    await expand(page)
    assert.ok(await pin(page).isChecked())
    await pin(page).press('Space')
    await load(page)
    assert.equal(await pin(page).isChecked(), false)
    assert.deepEqual(await saved(page), updated)
  })

  await t.test('a reassignment or account change retires just the mismatched binding', async (t) => {
    const { page } = await setup(t)
    await load(page)
    for (const n of [1, 2]) await pin(page, n).press('Space')
    await enter(page, 'Launch preview')
    const owner = page.locator('[name=worker]')
    await owner.selectOption('docs')
    await owner.selectOption('qa')
    await load(page)
    assert.equal(await pin(page).isChecked(), false)
    assert.ok(await pin(page, 2).isChecked())
    const changed = project()
    changed.workers[0].accountId = 'default'
    await show(page, changed)
    assert.equal(await pin(page, 2, 'Default').isChecked(), false)
    await load(page)
    assert.equal(await pin(page, 2).isChecked(), false)
    await pin(page).press('Space')
    await page.evaluate(
      ([key, copy]) => localStorage.setItem(key, JSON.stringify(copy)),
      [draft('second'), await saved(page)],
    )
    await show(page, project('second'))
    await expand(page)
    assert.equal(await pin(page).isChecked(), false)
    await load(page)
    assert.ok(await pin(page).isChecked())
  })

  await t.test('pin changes never acknowledge changed owner settings', async (t) => {
    const { page } = await setup(t)
    const p = project()
    p.workers[0].missionVersion = 'before'
    await load(page, p)
    await pin(page).press('Space')
    p.workers[0].missionVersion = 'after'
    await show(page, p)
    assert.ok(await pin(page).isChecked())
    await pin(page, 2).press('Space')
    await button(page, 'Review owner changes').waitFor()
    assert.equal(await button(page, 'Launch mission').count(), 0)
    assert.deepEqual(await saved(page), plan)
    assert.deepEqual(await page.evaluate(() => window.calls), [])
  })

  await t.test('JSON, template and launch stay clean and retry keeps the exact run identity', async (t) => {
    const { page } = await setup(t)
    await load(page)
    await pin(page).press('Space')
    await enter(page, 'Launch preview')
    await enter(page, 'JSON')
    assert.doesNotMatch(
      await page.getByLabel('Workflow JSON', { exact: true }).inputValue(),
      /account-private-id|pins|revision-a/i,
    )
    await enter(page, 'Back to plan')
    await enter(page, 'Templates')
    await enter(page, 'Save as template')
    await page.getByLabel('Template name').fill('Release')
    await enter(page, 'Save template')
    const templates = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('relay:missions:templates:first')),
    )
    assert.deepEqual(templates, [
      { id: templates[0].id, name: 'Release', goal: plan.goal, steps: plan.steps },
    ])
    await load(page)
    assert.ok(await pin(page).isChecked())
    await page.evaluate(() => (window.lost = true))
    await enter(page, 'Launch mission')
    await page.getByText('No receipt').waitFor()
    await pin(page, 2).press('Space')
    await page.evaluate(() => (window.lost = false))
    await enter(page, 'Launch mission')
    assert.deepEqual(
      await page.evaluate(() => window.calls),
      Array(2).fill({ type: 'launchMission', data: plan }),
    )
    assert.equal(await saved(page), null)
  })

  await t.test('same stage IDs on proposal restore and another run never inherit pins', async (t) => {
    const { page } = await setup(t)
    await load(page)
    await pin(page).press('Space')
    const other = { ...plan, missionId: 'different' }
    await page.evaluate(
      ([key, value]) => localStorage.setItem(key, JSON.stringify(value)),
      [draft('first'), other],
    )
    await load(page)
    assert.equal(await pin(page).isChecked(), false)
    const p = project()
    const ref = { task: 'lead', id: 'proposal' }
    const proposal = { id: ref.id, goal: plan.goal, steps: plan.steps, worker: 'docs', at: 1, attempt: 'run' }
    p.workers[1].lead = true
    p.tasks = [
      {
        id: ref.task,
        title: 'Plan release',
        worker: 'docs',
        status: 'blocked',
        planOnly: true,
        proposal,
        deps: [],
      },
    ]
    p.issues = [
      { id: 'review', task: ref.task, worker: 'docs', kind: 'review', proposalId: ref.id, title: 'Review' },
    ]
    const source = { panel: { proposal: ref } }
    await load(page, p, source)
    await pin(page).press('Space')
    await load(page, p, source)
    assert.ok(await pin(page).isChecked())
    await enter(page, 'Launch preview')
    await enter(page, 'Templates')
    await enter(page, 'Restore proposal')
    await enter(page, 'Confirm restore')
    await load(page, p, source)
    assert.equal(await pin(page).isChecked(), false)
  })

  await t.test('two tabs sync pins while a foreign replacement stays blocked for review', async (t) => {
    const { page: a, tab } = await setup(t)
    const b = await tab()
    await load(a)
    await load(b)
    await pin(a).press('Space')
    await pin(b).and(b.locator(':checked')).waitFor()
    assert.ok(await button(b, 'Launch mission').isEnabled())
    await pin(b).press('Space')
    await pin(a).and(a.locator(':checked')).waitFor({ state: 'detached' })
    await pin(a, 2).press('Space')
    await pin(b, 2).and(b.locator(':checked')).waitFor()
    await enter(b, 'Launch preview')
    await b.locator('[name=goal]').fill('Changed elsewhere')
    await button(a, 'Review updated plan').waitFor()
    assert.ok(await pin(a, 2).isDisabled())
    assert.equal(await button(a, 'Launch mission').count(), 0)
    await enter(a, 'Review updated plan')
    assert.ok(await pin(a, 2).isChecked())
    assert.equal(await a.locator('[name=goal]').inputValue(), 'Changed elsewhere')
    assert.deepEqual(await a.evaluate(() => window.calls), [])
  })
  await t.test('an older account snapshot in another tab cannot discard a new pin', async (t) => {
    const { page: a, tab } = await setup(t)
    const b = await tab()
    await load(a)
    const updated = project()
    updated.workers[0].accountId = 'default'
    await load(b, updated)
    await a.evaluate(() => {
      window.writeSeen = new Promise((resolve) =>
        window.addEventListener('storage', (e) => {
          if (e.key?.startsWith('relay:missions:account-pins:') && e.newValue)
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
        }),
      )
    })
    await pin(b, 1, 'Default').press('Space')
    await a.evaluate(() => window.writeSeen)
    assert.equal(await pin(a).isChecked(), false)
    await load(b, updated)
    assert.ok(await pin(b, 1, 'Default').isChecked())
  })
  await t.test('first pin saves an untouched plan, storage denial is explicit and temporary', async (t) => {
    const { page } = await setup(t, null)
    const p = project()
    p.workers.pop()
    await load(page, p)
    await pin(page).press('Space')
    const seeded = await saved(page)
    assert.equal(seeded.steps[0].worker, 'qa')
    await load(page, p)
    assert.ok(await pin(page).isChecked())
    await pin(page).press('Space')
    await page.evaluate(() => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.includes('account-pins:')) throw new DOMException('Full', 'QuotaExceededError')
        original.call(this, key, value)
      }
    })
    await pin(page).press('Space')
    assert.ok(await pin(page).isChecked())
    assert.match(await page.locator('.ms-accounts').innerText(), /Pin storage unavailable.*until reload/)
    await enter(page, 'Progress (0)')
    await enter(page, 'Plan')
    await expand(page)
    assert.ok(await pin(page).isChecked())
    assert.deepEqual(await saved(page), seeded)
    await load(page, p)
    assert.equal(await pin(page).isChecked(), false)
  })
})
