import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      import { Details } from './src/Details'
      const root = createRoot(document.querySelector('.app'))
      function Panels({p}) {
        const [child,open] = useState()
        const back = () => open(undefined)
        async function act(type,data) {
          const reply=await window.action(type,data)
          window.refresh(reply.p)
          return reply.result
        }
        return <>
          <div className="shade panel-missions" style={{display:child?'none':'flex'}}>
            <div role="dialog" className="modal">
              <Missions p={p} panel={{kind:'missions'}} open={open} close={()=>root.unmount()} act={act}/>
            </div>
          </div>
          {child && <div className="shade">
            <div role="dialog" className="modal">
              <button onClick={back}>Back</button>
              <Details p={p} panel={child} open={open} close={back} act={act}/>
            </div>
          </div>}
        </>
      }
      window.refresh = p => root.render(<Panels p={p}/>)
      window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)root.unmount()})
      Object.defineProperty(navigator, 'clipboard', {value:{
        writeText(text){ if (window.denied) throw Error('Denied'); window.copied=text }
      }})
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
    <div class="app"></div>
    <script>${code('.js')}</script>`
}

const source = {
  version: 1,
  goal: 'Review the form',
  steps: [
    { id: 'test', title: 'Check keyboard navigation', owner: 'Sam', deps: ['build'] },
    {
      id: 'build',
      title: 'Build form',
      owner: 'Former',
      deps: [],
      files: 'src/form',
      expected: 'Accessible labels',
    },
  ],
}

test('mission JSON editor and mobile navigation', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for editor checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function setup(t, { mobile = false, empty = false, launchGate } = {}) {
    const db = new Store(':memory:')
    const p = makeProject('Orbit', null, 'main')
    p.demo = !empty
    p.workers = empty
      ? []
      : ['Sam', 'Sam', 'Former'].map((name, i) => ({
          id: 'private-' + i,
          name,
          skin: i,
          role: 'Engineer',
          chat: [],
          archived: i === 2,
        }))
    db.save(p)
    const c = new Coordinator(db, new EventEmitter())
    const context = await browser.newContext({
      viewport: mobile ? { width: 320, height: 568 } : { width: 1250, height: 810 },
    })
    const page = await context.newPage()
    const errors = [],
      sent = []
    page.setDefaultTimeout(4000)
    page.on('pageerror', (err) => errors.push(err.message))
    t.after(async () => {
      await context.close()
      db.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    await context.exposeFunction('action', async (type, data) => {
      if (empty && (type !== 'worker' || data.isolated || data.importId || data.fork))
        throw Error('Unexpected worker action')
      sent.push({ type, data })
      if (launchGate) await launchGate.promise
      const result = await c.action({ type, project: p.id, key: id(), ...data })
      if (mobile && sent.length === 1) throw Error('Lost reply')
      return { result, p: c.snapshot().projects[0] }
    })
    await page.goto('http://127.0.0.1:49452/')
    const refresh = (tab = page) => tab.evaluate((p) => window.refresh(p), c.snapshot().projects[0])
    await refresh()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const json = page.getByLabel('Workflow JSON', { exact: true })
    const owner = (i) => page.getByLabel('Owner for stage ' + i)
    const file = (buffer) =>
      page
        .locator('input[type=file]')
        .setInputFiles({ name: 'workflow.json', mimeType: 'application/json', buffer })
    const draft = (tab = page) =>
      tab.evaluate((key) => JSON.parse(localStorage.getItem(key)), 'relay:missions:draft:' + p.id)
    return { page, button, json, owner, file, draft, sent, project: c.projects[0], refresh }
  }

  for (const otherTab of [false, true])
    await t.test(
      otherTab
        ? 'another tab can update the draft during agent creation'
        : 'first agent returns to the originating stage',
      async (t) => {
        const { page, button, draft, project, sent } = await setup(t, { empty: true })
        await page.locator('[name=goal]').fill('New project')
        await page.locator('[name=title]').fill('Initial task')
        await button('Add stage').click()
        await page.locator('[name=title]').fill('Next task')
        const original = await draft()
        await button('Add agent').click()
        await page.getByLabel('Agent name').fill('Maya')
        await page.getByLabel('Role or purpose').fill('Engineering')
        if (otherTab) {
          const tab = await page.context().newPage()
          await tab.route('**/*', (route) =>
            route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
          )
          await tab.goto(page.url())
          await tab.evaluate(
            ({ key, plan }) => localStorage.setItem(key, JSON.stringify({ ...plan, goal: 'New tab edit' })),
            { key: 'relay:missions:draft:' + project.id, plan: original },
          )
          await tab.close()
        }
        await button('Create agent').click()
        await page.locator('.ms-editor').waitFor()
        assert.equal(await page.locator('[name=title]').inputValue(), 'Next task')
        assert.equal(project.workers.length, 1)
        const updated = await draft()
        assert.equal(updated.steps[0].worker, '')
        if (otherTab) {
          assert.deepEqual(updated, { ...original, goal: 'New tab edit' })
          await page.getByText(/draft changed while/).waitFor()
        } else {
          assert.equal(updated.steps[1].worker, project.workers[0].id)
          assert.equal(await page.locator('[name=worker]').inputValue(), project.workers[0].id)
        }
        assert.deepEqual(
          sent.map((s) => s.type),
          ['worker'],
        )
      },
    )

  await t.test(
    'an in-flight launch preserves another tab’s edits and only clears the submitted revision',
    async (t) => {
      const launchGate = Promise.withResolvers()
      const { page, button, draft, project, sent, refresh } = await setup(t, { launchGate })
      await page.locator('[name=goal]').fill('Check seasonal pricing')
      await page.locator('[name=title]').fill('Test dates')
      await page.locator('[name=worker]').selectOption('private-0')
      const before = await draft()
      const tab = await page.context().newPage()
      tab.setDefaultTimeout(4000)
      await tab.goto(page.url())
      await refresh(tab)
      const secondGoal = tab.locator('[name=goal]')
      await secondGoal.waitFor()
      await button('Launch mission').click()
      await button('Launching…').waitFor()
      await secondGoal.fill('Check pricing AND refunds')
      const revised = await draft(tab)
      assert.notEqual(revised.missionId, before.missionId)
      await page.getByText(/The draft changed while/).waitFor()
      launchGate.resolve()
      await page.getByText('0 of 1 complete').waitFor()
      await refresh(tab)
      await tab.waitForFunction(() => document.body.innerText.includes('Progress (1)'))
      assert.equal(await secondGoal.inputValue(), revised.goal)
      assert.deepEqual(await draft(), revised)
      assert.equal(project.missions.length, 1)
      assert.equal(project.missions[0].goal, before.goal)
      assert.equal(sent.length, 1)
    },
  )

  await t.test('a stale launch receipt cannot erase a newer draft in the writing tab', async (t) => {
    const { page, button, draft, sent, refresh } = await setup(t)
    await page.locator('[name=goal]').fill('Check seasonal pricing')
    await page.locator('[name=title]').fill('Test dates')
    await page.locator('[name=worker]').selectOption('private-0')
    const before = await draft()
    const tab = await page.context().newPage()
    tab.setDefaultTimeout(4000)
    await tab.goto(page.url())
    await refresh(tab)
    const goal = tab.locator('[name=goal]')
    await goal.waitFor()

    // Pause the launching renderer inside its successful receipt while the other
    // tab writes. A synchronous, intercepted request queues real storage events
    // without relying on the timing of two clicks.
    let revised
    await page.route('**/hold-receipt', async (route) => {
      try {
        await goal.fill('Check pricing AND refunds')
        revised = await draft(tab)
      } finally {
        await route.fulfill({ body: '' })
      }
    })
    await page.evaluate(() => {
      const refresh = window.refresh
      window.refresh = (p) => {
        const hold = new XMLHttpRequest()
        hold.open('GET', '/hold-receipt', false)
        hold.send()
        refresh(p)
      }
    })
    await button('Launch mission').click()
    await page.getByText('0 of 1 complete').waitFor()
    assert.equal(revised.goal, 'Check pricing AND refunds')
    assert.notEqual(revised.missionId, before.missionId)
    await refresh(tab)
    await tab.waitForFunction(() => document.body.innerText.includes('Progress (1)'))
    assert.equal(await goal.inputValue(), revised.goal)
    assert.equal(sent.length, 1)

    await tab.reload()
    await refresh(tab)
    await tab.getByRole('button', { name: 'Plan', exact: true }).click()
    assert.equal(await goal.inputValue(), revised.goal)
    assert.equal(await tab.locator('[name=title]').inputValue(), revised.steps[0].title)
    await tab.getByRole('button', { name: 'Launch mission', exact: true }).click()
    await tab.getByText('0 of 1 complete').waitFor()
    assert.deepEqual(
      sent.map(({ data }) => data.missionId),
      [before.missionId, revised.missionId],
    )
  })

  await t.test('snapshot recovers the unchanged launch after a lost response', async (t) => {
    const { page, button, draft, refresh, sent } = await setup(t, { mobile: true })
    await page.locator('[name=goal]').fill('Ship pricing')
    await page.locator('[name=title]').fill('Verify totals')
    await page.locator('[name=worker]').selectOption('private-1')
    await button('Launch mission').click()
    await page.getByText('Lost reply').waitFor()
    assert.ok(await draft())
    await refresh()
    await page.getByText('0 of 1 complete').waitFor()
    assert.equal(await draft(), null)
    await button('Plan').click()
    assert.equal(await page.locator('[name=goal]').inputValue(), '')
    assert.equal(sent.length, 1)
  })

  await t.test('a temporary launch never deletes an older durable draft when storage recovers', async (t) => {
    const { page, button, draft, sent, refresh } = await setup(t)
    const goal = page.locator('[name=goal]')
    await goal.fill('Saved locally')
    await page.locator('[name=title]').fill('Verify totals')
    await page.locator('[name=worker]').selectOption('private-0')
    const saved = await draft()
    // Fail publication after a recovery copy could have been created.
    await page.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('relay:missions:draft:')) throw new DOMException('Full', 'QuotaExceededError')
        write.call(this, key, value)
      }
      window.restoreStorage = () => {
        Storage.prototype.setItem = write
      }
    })
    await goal.fill('Temporary pricing change')
    await page.getByText(/Draft storage unavailable/).waitFor()
    await page.evaluate(() => window.restoreStorage())
    await button('Launch mission').click()
    await page.getByText('0 of 1 complete').waitFor()
    assert.equal(sent[0].data.goal, 'Temporary pricing change')
    assert.notEqual(sent[0].data.missionId, saved.missionId)
    assert.deepEqual(await draft(), saved)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /Temporary pricing change/)
    await page.reload()
    await refresh()
    await button('Plan').click()
    assert.equal(await goal.inputValue(), saved.goal)
  })

  await t.test('an edit before first preview needs explicit replacement of the newest draft', async (t) => {
    const { page, button, json, draft, sent, refresh, owner } = await setup(t, { mobile: true })
    await page.locator('[name=goal]').fill('Ship layout')
    await page.locator('[name=title]').fill('Check pricing')
    const tab = await page.context().newPage()
    await tab.goto(page.url())
    await refresh(tab)
    await button('JSON').click()
    const edited = JSON.parse(await json.inputValue())
    edited.steps[0].title = 'Check layout on mobile'
    await json.fill(JSON.stringify(edited))

    await tab.locator('[name=goal]').fill('Ship layout and refunds')
    await tab.getByLabel('Require my review before completion').check()
    await tab.locator('[name=turnLimit]').fill('4')
    const conflict = page.getByRole('alert').filter({ hasText: /changed elsewhere/ })
    await conflict.getByText('Ship layout and refunds').waitFor()
    await conflict.getByText(/4-turn limit/).waitFor()
    // Capture the revision after this tab has observed all three edits.
    // Cross-process localStorage can still report the preceding revision.
    const newer = await draft()
    assert.equal(newer.turnLimit, 4)
    assert.equal(newer.steps[0].review, true)
    assert.equal(await json.inputValue(), JSON.stringify(edited))
    const text = JSON.stringify(edited, null, 2)
    await json.fill(text)
    await json.press('Control+Enter')
    assert.equal(await button('Apply to draft').count(), 0)
    assert.deepEqual(await draft(), newer)
    await button('Preview replacement').click()
    await owner(1).selectOption('private-0')
    assert.deepEqual(await draft(), newer)

    // Acknowledgement of one revision cannot cover a subsequent edit.
    await tab.locator('[name=goal]').fill('Newest change')
    await conflict.getByText('Newest change').waitFor()
    assert.equal(await button('Apply to draft').count(), 0)
    assert.equal(await json.inputValue(), text)
    await button('Preview replacement').click()
    assert.equal(await owner(1).inputValue(), 'private-0')
    await owner(1).selectOption('private-1')
    await button('Apply to draft').click()
    await page.locator('[name=goal]').waitFor()
    const applied = await draft()
    assert.equal(applied.goal, edited.goal)
    assert.equal(applied.steps[0].title, edited.steps[0].title)
    assert.equal(applied.steps[0].worker, 'private-1')
    assert.equal(applied.turnLimit, undefined)
    assert.deepEqual(sent, [])
  })

  await t.test('a changed source or concurrent draft edit invalidates the open import preview', async (t) => {
    const { page, button, json, draft, sent, refresh, owner } = await setup(t)
    await page.locator('[name=goal]').fill('First draft')
    const tab = await page.context().newPage()
    await tab.goto(page.url())
    await refresh(tab)
    await button('JSON').click()
    await json.fill(JSON.stringify(source))
    await button('Preview import').click()
    await button('Apply to draft').waitFor()
    await json.fill(JSON.stringify({ ...source, goal: 'Edited JSON' }))
    assert.equal(await button('Apply to draft').count(), 0)
    await button('Preview import').click()
    await owner(1).focus()
    await tab.locator('[name=goal]').fill('Edited elsewhere')
    await page.getByText(/changed elsewhere/).waitFor()
    assert.equal(await button('Apply to draft').count(), 0)
    assert.ok(await json.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Escape')
    await button('Discard edits').click()
    assert.equal((await draft()).goal, 'Edited elsewhere')
    assert.deepEqual(sent, [])
  })

  await t.test('Apply preserves both edits when storage changes before the editor is notified', async (t) => {
    const { page, button, json, draft, sent, project } = await setup(t)
    await page.locator('[name=goal]').fill('Initial draft')
    await button('JSON').click()
    const text = JSON.stringify(source)
    await json.fill(text)
    await button('Preview import').click()
    const next = { ...(await draft()), goal: 'Same ID, newer draft' }
    // Same-page storage writes simulate a pending notification from another tab.
    await page.evaluate(({ key, next }) => localStorage.setItem(key, JSON.stringify(next)), {
      key: 'relay:missions:draft:' + project.id,
      next,
    })
    await button('Apply to draft').click()
    await page.getByRole('alert').getByText(next.goal).waitFor()
    assert.equal(await json.inputValue(), text)
    assert.equal(await button('Apply to draft').count(), 0)
    assert.deepEqual(await draft(), next)
    assert.deepEqual(sent, [])
  })

  await t.test('preview, copy, export and apply agree if the default review setting changes', async (t) => {
    const { page, button, json, draft, sent, project, refresh } = await setup(t)
    project.defaultReview = true
    await refresh()
    await button('JSON').click()
    await json.fill(JSON.stringify(source))
    await button('Preview import').click()
    await button('Apply to draft').waitFor()
    assert.equal(await page.getByText('Review required').count(), 2)
    project.defaultReview = false
    await refresh()
    await button('Copy JSON').click()
    await page.getByText('Workflow JSON copied.').waitFor()
    const copy = await page.evaluate(() => window.copied)
    assert.deepEqual(
      JSON.parse(copy).steps.map((s) => s.review),
      [true, true],
    )
    const download = page.waitForEvent('download')
    await button('Export JSON').click()
    assert.equal(await readFile(await (await download).path(), 'utf8'), copy)
    await button('Apply to draft').click()
    assert.deepEqual(
      (await draft()).steps.map((s) => s.review),
      [true, true],
    )
    assert.deepEqual(sent, [])
  })

  await t.test(
    'portable exports, keyboard validation, explicit owner mapping and no implicit launch',
    async (t) => {
      const { page, button, json, owner, draft, sent, project, refresh } = await setup(t)
      await page.locator('[name=goal]').fill('Current goal')
      await page.locator('[name=title]').fill('Current step')
      await page.locator('[name=worker]').selectOption('private-0')
      const before = await draft()
      await button('JSON').press('Enter')
      await button('Copy JSON').click()
      const copied = await page.evaluate(() => window.copied)
      assert.ok(!copied.includes('private-') && !copied.includes(before.missionId))
      assert.equal(JSON.parse(copied).steps[0].owner, 'Sam')
      const download = page.waitForEvent('download')
      await button('Export JSON').click()
      assert.equal(await readFile(await (await download).path(), 'utf8'), copied)
      await json.fill('{')
      await json.press('Control+Enter')
      await page.getByText(/Invalid JSON/).waitFor()
      await json.press('Escape')
      await button('Keep editing').click()
      assert.equal(await json.inputValue(), '{')
      const bad = structuredClone(source)
      bad.steps[1].deps = ['test']
      await json.fill(JSON.stringify(bad))
      await button('Preview import').click()
      await page.getByText(/creates a cycle/).waitFor()
      assert.equal(await json.evaluate((el) => el.selectionStart), JSON.stringify(bad).lastIndexOf('"deps"'))
      assert.equal(await button('Apply to draft').count(), 0)
      await json.fill(JSON.stringify(source))
      await page.evaluate(() => (window.denied = true))
      await button('Copy JSON').click()
      const fallback = page.getByLabel('Portable JSON')
      assert.equal(JSON.parse(await fallback.inputValue()).steps[0].deps[0], 'stage-2')
      assert.ok(
        await fallback.evaluate((el) => el.selectionStart === 0 && el.selectionEnd === el.value.length),
      )
      await fallback.press('Escape')
      assert.equal(await json.inputValue(), JSON.stringify(source))
      await json.press('Meta+Enter')
      await page.getByText(/Multiple matches/).waitFor()
      await page.getByText(/No active match/).waitFor()
      assert.equal(await owner(1).inputValue(), '')
      assert.equal(await owner(2).inputValue(), '')
      assert.deepEqual(await draft(), before)
      await owner(1).selectOption('private-0')
      project.workers[0].archived = true
      await refresh()
      await page.getByText(/Multiple matches/).waitFor({ state: 'hidden' })
      assert.equal(await owner(1).inputValue(), '')
      await owner(1).selectOption('private-1')
      await button('Apply to draft').press('Enter')
      const after = await draft()
      assert.notEqual(after.missionId, before.missionId)
      assert.ok(after.steps.every((s) => !['test', 'build', before.steps[0].id].includes(s.id)))
      assert.deepEqual(after.steps[0].deps, [after.steps[1].id])
      assert.deepEqual(
        after.steps.map((s) => s.worker),
        ['private-1', ''],
      )
      assert.equal(await button('Launch mission').isDisabled(), true)
      assert.deepEqual(sent, [])
    },
  )

  async function mappedPreview(t) {
    const ui = await setup(t, { mobile: true })
    const { page, button, json, owner } = ui
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('[name=goal]').fill('Original draft')
    const before = await ui.draft()
    await button('JSON').click()
    const text = JSON.stringify(source, null, 2)
    await json.fill(text)
    await button('Preview import').click()
    await owner(1).selectOption('private-0')
    await owner(2).selectOption('private-1')
    const picks = () => Promise.all([owner(1).inputValue(), owner(2).inputValue()])
    return { ...ui, picks, text, before, apply: button('Apply to draft') }
  }

  await t.test('failed file reads keep the reviewed JSON and both owner choices', async (t) => {
    const { page, button, json, file, apply, picks, text, draft, before, sent } = await mappedPreview(t)
    for (const [buffer, message] of [
      [Buffer.alloc(1024 * 1024 + 1), /File exceeds/],
      [Buffer.from([0xff, 0xfe]), /Could not read/],
    ]) {
      await file(buffer)
      await page.getByRole('alert').filter({ hasText: message }).waitFor()
      assert.equal(await json.inputValue(), text)
      assert.deepEqual(await picks(), ['private-0', 'private-1'])
      assert.ok(await apply.isEnabled())
    }
    // Explicit local assignments never replace the portable owner hints.
    await button('Copy JSON').click()
    await page.getByText('Workflow JSON copied.').waitFor()
    const copy = await page.evaluate(() => window.copied)
    assert.deepEqual(
      JSON.parse(copy).steps.map((s) => s.owner),
      ['Sam', 'Former'],
    )
    assert.doesNotMatch(copy, /private-[01]|Original draft/)
    const next = JSON.stringify({ ...source, goal: 'New workflow' })
    await file(Buffer.from(next))
    await page.getByText(/File opened/).waitFor()
    assert.equal(await json.inputValue(), next)
    assert.equal(await apply.count(), 0)
    await button('Preview import').click()
    assert.deepEqual(await picks(), ['', ''])
    assert.deepEqual(await draft(), before)
    assert.deepEqual(sent, [])
  })

  await t.test('a restored owner needs a fresh choice on the affected stage only', async (t) => {
    const { page, button, owner, apply, picks, project, refresh, draft, before, sent } =
      await mappedPreview(t)
    const [sam, ...others] = project.workers
    others[1].archived = false // An unrelated agent returns.
    await refresh()
    await owner(1).locator('option[value="private-2"]').waitFor({ state: 'attached' })
    assert.deepEqual(await picks(), ['private-0', 'private-1'])
    assert.ok(await apply.isEnabled())
    for (const [changed, replacement] of [
      [{ ...sam, archived: true }, 'private-2'],
      [null, ''],
      [{ ...sam, name: 'Renamed' }, 'private-2'],
    ]) {
      project.workers = [changed, ...others].filter(Boolean)
      await refresh()
      await page.locator('.missions').evaluate((panel) => (panel.scrollTop = 0))
      await button('Review stage 1').click()
      assert.ok(
        await owner(1).evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect()
          const hit = document.elementFromPoint(x + width / 2, y + height / 2)
          return document.activeElement === el && hit === el
        }),
      )
      assert.deepEqual(await picks(), ['', 'private-1'])
      assert.ok(await apply.isDisabled())
      project.workers = [sam, ...others]
      await refresh()
      await owner(1)
        .locator('option[value="private-0"]')
        .filter({ hasText: 'Sam' })
        .waitFor({ state: 'attached' })
      assert.equal(await owner(1).getAttribute('aria-invalid'), 'true')
      assert.deepEqual(await picks(), ['', 'private-1'])
      assert.ok(await apply.isDisabled())
      if (replacement) await owner(1).selectOption(replacement)
      else await button('Choose later for stage 1').click()
      assert.ok(await apply.isEnabled())
      assert.deepEqual(await picks(), [replacement, 'private-1'])
      await owner(1).selectOption('private-0')
    }
    assert.deepEqual(await draft(), before)
    assert.deepEqual(sent, [])
  })

  await t.test('Escape stays guarded when an unassigned owner picker becomes disabled', async (t) => {
    const { page, button, owner, json, project, refresh, sent } = await setup(t)
    await button('JSON').click()
    await json.fill(JSON.stringify(source))
    await button('Preview import').click()
    await owner(1).focus()
    project.workers = []
    await refresh()
    await page.getByText(/No active agents/).waitFor()
    assert.equal(await page.getByText('No review', { exact: true }).count(), 2)
    assert.ok(await button('Apply to draft').isEnabled())
    await page.keyboard.press('Escape')
    await button('Keep editing').click()
    assert.equal(await json.inputValue(), JSON.stringify(source))
    assert.deepEqual(sent, [])
  })

  await t.test(
    'keyboard recovery when all chosen owners disappear retains draft and Escape handling',
    async (t) => {
      const { page, button, apply, project, refresh, draft, before, sent } = await mappedPreview(t)
      await apply.focus()
      project.workers = []
      await refresh()
      await button('Review stage 1').waitFor()
      assert.ok(await button('Review stage 1').evaluate((el) => el === document.activeElement))
      for (const n of [1, 2]) {
        assert.ok(await apply.isDisabled())
        await button('Review stage ' + n).press('Enter')
        const later = button('Choose later for stage ' + n)
        assert.ok(await later.evaluate((el) => el === document.activeElement))
        await page.keyboard.press('Enter')
        await later.waitFor({ state: 'hidden' })
      }
      assert.ok(await apply.isEnabled())
      await page.keyboard.press('Escape')
      await button('Keep editing').click()
      assert.deepEqual(await draft(), before)
      await apply.click()
      await page.locator('[name=goal]').waitFor()
      assert.deepEqual(
        (await draft()).steps.map((s) => s.worker),
        ['', ''],
      )
      assert.deepEqual(sent, [])
    },
  )

  await t.test('320×568 dark mode, file error recovery, retry and stacked Back', async (t) => {
    const { page, button, owner, file, sent, project } = await setup(t, { mobile: true })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    const panel = page.locator('.missions')
    const scroll = () => panel.evaluate((el) => el.scrollTop)
    const fits = async () => assert.ok(await panel.evaluate((el) => el.clientWidth === el.scrollWidth))
    for (let i = 0; i < 2; i++) {
      if (i) await button('Plan').click()
      await button('JSON').click()
      await fits()
      await file(Buffer.alloc(1024 * 1024 + 1))
      await page.getByText(/File exceeds/).waitFor()
      await file(Buffer.from(JSON.stringify({ ...source, goal: 'Run ' + i })))
      await page.getByText(/File opened/).waitFor()
      await button('Preview import').click()
      await owner(1).selectOption('private-0')
      await owner(2).selectOption('private-1')
      await fits()
      await button('Apply to draft').click()
      await panel.evaluate((el) => (el.scrollTop = el.scrollHeight))
      assert.ok((await scroll()) > 0)
      await button('Launch mission').click()
      if (!i) {
        await page.getByText('Lost reply').waitFor()
        await button('Launch mission').click()
        assert.deepEqual(sent[0], sent[1])
      }
      await page.getByText('0 of 2 complete').waitFor()
      assert.equal(await scroll(), 0)
      await fits()
    }
    assert.equal(project.tasks.length, 4)
    assert.equal(sent.length, 3)
    assert.notEqual(sent[0].data.missionId, sent[2].data.missionId)
    await panel.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await page.getByRole('combobox').selectOption(project.missions[1].id)
    await page.waitForFunction(() => document.querySelector('.missions').scrollTop === 0)
    await panel.evaluate((el) => (el.scrollTop = el.scrollHeight))
    const position = await scroll()
    assert.ok(position > 0)
    await page.locator('.ms-update .ms-title').last().click()
    await button('Back').click()
    assert.equal(await scroll(), position)
  })
})
