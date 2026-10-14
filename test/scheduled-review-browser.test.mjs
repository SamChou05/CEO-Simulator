import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolveTurnPlan } from '../server/turn-settings.mjs'

const origin = 'https://relay.invalid/'
const now = new Date('2030-01-03T12:00:00Z')
const templateKey = 'relay:missions:templates:calendar'
const manualKey = 'relay:missions:draft:calendar'
const stage = {
  id: 'read',
  title: 'Inspect interface',
  worker: 'ari',
  context: 'Private context',
  files: 'api.ts',
  expected: 'Report result',
  review: true,
  deps: [],
  codeDeps: [],
}
const template = {
  id: '12345678-abcd-4123-8210-0123456789ab',
  name: 'API check',
  goal: 'Check API',
  steps: [
    { ...stage, privateData: 'do not forward' },
    {
      ...stage,
      id: 'audit',
      title: 'Test outputs',
      worker: 'bea',
      review: false,
      deps: ['read'],
      codeDeps: ['read'],
    },
    { ...stage, id: 'done', title: 'Summarize', deps: ['audit'] },
  ],
}
const manual = { missionId: 'manual', goal: 'Unrelated assignment', steps: [stage] }
const reserved = /^scheduled_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Mount the real scheduled planner, including its storage, calendar and source
// resolver. Only the host is stubbed. Each action and navigation is observable.
async function harness() {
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
        import {resolveScheduleSource} from './src/missions/scheduleSource'
        import {scheduledSlot} from './src/missions/scheduledDraft'
        window.seed = async ([entries, template]) => {
          Object.assign(localStorage,entries)
          const source = await resolveScheduleSource('calendar',JSON.stringify([template]),template.id)
          return source.ref
        }
        const root = createRoot(document.querySelector('.modal'))
        window.opened = []
        window.mount = ([p,panel,snapshot]) => {
          flushSync(()=>root.render(<Missions p={p} panel={panel} snapshot={snapshot} act={window.transport}
            open={next=>window.opened.push(next)} close={()=>root.render(null)} />))
          return scheduledSlot(p.id,panel.id,panel.scheduleRevision)
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>${output('.css')}</style><div class="app"><div class="shade panel-missions">
  <div class="modal" role="dialog"></div></div></div><script>${output('.js')}</script>`
}

test('Scheduled mission review', { timeout: 60_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test scheduled review')
  }
  t.after(() => browser.close())
  const body = await harness()
  async function setup(t, width = 1300, templates = [template]) {
    const phone = width === 390
    const context = await browser.newContext({
      offline: true,
      timezoneId: 'UTC',
      viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone,
      isMobile: phone,
    })
    context.setDefaultTimeout(4500)
    const errors = []
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route(origin, (r) => r.fulfill({ contentType: 'text/html', body }))
    const page = await context.newPage()
    await page.clock.setFixedTime(now)
    await page.goto(origin)
    const ref = await page.evaluate(
      (data) => window.seed(data),
      [{ [templateKey]: JSON.stringify(templates), [manualKey]: JSON.stringify(manual) }, template],
    )
    assert.equal(ref.templateId, template.id)
    const schedule = {
      ...ref,
      id: 'abcd1234-abcd-4123-8210-0123456789ab',
      revision: 4,
      state: 'active',
      rule: { frequency: 'daily', start: '2030-01-01', time: '09:00', timeZone: 'UTC' },
      next: { date: '2030-01-01', instant: Date.parse('2030-01-01T09:00:00Z'), repeated: false },
    }
    const p = {
      id: 'calendar',
      name: 'Calendar',
      cwd: '/fixture',
      branch: 'main',
      missionSchedules: [schedule],
      tasks: [],
      missions: [],
      events: [],
      messages: [],
      issues: [],
      notes: [],
      brief: { goals: '', constraints: '', conventions: '' },
      workers: ['ari', 'bea', 'cy'].map((id, i) => ({
        id,
        name: id.toUpperCase(),
        role: 'Engineer',
        skin: i,
        chat: [],
        instructions: 'Private instructions',
        scheduleVersion: String(i + 1).repeat(64),
      })),
    }
    const panel = { kind: 'missions', tab: 'scheduled', id: schedule.id, scheduleRevision: schedule.revision }
    const calls = []
    const host = {
      requested: Promise.withResolvers(),
      review: {
        ...ref,
        id: schedule.id,
        revision: schedule.revision,
        first: schedule.next.date,
        through: '2030-01-03',
        approval: 'a'.repeat(64) + '.' + 'b'.repeat(64),
      },
    }
    await page.exposeFunction('transport', async (type, data) => {
      // The contract allows any ordering of distinct recipients.
      if (type === 'reviewMissionSchedule') data.workers.sort((a, b) => a.id.localeCompare(b.id))
      calls.push({ type, data })
      if (type === 'reviewMissionSchedule') {
        host.requested.resolve()
        return host.review
      }
      if (type === 'skipMissionSchedule') return schedule.id
      if (type === 'launchScheduledMission') {
        if (host.reject) throw new Error(host.reject)
        return data.missionId
      }
      throw new Error('Unexpected ' + type)
    })
    const mount = (tab = page) => tab.evaluate((data) => window.mount(data), [p, panel, host.snapshot])
    const slot = await mount()
    const stored = (key = slot) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
    const button = (name, tab = page) => tab.getByRole('button', { name, exact: true })
    const click = (name, tab) => button(name, tab).click()
    const read = (...ids) => ({
      type: 'reviewMissionSchedule',
      data: {
        id: schedule.id,
        expectedRevision: panel.scheduleRevision,
        workers: ids
          .sort()
          .map((id) => ({ id, version: p.workers.find((w) => w.id === id).scheduleVersion })),
      },
    })
    const opened = () => page.evaluate(() => window.opened)
    t.after(async () => {
      try {
        assert.deepEqual(errors, [])
        assert.deepEqual(await stored(manualKey), manual)
        for (const { type } of calls)
          assert.ok(
            ['reviewMissionSchedule', 'skipMissionSchedule', 'launchScheduledMission'].includes(type),
            type,
          )
      } finally {
        await context.close()
      }
    })
    return { page, p, schedule, calls, host, stored, mount, button, click, read, opened }
  }

  await t.test(
    'Approval shows each next turn and its exact hold while still allowing an explicit launch',
    async (t) => {
      const { page, p, host, calls, mount, button, click, read, stored } = await setup(t, 390)
      const primary = {
        id: 'default',
        name: 'Personal',
        online: true,
        signedIn: true,
        models: [{ id: 'alpha', efforts: ['high', 'xhigh'] }],
      }
      const studio = { ...primary, id: 'work', name: 'Studio', models: [{ id: 'beta', efforts: ['medium'] }] }
      host.snapshot = { ...primary, accounts: [primary, studio], projects: [p] }
      Object.assign(p, { effortPolicy: 'medium', workerModel: 'alpha', leadModel: 'alpha' })
      const [worker, lead] = p.workers
      worker.accountId = 'work'
      lead.lead = true
      lead.effort = 'low'
      lead.run = { settings: { model: 'prior', effort: 'low' } }
      for (const w of [worker, lead]) {
        const { settings, hold } = resolveTurnPlan(p, w, host.snapshot)
        Object.assign(w, { nextSettings: settings, effortHold: hold })
      }
      assert.ok(worker.effortHold)
      await mount()
      await click('Review plan')
      await click('Review launch')
      const launch = button('Launch once')
      await launch.waitFor()
      const rows = page.locator('.ms-scheduled-review li')
      for (const i of [0, 2]) {
        const text = await rows.nth(i).innerText()
        assert.match(text, /Account Studio · Signed in · alpha · Reasoning unknown/)
        assert.ok(text.includes('Effort policy hold · ' + worker.effortHold))
      }
      const ready = await rows.nth(1).innerText()
      assert.match(ready, /Account Personal · Signed in · alpha · xhigh reasoning/)
      assert.doesNotMatch(ready, /prior|low reasoning|hold/)
      assert.ok(
        await page.locator('.ms-scheduled-review').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      assert.deepEqual(calls, [read('ari', 'bea')])
      const plan = await stored()
      await launch.press('Enter')
      await button('Open mission').waitFor()
      assert.deepEqual(calls, [
        read('ari', 'bea'),
        { type: 'launchScheduledMission', data: { ...plan, schedule: host.review } },
      ])
    },
  )

  await t.test(
    'Stale and missing account data cannot imply current readiness or borrow another account',
    async (t) => {
      const { page, p, host, mount, click, button, calls, read } = await setup(t)
      const [a, b] = p.workers
      Object.assign(a, {
        accountId: 'work',
        effortHold: 'Refresh the selected account.',
        nextSettings: { model: 'beta' },
      })
      b.model = 'profile-only'
      await mount()
      await click('Review plan')
      await click('Review launch')
      await button('Launch once').waitFor()
      const rows = page.locator('.ms-scheduled-review li')
      assert.match(
        await rows.nth(1).innerText(),
        /Account Default · Connection unknown · Model unknown · Reasoning unknown/,
      )
      const studio = { id: 'work', name: 'Studio', online: true, signedIn: true }
      host.snapshot = { online: true, signedIn: true, accounts: [studio], projects: [p] }
      // A replacement provider can be signed in without owning this worker.
      a.threadAccountMismatch = true
      studio.provider = 'claude'
      await mount()
      assert.match(await rows.first().innerText(), /Thread and account do not match/)
      assert.doesNotMatch(await rows.first().innerText(), /Signed in|Studio/)
      delete a.threadAccountMismatch
      delete studio.provider
      p.activityStale = true
      await mount()
      const stale = await rows.first().innerText()
      assert.match(stale, /Account Studio · Stale snapshot · beta/)
      assert.match(stale, /Last reported effort hold · Refresh the selected account/)
      assert.doesNotMatch(stale, /Signed in|Effort policy hold/)
      p.activityStale = false
      studio.accountChanged = true
      await mount()
      assert.match(await rows.first().innerText(), /Account Studio · Sign-in changed/)
      delete studio.accountChanged
      studio.signedIn = false
      await mount()
      assert.match(await rows.first().innerText(), /Account Studio · Signed out/)
      studio.online = false
      await mount()
      assert.match(await rows.first().innerText(), /Account Studio · Offline/)
      host.snapshot.accounts = []
      await mount()
      assert.match(await rows.first().innerText(), /Account work · Account unavailable/)
      assert.match(await rows.nth(1).innerText(), /Account Default · Signed in · Model unknown/)
      host.snapshot.accounts = [studio, { ...studio, name: 'Other' }]
      await mount()
      assert.match(await rows.first().innerText(), /Account work · Account unavailable/)
      assert.deepEqual(calls, [read('ari', 'bea')])
    },
  )

  await t.test(
    'Keyboard review blocks only conflicted stage owners and preserves Back and Skip',
    async (t) => {
      const { page, p, host, mount, stored, calls, read, button, opened } = await setup(t, 320)
      const press = (name) => button(name).press('Enter')
      const launch = button('Launch once')
      const alert = page.getByRole('alert').filter({ hasText: 'New launch blocked' })
      const primary = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }
      const work = { ...primary, id: 'work', name: 'Studio', online: false, signedIn: false }
      p.workers[1].accountId = 'work'
      host.snapshot = { ...primary, accounts: [primary, work], projects: [p] }
      await mount()
      await press('Review plan')
      await page.locator('[name=goal]').fill('Keep the edited plan')
      const draft = await stored()
      await press('Review launch')
      assert.ok(await launch.isEnabled())
      host.snapshot.accounts = [primary]
      await mount()
      assert.ok(await launch.isEnabled())
      host.snapshot.accounts = [primary, { ...work, provider: 'claude' }]
      await mount()
      assert.ok(await launch.isDisabled())
      assert.match(await alert.innerText(), /Stage 2.*BEA.*Thread and account do not match/s)
      host.snapshot.accounts = [primary, { ...work, accountChanged: true }]
      await mount()
      assert.ok(await launch.isDisabled())
      assert.match(await alert.innerText(), /Stage 2.*BEA.*Sign-in changed/s)
      assert.ok(
        await page.locator('.ms-scheduled-review').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      await press('Connection settings')
      assert.deepEqual(await opened(), [{ kind: 'settings', tab: 'account' }])
      await press('Back to plan')
      assert.equal(await page.locator('[name=goal]').inputValue(), draft.goal)
      await press('Back to summary')
      await press('Skip review')
      await press('Confirm skip')
      await page.getByText('Review skipped').waitFor()
      assert.deepEqual(calls, [
        read('ari', 'bea'),
        read(),
        { type: 'skipMissionSchedule', data: { schedule: host.review } },
      ])
      assert.deepEqual(await stored(), draft)
    },
  )

  await t.test('Only an exact uncertain launch can replay during a sign-in hold', async (t) => {
    const { page, p, host, mount, calls, read, button, stored } = await setup(t)
    const press = (name) => button(name).press('Enter')
    const review = async () => {
      await press('Review plan')
      await press('Review launch')
    }
    host.reject = 'Lost response'
    await review()
    const request = { type: 'launchScheduledMission', data: { ...(await stored()), schedule: host.review } }
    await press('Launch once')
    await page.getByRole('alert').filter({ hasText: 'Lost response' }).waitFor()
    host.reject = ''
    host.snapshot = { online: true, signedIn: true, accountChanged: true, projects: [p] }
    await mount()
    const original = host.review
    host.review = { ...original, approval: 'e'.repeat(64) + '.' + 'f'.repeat(64) }
    await review()
    assert.ok(await button('Launch once').isDisabled())
    assert.equal(await button('Retry same launch').count(), 0)
    await press('Back to plan')
    host.review = original
    await press('Review launch')
    await press('Retry same launch')
    await button('Open mission').waitFor()
    const check = read('ari', 'bea')
    assert.deepEqual(calls, [check, request, check, check, request])
  })

  await t.test('Deleting an unreadable review draft requires a separate confirmation', async (t) => {
    const { page, mount, calls, click, button } = await setup(t, 390)
    const slot = await mount()
    await page.evaluate((key) => {
      localStorage.setItem(key, '{partial')
      window.dispatchEvent(new StorageEvent('storage', { key }))
    }, slot)
    await click('Clear unreadable draft')
    await click('Keep draft')
    assert.equal(await page.getByLabel('Saved draft').inputValue(), '{partial')
    await click('Clear unreadable draft')
    await click('Confirm deletion')
    await button('Review plan').waitFor()
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), slot), null)
    assert.deepEqual(calls, [])
  })

  for (const width of [390, 1300])
    await t.test(width + 'px · edits survive reload and only a reviewed launch sends a plan', async (t) => {
      const { page, calls, host, stored, mount, button, click, read, opened } = await setup(t, width)
      await page.getByRole('heading', { name: template.name }).waitFor()
      assert.equal(await stored(), null)
      await click('Review plan')
      assert.equal(await button('Launch mission').count(), 0)
      const initial = await stored()
      assert.match(initial.missionId, reserved)
      const [a, b, c] = initial.steps
      assert.notEqual(a.id, stage.id)
      assert.deepEqual(a, { ...stage, id: a.id })
      assert.deepEqual(b.deps, [a.id])
      assert.deepEqual(b.codeDeps, [a.id])
      assert.deepEqual(c.deps, [b.id])
      await page.locator('[name=goal]').fill('Verify the revised contract')
      const edited = await stored()
      assert.match(edited.missionId, reserved)
      assert.notEqual(edited.missionId, initial.missionId)
      await page.locator('[name=turnLimit]').fill('9')
      await page.locator('[name=worker]').selectOption('cy')
      const plan = await stored()
      assert.match(plan.missionId, reserved)
      assert.notEqual(plan.missionId, edited.missionId)
      assert.equal(plan.steps[0].worker, 'cy')
      assert.equal(plan.goal, 'Verify the revised contract')
      assert.equal(plan.turnLimit, 9)
      assert.deepEqual(Object.keys(plan).sort(), ['goal', 'missionId', 'steps', 'turnLimit'])
      await page.reload()
      await mount()
      await page.getByText('Saved review draft', { exact: false }).waitFor()
      await click('Review plan')
      assert.equal(await page.locator('[name=goal]').inputValue(), plan.goal)
      assert.deepEqual(await stored(), plan)
      assert.deepEqual(calls, [])
      await click('Review launch')
      await button('Launch once').waitFor()
      assert.deepEqual(calls, [read('cy', 'bea', 'ari')])
      await page.getByText('2030-01-01 through 2030-01-03', { exact: false }).waitFor()
      await page.getByText(/CY · .*Review required/).waitFor()
      const box = await button('Launch once').boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      if (width === 390) await button('Launch once').tap()
      else await button('Launch once').press('Enter')
      await button('Open mission').waitFor()
      assert.deepEqual(calls, [
        read('cy', 'bea', 'ari'),
        { type: 'launchScheduledMission', data: { ...plan, schedule: host.review } },
      ])
      assert.equal(await stored(), null)
      assert.deepEqual(await stored(templateKey), [template])
      await click('Open mission')
      assert.deepEqual(await opened(), [{ kind: 'missions', id: plan.missionId }])
    })

  await t.test(
    'Missing template still allows an explicit skip, reviewed against all due dates',
    async (t) => {
      const { page, host, calls, stored, button, click, read } = await setup(t, 390, [])
      await page.getByText(/Relink it before launching/).waitFor()
      assert.equal(await button('Review plan').count(), 0)
      await click('Skip review')
      await button('Confirm skip').waitFor()
      assert.deepEqual(calls, [read()])
      await page.clock.setFixedTime(new Date(+now + 86400000))
      await click('Confirm skip')
      await page
        .getByRole('alert')
        .filter({ hasText: /due dates/ })
        .waitFor()
      assert.deepEqual(calls, [read()])
      host.review = { ...host.review, through: '2030-01-04', approval: 'c'.repeat(64) + '.' + 'd'.repeat(64) }
      await click('Skip review')
      await page.getByText(/2030-01-01 through 2030-01-04/).waitFor()
      await click('Confirm skip')
      await page.getByText('Review skipped').waitFor()
      assert.deepEqual(calls, [
        read(),
        read(),
        { type: 'skipMissionSchedule', data: { schedule: host.review } },
      ])
      assert.equal(await stored(), null)
    },
  )

  await t.test(
    'Owner settings invalidate approval and a renamed template cannot be used through a stale confirmation',
    async (t) => {
      const { page, p, host, calls, stored, mount, button, click, read } = await setup(t)
      await click('Review plan')
      const plan = await stored()
      const first = read('ari', 'bea')
      const delayed = Promise.withResolvers()
      const receipt = host.review
      host.review = delayed.promise
      await click('Review launch')
      await host.requested.promise
      assert.deepEqual(calls, [first])
      p.workers[1].scheduleVersion = 'e'.repeat(64)
      await mount()
      delayed.resolve(receipt)
      await page
        .getByRole('alert')
        .filter({ hasText: /an agent changed/ })
        .waitFor()
      assert.equal(await button('Launch once').count(), 0)
      host.review = receipt
      await click('Review plan')
      await click('Review launch')
      await button('Launch once').waitFor()
      assert.deepEqual(calls, [first, read('ari', 'bea')])
      // This tab has not received a storage event. Re-read before posting.
      await page.evaluate(
        ([key, value]) => localStorage.setItem(key, JSON.stringify([value])),
        [templateKey, { ...template, name: 'Different purpose' }],
      )
      await click('Launch once')
      await page
        .getByRole('alert')
        .filter({ hasText: /workflow changed/ })
        .waitFor()
      await page.reload()
      await mount()
      await page.getByText(/Relink it before launching/).waitFor()
      assert.equal(await button('Review plan').count(), 0)
      assert.deepEqual(await stored(), plan)
      assert.deepEqual(calls, [first, read('ari', 'bea')])
    },
  )

  await t.test('Missing worker versions and mismatched reviews cannot authorize a launch', async (t) => {
    const { page, p, calls, host, mount, button, click, read } = await setup(t)
    await click('Review plan')
    delete p.workers[1].scheduleVersion
    await mount()
    await click('Review launch')
    await page
      .getByRole('alert')
      .filter({ hasText: /Refresh the workspace/ })
      .waitFor()
    assert.deepEqual(calls, [])
    p.workers[1].scheduleVersion = '4'.repeat(64)
    await mount()
    host.review.revision++
    await click('Review launch')
    await page
      .getByRole('alert')
      .filter({ hasText: /schedule or draft changed/ })
      .waitFor()
    assert.equal(await button('Launch once').count(), 0)
    assert.deepEqual(calls, [read('ari', 'bea')])
  })

  await t.test('A second tab editing the same draft revokes the first approval', async (t) => {
    const { page, calls, stored, mount, button, click, read } = await setup(t)
    await click('Review plan')
    await click('Review launch')
    await button('Launch once').waitFor()
    const old = await stored()
    const other = await page.context().newPage()
    await other.clock.setFixedTime(now)
    await other.goto(origin)
    await mount(other)
    await click('Review plan', other)
    await other.locator('[name=goal]').fill('Second tab edit')
    await page
      .getByRole('alert')
      .filter({ hasText: /workflow/ })
      .waitFor()
    assert.equal(await button('Launch once').count(), 0)
    assert.notEqual((await stored()).missionId, old.missionId)
    await click('Review plan')
    assert.equal(await page.locator('[name=goal]').inputValue(), 'Second tab edit')
    assert.deepEqual(calls, [read('ari', 'bea')])
  })

  await t.test(
    'Ambiguous launch errors require a new review but reuse the unchanged mission ID',
    async (t) => {
      const { page, calls, host, stored, button, click, read } = await setup(t)
      await click('Review plan')
      const plan = await stored()
      const first = { type: 'launchScheduledMission', data: { ...plan, schedule: host.review } }
      host.reject = 'Response unavailable'
      await click('Review launch')
      await click('Launch once')
      await page
        .getByRole('alert')
        .filter({ hasText: /Response unavailable/ })
        .waitFor()
      assert.equal(await button('Launch once').count(), 0)
      assert.deepEqual(calls, [read('ari', 'bea'), first])
      assert.deepEqual(await stored(), plan)
      host.reject = ''
      host.review = { ...host.review, approval: 'e'.repeat(64) + '.' + 'f'.repeat(64) }
      await click('Review plan')
      await click('Review launch')
      await click('Launch once')
      await button('Open mission').waitFor()
      assert.deepEqual(calls, [
        read('ari', 'bea'),
        first,
        read('ari', 'bea'),
        { ...first, data: { ...plan, schedule: host.review } },
      ])
    },
  )

  await t.test(
    'A competing launch keeps local edits and links only the matching schedule revision after removal',
    async (t) => {
      const { page, p, schedule, calls, host, stored, mount, button, click, read, opened } = await setup(t)
      await click('Review plan')
      await page.locator('[name=goal]').fill('Local changes')
      await click('Review launch')
      await button('Launch once').waitFor()
      const plan = await stored()
      const { id, revision, first, through } = host.review
      const winner = {
        id: 'scheduled_22222222-abcd-4123-8210-0123456789ab',
        goal: 'Competing run',
        steps: [],
        at: +now,
        schedule: { id, revision, first, through },
      }
      p.missionSchedules = []
      p.missions = [
        { ...winner, id: 'other', schedule: { ...winner.schedule, id: 'other' } },
        { ...winner, id: 'older', schedule: { ...winner.schedule, revision: schedule.revision - 1 } },
        winner,
      ]
      await mount()
      assert.equal(await button('Launch once').count(), 0)
      await page.getByText('Your separate draft').click()
      assert.deepEqual(JSON.parse(await page.getByLabel('Unsubmitted draft').inputValue()), plan)
      await click('Open mission')
      assert.deepEqual(await opened(), [{ kind: 'missions', id: winner.id }])
      assert.deepEqual(calls, [read('ari', 'bea')])
      assert.deepEqual(await stored(), plan)
    },
  )
})
