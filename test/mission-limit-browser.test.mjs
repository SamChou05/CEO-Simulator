import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Missions from './src/missions/Missions'
        import Usage from './src/usage/Usage'
        const root=createRoot(document.querySelector('.app'))
        function Fixture({p}) {
          const [child,open]=useState()
          async function act(type,data) {
            const {result,p}=await window.action(type,data)
            window.refresh(p)
            return result
          }
          return <>
            <div className="shade panel-missions" style={{display:child?'none':'flex'}}>
              <div className="modal" role="dialog">
                <Missions p={p} open={open} act={act} panel={{kind:'missions'}} close={()=>{}}/>
              </div>
            </div>
            {child?.kind==='usage' && <div className="shade panel-usage">
              <div className="modal" role="dialog">
                <Usage p={p} open={open} act={act} panel={child} close={()=>open(undefined)}/>
              </div>
            </div>}
          </>
        }
        window.refresh=p=>root.render(<Fixture p={p}/>)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div class="app"></div><script>${code('.js')}</script>`
}

test('mission planner, cross-tab edits and live turn limit snapshots', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission planner checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function setup(t, failures = 0) {
    const db = new Store(':memory:')
    const p = makeProject('Limits', null, 'main')
    p.demo = true
    p.workers = [{ id: 'sam', name: 'Sam', skin: 1, role: 'Engineer', chat: [] }]
    db.save(p)
    const c = new Coordinator(db, new EventEmitter())
    const context = await browser.newContext({ viewport: { width: 1250, height: 810 } })
    context.setDefaultTimeout(4500)
    const sent = [],
      errors = []
    t.after(async () => {
      await context.close()
      db.close()
      assert.deepEqual(errors, [])
    })
    const snapshot = () => c.snapshot().projects[0]
    const refresh = (tab) => tab.evaluate((p) => window.refresh(p), snapshot())
    const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
    await context.exposeFunction('action', async (type, data) => {
      sent.push({ type, data })
      if (sent.length <= failures) throw Error('Failed request ' + sent.length)
      const result = await act(type, data)
      return { result, p: snapshot() }
    })
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    async function newTab() {
      const tab = await context.newPage()
      tab.on('pageerror', (e) => errors.push(e.message))
      await tab.goto('http://127.0.0.1:49454/')
      await refresh(tab)
      return tab
    }
    const page = await newTab()
    const button = (name, tab = page) => tab.getByRole('button', { name, exact: true })
    const limit = page.getByLabel('Mission turn limit', { exact: true })
    const stored = (kind) =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), 'relay:missions:' + kind + ':' + p.id)
    await page.locator('[name=goal]').fill('Ship the layout')
    await page.locator('[name=title]').fill('Style the page')
    return {
      page,
      newTab,
      button,
      limit,
      stored,
      sent,
      act,
      snapshot,
      refresh: () => refresh(page),
      launch: button('Launch mission'),
    }
  }

  await t.test(
    'reject invalid input across reloads and exclude the cap from saved and imported workflows',
    async (t) => {
      const { page, button, limit, stored, sent, refresh, launch } = await setup(t)
      assert.equal(await limit.inputValue(), '')
      assert.equal((await stored('draft')).turnLimit, undefined)
      for (const value of ['-2', '1.1', '1e3', '1000001']) {
        await limit.fill(value)
        assert.ok(await launch.isDisabled())
      }
      await page.reload()
      await refresh()
      await page.getByRole('button', { name: /Enter a mission turn limit/ }).click()
      await page.locator('[name=turnLimit]:focus').waitFor()
      assert.equal(await limit.inputValue(), '1000001')
      await limit.fill('1000000')
      assert.ok(await launch.isEnabled())
      await button('Launch preview').click()
      await page.getByLabel('Try a concurrent turn cap').fill('3')
      await button('Launch preview').click()
      assert.equal((await stored('draft')).turnLimit, 1000000)
      await button('Templates').click()
      await button('Save as template').click()
      await page.getByLabel('Template name').fill('Layout')
      await button('Save template').click()
      assert.equal((await stored('templates'))[0].turnLimit, undefined)
      await button('Load').click()
      await page.getByText(/clears the mission turn limit/).waitFor()
      await button('Load template').click()
      assert.equal(await limit.inputValue(), '')
      await limit.fill('20')
      await button('JSON').click()
      const json = page.getByLabel('Workflow JSON', { exact: true })
      const portable = JSON.parse(await json.inputValue())
      assert.equal(portable.turnLimit, undefined)
      await json.fill(JSON.stringify({ ...portable, turnLimit: 2 }))
      await button('Preview import').click()
      await page
        .getByRole('alert')
        .filter({ hasText: /unknown field/ })
        .waitFor()
      await json.fill(JSON.stringify(portable))
      await button('Preview import').click()
      await page.getByText(/clears its turn limit/).waitFor()
      await page.getByLabel('Owner for stage 1').selectOption('sam')
      await button('Apply to draft').click()
      assert.equal(await limit.inputValue(), '')
      assert.deepEqual(sent, [])
      await limit.fill('0')
      await launch.click()
      await page.getByText('0 of 1 complete').waitFor()
      assert.equal(Object.hasOwn(sent[0].data, 'turnLimit'), false)
      assert.equal(await button('Manage limit').count(), 0)
    },
  )

  await t.test(
    '320×568 retry identity, exhaustion across stages and increasing the run limit through Usage',
    async (t) => {
      const { page, button, limit, stored, sent, act, snapshot, refresh, launch } = await setup(t, 2)
      await page.setViewportSize({ width: 320, height: 568 })
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark'
        document.documentElement.style.setProperty('--accent', '#ae9cff')
      })
      const fits = async () =>
        assert.ok(await page.locator('.missions').evaluate((el) => el.scrollWidth === el.clientWidth))
      await limit.click()
      // A rapid second edit must keep focus, even before the next paint.
      const focused = await button('Add stage').evaluate(async (button) => {
        button.click()
        await Promise.resolve()
        const stage = document.activeElement?.getAttribute('name')
        document.querySelector('[name=turnLimit]').focus()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        return [stage, document.activeElement?.getAttribute('name')]
      })
      assert.deepEqual(focused, ['title', 'turnLimit'])
      assert.equal((await stored('draft')).steps.length, 2)
      await page.locator('[name=title]').fill('Verify layout')
      await limit.fill('9')
      await fits()
      for (const request of [1, 2]) {
        await launch.click()
        await page.getByText('Failed request ' + request).waitFor()
      }
      assert.deepEqual(sent[0], sent[1])
      assert.equal(sent[0].data.turnLimit, 9)
      await button('9-turn limit').click()
      await page.locator('[name=turnLimit]:focus').waitFor()
      await limit.fill('1')
      const draft = await stored('draft')
      assert.notEqual(draft.missionId, sent[0].data.missionId)
      await launch.click()
      await page.getByText('1 of 1 lifetime turn').waitFor()
      assert.deepEqual(sent[2], { type: 'launchMission', data: draft })
      const [first, second] = snapshot().missions[0].steps
      await act('complete', { id: first.task })
      await refresh()
      await page.getByText('1 of 2 complete').waitFor()
      await fits()
      assert.equal(snapshot().tasks.find((t) => t.id === second.task).status, 'queued')
      await button('Manage limit').click()
      await page.getByLabel('Additional turns').fill('2')
      await button('Increase mission limit').click()
      await page.getByText('2 / 3', { exact: true }).waitFor()
      await button('Close').click()
      await page.getByText('2 of 3 lifetime turns').waitFor()
      assert.equal(snapshot().tasks.find((t) => t.id === second.task).status, 'working')
      assert.deepEqual(snapshot().usage.limits, { concurrent: 0, peer: 0, turns: 0 })
      assert.equal(sent.length, 4)
      await fits()
    },
  )

  const review = (tab) => tab.getByLabel('Require my review before completion')
  async function reviewThenLaunch({ page, button, stored, sent, launch }, draft) {
    assert.deepEqual(sent, [])
    assert.ok(!(await launch.isVisible()) || (await launch.isDisabled()))
    await button('Review updated plan').press('Enter')
    await page.locator('[name=goal]:focus').waitFor()
    assert.deepEqual(sent, [])
    assert.deepEqual(await stored('draft'), draft)
    await launch.click()
    await page.getByText(`0 of ${draft.steps.length} complete`).waitFor()
    assert.deepEqual(sent, [{ type: 'launchMission', data: draft }])
  }

  await t.test('320×568 stale Enter and local typing cannot acknowledge another tab’s goal', async (t) => {
    const fixture = await setup(t)
    const { page, newTab, stored, sent, launch, limit } = fixture
    const other = await newTab()
    await page.setViewportSize({ width: 320, height: 568 })
    await launch.focus()
    await other.locator('[name=goal]').fill('Publish the layout')
    await page.locator('[name=goal][value="Publish the layout"]').waitFor()
    await page.keyboard.press('Enter')
    assert.deepEqual(sent, [])
    await limit.fill('5')
    const draft = await stored('draft')
    assert.equal(draft.goal, 'Publish the layout')
    assert.equal(draft.turnLimit, 5)
    await reviewThenLaunch(fixture, draft)
  })

  await t.test('320×568 releasing Space cannot launch after review moves between stages', async (t) => {
    const fixture = await setup(t)
    const { page, newTab, button, stored, launch } = fixture
    await review(page).check()
    await button('Add stage').click()
    await page.locator('[name=title]').fill('Verify layout')
    const other = await newTab()
    await page.setViewportSize({ width: 320, height: 568 })
    await launch.focus()
    await page.keyboard.down('Space')
    await review(other).uncheck()
    await other.getByTitle('Verify layout').click()
    await review(other).check()
    await page.getByTitle('Verify layout').getByRole('img', { name: 'Review required' }).waitFor()
    const draft = await stored('draft')
    assert.deepEqual(
      draft.steps.map((step) => step.review),
      [false, true],
    )
    await page.keyboard.up('Space')
    await reviewThenLaunch(fixture, draft)
  })

  await t.test('a pending clear expires when the other tab edits the draft', async (t) => {
    const { page, newTab, button, stored, sent } = await setup(t)
    const other = await newTab()
    await button('Templates').click()
    await button('Clear draft').click()
    await button('Confirm clear').focus()
    await other.locator('[name=goal]').fill('Check mobile layout')
    await page.locator('[name=goal][value="Check mobile layout"]').waitFor()
    const draft = await stored('draft')
    await page.keyboard.press('Enter')
    assert.deepEqual(await stored('draft'), draft)
    assert.deepEqual(sent, [])
  })

  await t.test(
    'a stale template save keeps the name and requires explicit acceptance before saving',
    async (t) => {
      const { page, newTab, button, stored, sent } = await setup(t)
      const other = await newTab()
      await page.setViewportSize({ width: 320, height: 568 })
      await button('Templates').click()
      await button('Save as template').click()
      const name = page.getByLabel('Template name')
      const accept = button('Use updated plan')
      const save = button('Save template')
      await name.fill('Layout review')
      await review(other).check()
      await accept.waitFor()
      assert.ok(await name.evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
      assert.equal(await stored('templates'), null)
      assert.equal(await name.inputValue(), 'Layout review')
      await accept.press('Enter')
      assert.equal(await stored('templates'), null)

      // A second edit while Space is held must not activate the replacement action.
      await save.focus()
      await page.keyboard.down('Space')
      await other.locator('[name=goal]').fill('Review mobile layout')
      await accept.waitFor()
      await page.keyboard.up('Space')
      assert.equal(await stored('templates'), null)
      await accept.press('Enter')
      assert.equal(await name.inputValue(), 'Layout review')
      assert.equal(await stored('templates'), null)
      await save.press('Enter')
      const templates = await stored('templates')
      assert.equal(templates.length, 1)
      assert.equal(templates[0].name, 'Layout review')
      assert.equal(templates[0].goal, 'Review mobile layout')
      assert.equal(templates[0].steps[0].review, true)
      assert.ok(await button('Review updated plan').isVisible())
      assert.deepEqual(sent, [])
    },
  )

  await t.test(
    'a pending deletion expires on a same-ID template update without a draft change',
    async (t) => {
      const { page, newTab, button, stored, sent } = await setup(t)
      await button('Templates').click()
      await button('Save as template').click()
      await page.getByLabel('Template name').fill('Layout')
      await button('Save template').click()
      const [original] = await stored('templates')
      const other = await newTab()
      await review(other).check()
      await page.getByRole('img', { name: 'Review required' }).waitFor()
      await button('Templates (1)', other).click()
      await other.getByLabel('Workflow template', { exact: true }).selectOption(original.id)
      await button('Update', other).click()
      const draft = await stored('draft')
      await button('Delete template').click()
      await button('Confirm deletion').focus()
      await button('Update template', other).click()
      const templates = await stored('templates')
      assert.equal(templates[0].id, original.id)
      assert.equal(templates[0].steps[0].review, true)
      await page.keyboard.press('Enter')
      assert.deepEqual(await stored('templates'), templates)
      assert.deepEqual(await stored('draft'), draft)
      assert.deepEqual(sent, [])
    },
  )

  await t.test('a pending removal cannot drop a new dependency on that stage', async (t) => {
    const { page, newTab, button, stored, sent } = await setup(t)
    await button('Add parallel').click()
    await page.locator('[name=title]').fill('Verify layout')
    await page.getByTitle('Style the page').click()
    const other = await newTab()
    await button('Remove stage').click()
    await button('Confirm removal').focus()
    await other.getByTitle('Verify layout').click()
    await other.getByRole('checkbox', { name: /Stage 1/ }).check()
    await page.getByTitle('Verify layout').getByText('After stage 1').waitFor({ state: 'attached' })
    const draft = await stored('draft')
    assert.deepEqual(draft.steps[1].deps, [draft.steps[0].id])
    await page.keyboard.press('Enter')
    assert.deepEqual(await stored('draft'), draft)
    assert.deepEqual(sent, [])
  })

  for (const edit of ['Add parallel', 'typing']) {
    await t.test(`${edit} cannot overwrite review before its storage event arrives`, async (t) => {
      const { page, newTab, button, stored, sent, refresh } = await setup(t)
      const other = await newTab()
      // Hold every storage notification for this edit, including the recovery
      // copy. Wait for the draft itself before racing the event delivery.
      await page.reload()
      await page.evaluate(() => {
        const delay = (event) => {
          event.stopImmediatePropagation()
          if (event.key?.startsWith('relay:missions:draft:')) window.delayed = event
        }
        window.addEventListener('storage', delay)
        window.resumeStorage = () => {
          window.removeEventListener('storage', delay)
          window.dispatchEvent(window.delayed)
        }
      })
      await refresh()
      await review(page).waitFor()
      await review(other).check()
      await page.waitForFunction(() => !!window.delayed)
      assert.equal(await review(page).isChecked(), false)
      const draft = await stored('draft')
      assert.equal(draft.steps[0].review, true)
      if (edit === 'typing') {
        const goal = page.locator('[name=goal]')
        await goal.focus()
        await page.keyboard.press('End')
        await page.keyboard.type(' and refunds')
        const recovered = page.getByRole('textbox', { name: 'Unsaved text' })
        assert.equal(await recovered.inputValue(), draft.goal + ' and refunds')
        assert.equal(await goal.inputValue(), draft.goal)
      } else await button('Add parallel').click()
      await page.evaluate(() => window.resumeStorage())
      assert.deepEqual(await stored('draft'), draft)
      await page.getByRole('img', { name: 'Review required' }).waitFor()
      assert.deepEqual(sent, [])
    })
  }
})
