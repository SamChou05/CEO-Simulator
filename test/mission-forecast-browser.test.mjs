import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function planner() {
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('#root'))
      window.sent=[]
      window.update=([p,plan,workspaceCapacity])=>{
        if(plan)localStorage.setItem('relay:missions:draft:'+p.id,JSON.stringify(plan))
        root.render(<div className="app"><div className="shade panel-missions">
          <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
            <Missions panel={{kind:'missions'}} p={p} snapshot={{online:true,signedIn:true,workspaceCapacity}}
              act={async (type,data)=>{window.sent.push({type,data});throw Error('Fixture launch')}}
              open={()=>{}} close={()=>{}}/>
          </div>
        </div></div>)
      }
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const part = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${part('.css')}</style><div id="root"></div><script>${part('.js')}</script>`
}

const ids = ['Kai', 'Dee', 'Lee', 'Jo']
const project = {
  id: 'preview',
  name: 'Orbit',
  cwd: '/synthetic',
  workers: ids.map((id, skin) => ({ id, name: id, skin, role: 'Engineer', chat: [] })),
  tasks: [{ id: 'q', worker: 'Lee', title: 'Earlier task', status: 'queued', files: 'test' }],
  issues: [],
  messages: [],
  usage: {
    workers: ids.map((worker) => ({ worker, active: false })),
    limits: { concurrent: 1, turns: 4, peer: 0 },
  },
}
const steps = ['Build form', 'Write docs', 'Add tests', 'Check form', 'Inspect styles'].map((title, i) => ({
  id: 's' + i,
  title,
  worker: ids[i % 4],
  context: '',
  expected: '',
  files: 'area/' + i,
  review: i === 0,
  deps: i === 3 ? ['s0'] : [],
  codeDeps: i === 3 ? ['s0'] : [],
}))
const plan = { missionId: 'draft', goal: 'Add pricing', steps }

test('local cap changes affect estimates only in a real planner', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium to run planner checks')
  }
  t.after(() => browser.close())
  const body = await planner()
  for (const [width, height] of [
    [1250, 810],
    [800, 580],
    [320, 568],
  ])
    await t.test(width + 'px', async (t) => {
      const page = await browser.newPage({ viewport: { width, height } })
      page.setDefaultTimeout(3500)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      t.after(async () => {
        await page.close()
        assert.deepEqual(errors, [])
      })
      await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
      await page.goto('http://127.0.0.1:49453/')
      if (width < 500)
        await page.evaluate(() => {
          document.documentElement.dataset.theme = 'dark'
          document.documentElement.style.setProperty('--accent', '#ae9cff')
        })
      const render = (...args) => page.evaluate((args) => window.update(args), args)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const toggle = button('Launch preview')
      await render(project, plan)
      await toggle.press('Space')
      const panel = page.getByRole('region', { name: 'First turn estimate' })
      const cap = panel.getByLabel('Try a concurrent turn cap')
      const status = panel.getByRole('status')
      const list = panel.getByRole('listitem')
      const focusedTitle = async (expected) => {
        const title = page.locator('[name=title]:focus')
        await title.waitFor()
        assert.equal(await title.inputValue(), expected)
        assert.ok(
          await title.evaluate((el) => {
            const { top, bottom } = el.getBoundingClientRect()
            const planner = el.closest('.missions')
            return (
              top >= planner.getBoundingClientRect().top &&
              bottom <= planner.querySelector('.ms-footer').getBoundingClientRect().top
            )
          }),
        )
      }
      await status.getByText('1 of 5 could start').waitFor()
      assert.equal(await list.count(), 4)
      assert.match(await list.nth(1).innerText(), /Needs a free slot/)
      assert.match(await list.nth(2).innerText(), /Lee · 1 queued/)
      assert.match(await list.nth(3).innerText(), /After stage 1 · review 1 · verify commit/)
      await cap.fill('2')
      await cap.press('Enter')
      await status.getByText(/Trial · 2 of 5 could start · Current estimate 1/).waitFor()
      assert.match(await list.nth(1).innerText(), /Could start · Needs a free slot at current cap/)
      const summary = page.locator('.ms-preview-summary')
      assert.match(await summary.innerText(), /1 of 1 slot free/)

      // A trial changes only this project's cap. A full workspace still
      // holds ready stages, even if the saved project cap is unlimited.
      const ready = { ...project, tasks: [] }
      const full = { limit: 3, revision: 1, occupied: 3, connecting: 1 }
      const unlimited = structuredClone(ready)
      unlimited.usage.limits.concurrent = 0
      await render(ready, null, full)
      await status.getByText(/Trial · 0 of 5 could start · Current estimate 0/).waitFor()
      assert.match(await summary.innerText(), /0 of 3 workspace slots free/)
      assert.match(await list.first().innerText(), /Needs a workspace slot/)
      const details = page.getByRole('region', { name: 'Launch details' })
      assert.match(await details.innerText(), /3 occupied \(1 connecting\)[\s\S]*Overview/)
      assert.match(await panel.innerText(), /Projects rotate.*No workspace slot is reserved/)
      assert.equal(await cap.inputValue(), '2')
      assert.ok(await button('Launch mission').isEnabled())
      await cap.fill('0')
      await render(unlimited, null, full)
      await panel.getByPlaceholder('No cap', { exact: true }).waitFor()
      assert.match(await summary.innerText(), /0 of 3 workspace slots free/)
      assert.match(await status.innerText(), /0 free slots\s+Trial · 0 of 5 could start · Current estimate 0/)
      assert.ok(
        await summary.evaluate((el) =>
          [el, el.closest('.ms-footer'), el.closest('.ms-footer').querySelector('.ms-preview-details')].every(
            (node) => node.scrollWidth <= node.clientWidth + 1,
          ),
        ),
      )

      await render(unlimited, null, { ...full, limit: 1, revision: 2 })
      await details.getByText(/Submitted turns keep their slots/).waitFor()
      assert.match(await summary.innerText(), /0 of 1 workspace slot free/)
      assert.match(await status.innerText(), /Trial · 0 of 5 could start/)

      // The connecting turn is already included in occupied. A live release
      // elsewhere frees two slots without resetting the local project trial.
      const available = { ...full, revision: 3, occupied: 1 }
      await render(unlimited, null, available)
      await status.getByText(/Trial · 2 of 5 could start · Current estimate 2/).waitFor()
      assert.match(await summary.innerText(), /2 of 3 workspace slots free/)
      assert.match(await list.nth(2).innerText(), /Needs a workspace slot/)
      await render(ready, null, available)
      await status.getByText(/Trial · 2 of 5 could start · Current estimate 1/).waitFor()
      assert.match(await summary.innerText(), /1 of 1 slot free/)
      assert.match(await details.innerText(), /Workspace · 1 occupied \(1 connecting\)/)
      await render({ ...ready, demo: true }, null, full)
      await status.getByText(/Trial · 3 of 5 could start/).waitFor()
      assert.doesNotMatch(await summary.innerText(), /workspace slots/i)
      assert.doesNotMatch(await details.innerText(), /Workspace ·|workspace limit in Overview/)
      await cap.fill('1.5')
      assert.equal(await cap.getAttribute('aria-invalid'), 'true')
      await cap.fill('0')
      await render({ ...project, usage: undefined })
      await status.getByText(/Availability unknown/).waitFor()
      await render({ ...project, tasks: [] })
      await status.getByText(/Trial · 3 of 5 could start/).waitFor()
      await button('Reset').press('Enter')
      assert.equal(await cap.inputValue(), '')
      assert.ok(await cap.evaluate((el) => document.activeElement === el))
      await cap.fill('2')
      await cap.press('Escape')
      assert.ok(await toggle.evaluate((el) => document.activeElement === el))
      await toggle.press('Enter')
      assert.equal(await cap.inputValue(), '')
      await list.first().getByRole('button').press('Enter')
      await focusedTitle('Build form')
      await toggle.press('Space')
      await button('Show all 5 stages').press('Space')
      assert.equal(await list.count(), 5)
      assert.ok(
        await list
          .last()
          .getByRole('button')
          .evaluate((el) => document.activeElement === el),
      )
      assert.ok(await panel.evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
      await page.keyboard.press('Enter')
      await focusedTitle('Inspect styles')
      await toggle.press('Enter')
      await cap.fill('0')
      assert.deepEqual(await page.evaluate(() => window.sent), [])
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem('relay:missions:draft:preview'))),
        plan,
      )
      await button('Launch mission').click()
      await page.getByText('Fixture launch').waitFor()
      assert.deepEqual(await page.evaluate(() => window.sent), [{ type: 'launchMission', data: plan }])

      if (width === 320) {
        await page.reload()
        const many = Array.from({ length: 50 }, (_, i) => ({
          ...steps[0],
          id: 'stage' + i,
          title: 'Stage ' + (i + 1) + ' ' + 'x'.repeat(120),
        }))
        await render(project, { ...plan, steps: many })
        await toggle.press('Space')
        assert.equal(await list.count(), 4)
        await button('Show all 50 stages').press('Enter')
        assert.equal(await list.count(), 50)
        assert.ok(
          await list
            .nth(4)
            .getByRole('button')
            .evaluate((el) => document.activeElement === el),
        )
        assert.ok(await panel.evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
        await list.last().getByRole('button').press('Enter')
        await focusedTitle(many[49].title)
        assert.deepEqual(await page.evaluate(() => window.sent), [])
      }
    })
})
