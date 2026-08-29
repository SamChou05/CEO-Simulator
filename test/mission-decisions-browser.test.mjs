import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function planner() {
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
        import { useModalFocus } from './src/ModalFocus'
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('#root'))
        const panel = { kind: 'missions', tab: 'plan' }
        const unexpected = () => { throw Error('Unexpected navigation') }
        const act = async (type, data) => {
          const { result, snapshot } = await window.dispatch(type, data)
          window.show(snapshot)
          return result
        }
        function App({snapshot}) {
          const focus = useModalFocus('panel', panel)
          return <div className="app" {...focus}>
            <div className="shade panel-missions">
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                <Missions panel={panel} p={snapshot.projects[0]} snapshot={snapshot}
                  act={act} open={unexpected} close={unexpected} />
              </div>
            </div>
          </div>
        }
        window.show = snapshot => flushSync(() => root.render(<App snapshot={snapshot} />))
        window.addEventListener('keydown', e => {
          if (e.key === 'Escape' && !e.defaultPrevented) unexpected()
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div id="root"></div><script>${code('.js')}</script>`
}

const plan = {
  missionId: 'original',
  goal: 'Ship invoices',
  steps: ['Build', 'Verify'].map((title, i) => ({
    id: 's' + i,
    title,
    worker: i ? 'Ari' : 'Sam',
    deps: i ? ['s0'] : [],
    codeDeps: [],
    context: '',
    expected: '',
    files: '',
    review: false,
  })),
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const focused = (target) => target.evaluate((el) => el === document.activeElement)
async function tabTo(page, target) {
  for (let i = 0; i < 16; i++) {
    if (await focused(target)) {
      assert.ok(
        await target.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
        }),
        'Focused control is obscured: ' + target,
      )
      return
    }
    await page.keyboard.press('Tab')
  }
  assert.fail('Unreachable by keyboard: ' + target)
}

test('mission-wide decisions require explicit review and survive races', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission decision tests')
  }
  t.after(() => browser.close())
  const body = await planner()
  async function fixture(t, mobile = false) {
    const db = new Store(':memory:')
    const p = makeProject('Invoices', '/fixture', 'main')
    p.paused = true
    p.workers = ['Sam', 'Ari'].map((id, skin) => ({ id, name: id, role: 'Engineer', skin, chat: [] }))
    p.notes = [
      {
        id: 'policy',
        at: 10,
        decision: true,
        revision: 1,
        text: 'Private invoice rule ' + 'x'.repeat(500) + ' final clause',
      },
      { id: 'temporary', at: 9, decision: true, revision: 5, text: 'Private temporary decision' },
      { id: 'shipping', at: 8, decision: true, revision: 7, text: 'Private shipping rule' },
      { id: 'old', at: 7, decision: true, revision: 9, text: 'Old decision', withdrawn: true },
      { id: 'finding', at: 6, text: 'Private finding' },
    ]
    db.save(p)
    const c = new Coordinator(db, new EventEmitter())
    const context = await browser.newContext({
      offline: true,
      viewport: mobile ? { width: 320, height: 568 } : { width: 1250, height: 810 },
    })
    const errors = [],
      sent = []
    t.after(async () => {
      await context.close()
      db.close()
      assert.deepEqual(errors, [])
    })
    context.setDefaultTimeout(10000)
    context.on('weberror', (event) => errors.push(event.error().message))
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    const action = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
    let loseReply = true
    await context.exposeFunction('dispatch', async (type, data) => {
      assert.equal(type, 'launchMission')
      sent.push(data)
      const result = await action(type, data)
      if (loseReply) {
        loseReply = false
        throw Error('Lost launch response')
      }
      return { result, snapshot: c.snapshot() }
    })
    const key = 'relay:missions:draft:' + p.id
    const refresh = (page) => page.evaluate((s) => window.show(s), c.snapshot())
    async function tab(seed = false) {
      const page = await context.newPage()
      await page.goto('https://relay.invalid/')
      if (mobile) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
      if (seed)
        await page.evaluate(([key, plan]) => localStorage.setItem(key, JSON.stringify(plan)), [key, plan])
      await refresh(page)
      return page
    }
    const page = await tab(true)
    const draft = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
    return { page, tab, draft, refresh, action, sent, db, key }
  }

  await t.test(
    'keyboard review, stale POST, withdrawal, and receipt retry after another revision',
    async (t) => {
      const { page, draft, refresh, action, sent, db } = await fixture(t, true)
      const btn = (name) => button(page, name)
      const trigger = btn('Required decisions')
      const dialog = page.getByRole('dialog', { name: 'Required decisions', exact: true })
      const launch = btn('Launch mission')
      const review = btn('Review required decisions')
      const edit = (expectedRevision) =>
        action('note', {
          id: 'policy',
          expectedRevision,
          text: 'Private updated policy ' + (expectedRevision + 1),
        })
      await tabTo(page, trigger)
      await page.keyboard.press('Enter')
      await dialog.waitFor()
      assert.match(await dialog.innerText(), /Private invoice rule/)
      assert.doesNotMatch(await dialog.innerText(), /Private finding|Old decision|final clause/)
      await tabTo(page, btn('Review v1'))
      await page.keyboard.press('Enter')
      await btn('Require v1').waitFor()
      assert.match(await dialog.innerText(), /final clause/)
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await tabTo(page, btn('Require v1'))
      await page.keyboard.press('Enter')
      await btn('Review v5').click()
      await btn('Require v5').click()
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.ok(await focused(trigger))
      assert.ok(await btn('JSON').isDisabled())
      assert.ok(await btn('Templates').isDisabled())
      assert.ok(await page.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await btn('Launch preview').click()
      await page.getByText(/Every stage requires the selected decision versions/).waitFor()
      await btn('Launch preview').click()
      const pinned = await draft()
      assert.notEqual(pinned.missionId, plan.missionId)
      assert.deepEqual(pinned.decisionRefs, [
        { id: 'policy', revision: 1 },
        { id: 'temporary', revision: 5 },
      ])
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /Private/)
      await page.getByLabel('Mission goal').fill('Ship corrected invoices')
      const before = await draft()
      assert.notEqual(before.missionId, pinned.missionId)
      assert.deepEqual(before.decisionRefs, pinned.decisionRefs)

      // The server sees the revision before this browser receives a new snapshot.
      await edit(1)
      await launch.click()
      await page
        .getByRole('alert')
        .filter({ hasText: /decision changed/i })
        .waitFor()
      assert.equal(sent[0].missionId, before.missionId)
      assert.deepEqual(await draft(), before)
      assert.equal(db.load()[0].tasks.length, 0)
      await refresh(page)
      assert.ok(!(await launch.count()) || (await launch.isDisabled()))
      await review.click()
      await btn('Review v2').click()
      await btn('Use v2').focus()
      assert.match(await dialog.innerText(), /Private invoice rule/)
      assert.match(await dialog.innerText(), /Private updated policy 2/)
      await edit(2)
      await refresh(page)
      await dialog
        .getByRole('alert')
        .filter({ hasText: /Decision changed/ })
        .waitFor()
      assert.equal(await dialog.getByRole('button', { name: /^Use v/ }).count(), 0)
      assert.deepEqual(await draft(), before)
      await btn('Back').click()
      await btn('Review v3').click()
      await btn('Use v3').click()
      await btn('Done').click()
      assert.notEqual((await draft()).missionId, before.missionId)
      await action('deleteNote', { id: 'temporary', expectedRevision: 5 })
      await refresh(page)
      assert.ok(await launch.isDisabled())
      await btn('Launch preview').click()
      await page.getByText(/Review required decisions to see the first turn estimate/).waitFor()
      assert.equal(await page.getByRole('region', { name: 'First turn estimate' }).count(), 0)
      await btn('Launch preview').click()
      await review.click()
      assert.match(await dialog.innerText(), /Withdrawn/)
      await btn('Remove v5').click()
      await btn('Review v7').click()
      await btn('Require v7').click()
      await btn('Done').click()
      const refs = [
        { id: 'policy', revision: 3 },
        { id: 'shipping', revision: 7 },
      ]
      assert.deepEqual((await draft()).decisionRefs, refs)
      assert.equal(sent.length, 1)
      await launch.click()
      await page
        .getByRole('alert')
        .filter({ hasText: /Lost launch response/ })
        .waitFor()
      assert.equal(sent[1].missionId, (await draft()).missionId)
      assert.deepEqual(sent[1].decisionRefs, refs)
      assert.doesNotMatch(JSON.stringify(sent[1]), /Private/)
      await edit(3)
      await launch.click()
      await page.locator('.ms-picker select').waitFor()
      assert.deepEqual(sent[2], sent[1])
      assert.equal(await draft(), null)
      const stored = db.load()[0]
      assert.equal(stored.missions.length, 1)
      assert.deepEqual(
        stored.tasks.map((task) => task.decisionRefs),
        [refs, refs],
      )
      await page.getByText(/2 decisions required on every stage at launch/).waitFor()
      await btn('Reuse stage layout').click()
      await page.getByText(/This mission required decisions at launch/).waitFor()
      assert.equal(await btn('Create separate draft').count(), 0)
    },
  )

  await t.test('a pin in another tab blocks replacement but preserves unsaved JSON', async (t) => {
    const { page, tab, draft, sent } = await fixture(t)
    const other = await tab()
    await button(page, 'JSON').click()
    const json = page.getByLabel('Workflow JSON', { exact: true })
    const text = (await json.inputValue()).replace(plan.goal, 'Unsaved JSON edit')
    await json.fill(text)
    await button(page, 'Preview import').click()
    await button(page, 'Apply to draft').waitFor()
    await button(other, 'Required decisions').click()
    await button(other, 'Review v1').click()
    await button(other, 'Require v1').click()
    await button(other, 'Done').click()
    await page.getByText(/This draft now requires decisions/).waitFor()
    await json.press('Control+Enter')
    assert.equal(await json.inputValue(), text)
    assert.equal(await button(page, 'Apply to draft').count(), 0)
    assert.equal(await button(page, 'Preview replacement').count(), 0)
    await page.keyboard.press('Escape')
    await button(page, 'Discard edits').click()
    await button(page, 'Review updated plan').click()
    assert.ok(await button(page, 'JSON').isDisabled())
    assert.equal((await draft()).goal, plan.goal)
    assert.deepEqual((await draft()).decisionRefs, [{ id: 'policy', revision: 1 }])
    await button(page, 'Required decisions').click()
    await button(page, 'Review v5').click()
    await button(page, 'Require v5').focus()
    await other.getByLabel('Mission goal').fill('Edited elsewhere')
    await page
      .getByText(/Draft changed\./)
      .first()
      .waitFor()
    assert.equal(await button(page, 'Require v5').count(), 0)
    await page.keyboard.press('Enter')
    assert.equal((await draft()).goal, 'Edited elsewhere')
    assert.deepEqual((await draft()).decisionRefs, [{ id: 'policy', revision: 1 }])
    assert.deepEqual(sent, [])
  })

  await t.test('a pinned draft survives reload and closes an older template confirmation', async (t) => {
    const { page, tab, draft, sent, refresh } = await fixture(t)
    const other = await tab()
    await button(page, 'Templates').click()
    await button(page, 'Save as template').click()
    await page.getByLabel('Template name').fill('Old plan')
    await button(page, 'Save template').focus()
    await button(other, 'Required decisions').click()
    await button(other, 'Review v7').click()
    await button(other, 'Require v7').click()
    await button(other, 'Done').click()
    await button(page, 'Save template').waitFor({ state: 'hidden' })
    assert.ok(await button(page, 'Templates').isDisabled())
    const pinned = await draft()
    await page.reload()
    await refresh(page)
    assert.deepEqual(await draft(), pinned)
    await button(page, '1 decision required on every stage').click()
    await button(page, 'Remove v7').click()
    await button(page, 'Done').click()
    assert.ok(await button(page, 'JSON').isEnabled())
    assert.ok(await button(page, 'Templates').isEnabled())
    assert.equal((await draft()).decisionRefs, undefined)
    assert.notEqual((await draft()).missionId, pinned.missionId)
    assert.deepEqual(sent, [])
  })

  await t.test('a damaged pin fails closed and can be explicitly discarded', async (t) => {
    const { page, draft, sent, key, refresh } = await fixture(t)
    const broken = { ...plan, decisionRefs: [{ id: 'policy', revision: '1' }] }
    await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [key, broken])
    await page.reload()
    await refresh(page)
    await button(page, 'Discard unreadable draft').click()
    assert.equal(await button(page, 'Launch mission').count(), 0)
    assert.deepEqual(await draft(), broken)
    await button(page, 'Confirm discard').click()
    await button(page, 'Launch mission').waitFor()
    assert.ok(await button(page, 'Launch mission').isDisabled())
    assert.equal(await draft(), null)
    assert.deepEqual(sent, [])
  })
})
