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

test('mission turn limit in the planner, workflow tools and live progress snapshots', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for mission limit checks')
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
    const page = await browser.newPage({ viewport: { width: 1250, height: 810 } })
    page.setDefaultTimeout(4500)
    const sent = [],
      errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      await page.close()
      db.close()
      assert.deepEqual(errors, [])
    })
    const snapshot = () => c.snapshot().projects[0]
    const refresh = () => page.evaluate((p) => window.refresh(p), snapshot())
    const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
    await page.exposeFunction('action', async (type, data) => {
      sent.push({ type, data })
      if (sent.length <= failures) throw Error('Failed request ' + sent.length)
      const result = await act(type, data)
      return { result, p: snapshot() }
    })
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    await page.goto('http://127.0.0.1:49454/')
    await refresh()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const limit = page.getByLabel('Mission turn limit', { exact: true })
    const stored = (kind) =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), 'relay:missions:' + kind + ':' + p.id)
    await page.locator('[name=goal]').fill('Ship the layout')
    await page.locator('[name=title]').fill('Style the page')
    return { page, button, limit, stored, sent, act, snapshot, refresh, launch: button('Launch mission') }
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
})
