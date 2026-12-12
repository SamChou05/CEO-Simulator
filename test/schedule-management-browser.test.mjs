import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { scheduleAction } from '../server/missions/schedules.mjs'
import { makeProject } from '../server/store.mjs'

function template(name = 'Release readiness') {
  return {
    id: randomUUID(),
    name,
    goal: 'Private release milestone',
    steps: [
      {
        id: 'stage',
        title: 'Private stage',
        context: 'Private context',
        worker: 'archived',
        expected: 'Private result',
        files: 'Private file',
        review: true,
        deps: [],
        codeDeps: [],
      },
    ],
  }
}

// Exercise the real browser source resolver and server calendar. Transport,
// storage, clock and snapshots are isolated. No provider or scheduler runs.
test('schedule manager stores calendar metadata only and requires explicit changes', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the schedule manager')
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
     import { ScheduleManager } from './src/missions/ScheduleManager'
     import './src/workspace.css'
     import './src/themes.css'
     import { useModalFocus } from './src/ModalFocus'
     const root=createRoot(document.querySelector('main'))
     window.opened=[]
     function Popup({p,panel}){
       const focus=useModalFocus('panel',panel)
       return <div {...focus}><div className="shade panel-missions">
         <div role="dialog" data-active-layer="panel" tabIndex={-1} className="modal">
           <button className="back" onClick={()=>window.back=true}>Back</button>
           <ScheduleManager p={p} act={act} panel={panel} foreground open={target=>window.opened.push(target)}
             parentPanel={{kind:'missions'}} close={()=>window.closedPanel=true}/>
         </div></div></div>
     }
     let snapshot, panel, key=0
     const act=async(type,data)=>{
       const reply=await window.post(type,data)
       if(window.lostReply) throw new Error('Refresh to check whether your change was saved.')
       window.show(reply.project)
       return reply.id
     }
     window.show=(p,next)=>{
       snapshot=p
       if(next){panel=next;key++}
       flushSync(()=>root.render(<Popup key={key} p={snapshot} panel={panel}/>))
     }
     window.local=(project,items,notify)=>{
       const key='relay:missions:templates:'+project
       localStorage.setItem(key,JSON.stringify(items))
       if(notify)window.dispatchEvent(new StorageEvent('storage',{key}))
     }
   `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'dataurl' },
  })
  const asset = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  async function fixture(t, width) {
    const phone = width < 600
    const page = await browser.newPage({
      offline: true,
      hasTouch: phone,
      timezoneId: 'Asia/Kolkata',
      viewport: { width, height: width === 320 ? 608 : 840 },
    })
    t.after(() => page.close())
    page.setDefaultTimeout(4800)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(() => assert.deepEqual(errors, []))
    const project = makeProject('Release tools', '/fixture', 'main')
    const actions = []
    let clock = Date.parse('2026-01-02T12:00:00Z')
    const host = { store: { save() {} }, changed() {} }
    const submit = (type, data) => {
      const action = { type, project: project.id, key: randomUUID(), ...data }
      // Keep the mocked wall clock scoped to this synchronous transaction.
      const real = Date.now
      try {
        Date.now = () => clock
        return scheduleAction(project, action, host, 'action:' + action.key)
      } finally {
        Date.now = real
      }
    }
    await page.exposeFunction('post', (type, data) => {
      actions.push({ type, data })
      return { id: submit(type, data), project }
    })
    await page.route('**/*', (route) => {
      if (route.request().url() !== 'https://relay.invalid/') {
        errors.push('Unexpected network request: ' + route.request().url())
        return route.abort()
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><main></main>',
      })
    })
    await page.goto('https://relay.invalid/')
    await page.addStyleTag({ content: asset('.css') })
    await page.addScriptTag({ content: asset('.js') })
    const at = async (date) => {
      if (date) clock = Date.parse(date)
      await page.evaluate((now) => {
        Date.now = () => now
      }, clock)
    }
    await at()
    const local = (items, notify = true) =>
      page.evaluate(([id, list, notify]) => window.local(id, list, notify), [project.id, items, notify])
    const show = (panel) => page.evaluate(([p, next]) => window.show(p, next), [project, panel])
    const button = (name) => page.getByRole('button', { name, exact: true })
    const activate = async (name) => {
      const target = button(name)
      await page.waitForFunction((el) => el?.isConnected && !el.disabled, await target.elementHandle())
      if (phone) await target.tap()
      else await target.press('Enter')
    }
    const field = (name) => page.getByLabel(name, { exact: true })
    const fits = async () =>
      assert.deepEqual(
        await page
          .locator(
            '.sm-manager,.sm-list,.sm-detail,.sm-fields,.sm-section,.sm-pending,.sm-actions,.sm-list-head',
          )
          .evaluateAll((nodes) =>
            nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.className),
          ),
        [],
      )
    return { page, project, actions, show, local, at, submit, button, activate, field, fits }
  }

  for (const width of [1366, 390, 320])
    await t.test('calendar, controls and an expanding pending window at ' + width, async (t) => {
      const { page, project, actions, show, local, at, button, activate, field, fits } = await fixture(
        t,
        width,
      )
      const workflow = template()
      await local([workflow])
      await show({ kind: 'missions', tab: 'schedules', source: workflow.id })
      await field('Time zone').selectOption('America/Los_Angeles')
      await field('First review').fill('2026-03-08')
      await field('Time').fill('02:30')
      await field('Repeat').selectOption('once')
      await page.getByText(/does not exist/).waitFor()
      assert.ok(await button('Schedule review').isDisabled())
      await field('Repeat').selectOption('daily')
      await page.getByText(/Skipping Sun, Mar 8, 2026/).waitFor()
      assert.deepEqual(await page.locator('.sm-slot time').allTextContents(), [
        'Mon, Mar 9, 2026',
        'Tue, Mar 10, 2026',
      ])
      await fits()
      await field('Repeat').selectOption('weekly')
      await field('First review').fill('2026-11-01')
      await field('Time').fill('01:30')
      await page.getByText(/clock repeats/).waitFor()
      assert.deepEqual(
        await page.locator('.sm-slot time').evaluateAll((list) => list.map((el) => el.dateTime)),
        ['2026-11-01T08:30:00.000Z', '2026-11-08T09:30:00.000Z'],
      )
      assert.deepEqual(await page.locator('.sm-slot .ms-muted').allTextContents(), ['UTC-07:00', 'UTC-08:00'])
      await fits()
      assert.deepEqual(actions, [])
      await activate('Schedule review')
      await page.getByText('Review scheduled.').waitFor()
      const row = () => project.missionSchedules[0]
      const { templateId, fingerprint, rule } = row()
      assert.deepEqual(actions, [{ type: 'createMissionSchedule', data: { templateId, fingerprint, rule } }])
      assert.equal(templateId, workflow.id)
      assert.equal(await button('Open review').count(), 0)
      await at('2026-11-02T12:00:00Z')
      await show()
      await page.getByText('Review pending in Inbox').waitFor()
      await fits()
      await activate('Open review')
      assert.deepEqual(await page.evaluate(() => window.opened), [
        { kind: 'missions', tab: 'scheduled', id: row().id, scheduleRevision: 1 },
      ])
      assert.equal(actions.length, 1)
      await activate('Pause')
      const discard = page.getByRole('checkbox', { name: /Discard the pending/ })
      assert.ok(await button('Pause schedule').isDisabled())
      await discard.check()
      await at('2026-11-09T12:00:00Z')
      await activate('Pause schedule')
      await page.getByText(/review became due/).waitFor()
      assert.equal(actions.length, 1)
      assert.equal(await discard.isChecked(), false)
      await discard.check()
      await fits()
      await activate('Pause schedule')
      await page.getByText('Schedule paused.').waitFor()
      assert.equal(await button('Open review').count(), 0)
      assert.deepEqual(actions.at(-1).data, {
        id: row().id,
        expectedRevision: 1,
        expectedThrough: '2026-11-08',
      })
      await activate('Resume')
      await page.getByText('Sun, Nov 15, 2026').waitFor()
      await activate('Resume schedule')
      await page.getByText('Schedule resumed.').waitFor()
      assert.equal(row().next.date, '2026-11-15')
      await activate('Edit timing')
      await field('Repeat').selectOption('once')
      await field('First review').fill('2026-11-20')
      await activate('Save timing')
      await page.getByText('Timing saved. Schedule active.').waitFor()
      assert.equal(actions.at(-1).data.expectedThrough, null)
      assert.equal(row().rule.frequency, 'once')
      assert.equal(row().next.date, '2026-11-20')
      await fits()
      assert.equal(await button('Back').count(), 1)
      await activate('Back')
      assert.ok(await page.evaluate(() => window.back && !window.closedPanel))
      assert.ok(!JSON.stringify(actions).includes('Private'))
      assert.ok(!JSON.stringify(project).includes(workflow.name))
      assert.deepEqual(project.tasks, [])
    })
  await t.test('a stale schedule or an unverified workflow cannot be submitted', async (t) => {
    const { page, project, actions, show, local, submit, button, activate, field, fits } = await fixture(
      t,
      390,
    )
    const first = template(),
      second = template('Release checks')
    const start = { kind: 'missions', tab: 'schedules', source: first.id }
    await local([first])
    await show(start)
    await page.getByText(/Private release milestone/).waitFor()
    const updated = { ...first, name: 'Changed workflow' }
    await local([updated], false)
    await activate('Schedule review')
    await page.getByText(/Local workflows changed/).waitFor()
    assert.equal(actions.length, 0)
    await local([first, { id: first.id }])
    await show(start)
    await page.getByText(/Duplicate workflow IDs/).waitFor()
    assert.ok(await button('Schedule review').isDisabled())
    await local([first])
    await show(start)
    await activate('Schedule review')
    await page.getByText('Review scheduled.').waitFor()
    const row = () => project.missionSchedules[0]
    await activate('Edit timing')
    await field('Repeat').selectOption('daily')
    submit('pauseMissionSchedule', { id: row().id, expectedRevision: 1, expectedThrough: null })
    await show()
    await page.getByText(/changed or removed elsewhere/).waitFor()
    assert.equal(await button('Save timing').count(), 0)
    assert.equal(await field('Repeat').inputValue(), 'daily')
    await activate('Show current schedule')
    await local([updated])
    await page.getByRole('heading', { name: 'Workflow changed in this browser' }).waitFor()
    assert.ok(await button('Resume').isDisabled())
    await activate('Relink')
    await field('Saved workflow').selectOption(updated.id)
    await activate('Relink workflow')
    await page.getByText('Workflow relinked. Timing unchanged.').waitFor()
    assert.deepEqual(Object.keys(actions.at(-1).data).sort(), [
      'expectedRevision',
      'fingerprint',
      'id',
      'templateId',
    ])
    assert.notEqual(row().fingerprint, actions[0].data.fingerprint)
    assert.equal(row().state, 'paused')
    await local([second])
    await page.getByRole('heading', { name: 'Workflow missing in this browser' }).waitFor()
    await activate('Relink')
    await field('Saved workflow').selectOption(second.id)
    await activate('Relink workflow')
    await page.getByRole('heading', { name: second.name }).waitFor()
    assert.equal(row().templateId, second.id)
    await local([])
    await show({ kind: 'missions', tab: 'schedules' })
    await page.getByText(/No saved workflows/).waitFor()
    await page.getByRole('button', { name: /Workflow missing/ }).click()
    await fits()
    await activate('Remove')
    await activate('Remove schedule')
    await page.getByText('Schedule removed.').waitFor()
    assert.equal(project.missionSchedules.length, 0)
    assert.deepEqual(project.tasks, [])
  })

  await t.test('keyboard, pending relink, one-time expiry and a missed response', async (t) => {
    const { page, project, actions, show, local, at, activate, button, field, fits } = await fixture(t, 1366)
    const first = template(),
      second = template('Other release')
    const list = { kind: 'missions', tab: 'schedules' }
    await local([first, second])
    await show(list)
    await activate('New schedule')
    assert.ok(await field('Saved workflow').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Tab')
    assert.ok(await field('Repeat').evaluate((el) => el === document.activeElement))
    await field('Saved workflow').selectOption(first.id)
    await page.keyboard.press('Escape')
    await page.getByRole('heading', { name: 'Schedule a workflow review' }).waitFor()
    assert.deepEqual(actions, [])
    assert.ok(await button('New schedule').evaluate((el) => el === document.activeElement))
    await show({ ...list, source: first.id })
    await field('Repeat').selectOption('once')
    await field('Time zone').selectOption('UTC')
    await field('First review').fill('2026-01-03')
    await activate('Schedule review')
    await page.getByText('Review scheduled.').waitFor()
    const row = () => project.missionSchedules[0]
    const { id, next, fingerprint } = row()
    delete row().fingerprint
    await show()
    await page.getByRole('heading', { name: 'Invalid workflow' }).waitFor()
    assert.ok(await button('Edit timing').isDisabled())
    row().fingerprint = fingerprint
    await at('2026-01-04T11:00Z')
    await local([second])
    await show({ ...list, id })
    await page.getByText('Review pending in Inbox').waitFor()
    // Missing workflows can still open the review to skip this occurrence.
    await page.getByRole('heading', { name: 'Workflow missing in this browser' }).waitFor()
    await activate('Open review')
    await activate('Relink')
    await field('Saved workflow').selectOption(second.id)
    await activate('Relink workflow')
    await page.getByRole('heading', { name: second.name }).waitFor()
    await activate('Open review')
    assert.deepEqual(await page.evaluate(() => window.opened), [
      { kind: 'missions', tab: 'scheduled', id, scheduleRevision: 1 },
      { kind: 'missions', tab: 'scheduled', id, scheduleRevision: 2 },
    ])
    assert.deepEqual(
      actions.map((a) => a.type),
      ['createMissionSchedule', 'editMissionSchedule'],
    )
    assert.deepEqual(row().next, next)
    assert.equal(row().through, undefined)
    await activate('Edit timing')
    assert.ok(await button('Save timing').isDisabled())
    await activate('Cancel')
    await activate('Pause')
    await page.getByRole('checkbox', { name: /Sat, Jan 3/ }).check()
    await activate('Pause schedule')
    await page.getByText(/one-time date has passed/).waitFor()
    assert.equal(await button('Resume').count(), 0)
    await activate('Edit timing')
    await field('First review').fill('2026-03-05')
    await page.evaluate(() => (window.lostReply = true))
    await activate('Save timing')
    await page
      .getByRole('alert')
      .getByText(/Refresh to check/)
      .waitFor()
    const count = actions.length
    assert.equal(row().next.date, '2026-03-05')
    await show()
    await page.getByText(/changed or removed elsewhere/).waitFor()
    assert.equal(await button('Save timing').count(), 0)
    await activate('Show current schedule')
    await page.getByText('Thu, Mar 5, 2026', { exact: true }).waitFor()
    await fits()
    assert.equal(actions.length, count)
    assert.deepEqual(project.tasks, [])
  })
  await t.test('disabled storage blocks linking, while pending reviews remain manageable', async (t) => {
    const { page, project, actions, show, local, at, activate, button, fits } = await fixture(t, 320)
    const workflow = template()
    const list = { kind: 'missions', tab: 'schedules' }
    await local([workflow])
    await show({ ...list, source: workflow.id })
    await activate('Schedule review')
    await page.getByText('Review scheduled.').waitFor()
    const { id } = project.missionSchedules[0]
    await at('2026-01-20T22:30Z')
    await page.evaluate(() => {
      Storage.prototype.getItem = () => {
        throw new Error('Storage unavailable')
      }
    })
    await show(list)
    await page.getByText(/require persistent browser storage/).waitFor()
    assert.ok(await button('New schedule').isDisabled())
    await page.getByRole('button', { name: /Workflow verification unavailable/ }).click()
    assert.ok(await button('Relink').isDisabled())
    assert.ok(await button('Edit timing').isDisabled())
    await activate('Remove')
    assert.ok(await button('Remove schedule').isDisabled())
    await page.getByRole('checkbox', { name: /Jan 3.*through.*Jan 17/ }).check()
    await fits()
    await activate('Remove schedule')
    await page.getByText('Schedule removed.').waitFor()
    assert.deepEqual(actions[1], {
      type: 'removeMissionSchedule',
      data: { id, expectedRevision: 1, expectedThrough: '2026-01-17' },
    })
    assert.deepEqual(project.missionSchedules, [])
    assert.deepEqual(project.tasks, [])
    project.demo = true
    await show({ ...list, source: workflow.id })
    await page.getByText(/Demo projects cannot schedule work/).waitFor()
    assert.equal(await button('Schedule review').count(), 0)
    assert.equal(actions.length, 2)
  })
})
