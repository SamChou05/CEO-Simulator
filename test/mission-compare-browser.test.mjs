import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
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
        const panel = {kind:'missions'}
        window.routes = []
        const unexpected = () => { throw Error('Unexpected action') }
        function Shell({p, other}) {
          const focus = useModalFocus('panel', panel)
          return <div {...focus} className="app">
            <div className="shade panel-missions">
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                <Missions p={p} panel={panel} open={next => window.routes.push(next)}
                  act={unexpected} close={unexpected} snapshot={{online:true,signedIn:true,projects:[p,other]}}/>
              </div>
            </div>
          </div>
        }
        window.render = ([p, other]) => flushSync(() => root.render(<Shell p={p} other={other}/>))
        window.addEventListener('keydown',e=>{ if(e.key==='Escape'&&!e.defaultPrevented)unexpected() })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const body = '<!doctype html><style>' + output('.css') + '</style><div id="root"></div>'
  await page.route('https://relay.invalid/', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://relay.invalid/')
  await page.addScriptTag({ content: output('.js') })
}

const at = Date.UTC(2026, 2, 4)
const buildStep = '5da5ae97-b2fb-4c26-bb6c-5542af386e6f'
const publishStep = '24546124-e98a-4ecc-b600-26e028c46bad'
const auditStep = 'dbf35741-fbfb-4133-9a20-006594ec7514'

function project(id) {
  const tasks = []
  const missions = ['current', 'prior', 'other'].map((mission) => {
    const steps = []
    function stage(step, title, worker, status, deps = []) {
      const task = 'mission:' + mission + ':' + step
      steps.push({ id: step, task })
      tasks.push({
        id: task,
        mission,
        step,
        worker,
        status,
        title,
        deps,
        at,
        context: '',
        files: '',
        expected: '',
        codeDeps: [],
        result: status === 'completed' ? 'Private answer' : undefined,
      })
      return task
    }
    if (mission === 'other') stage(auditStep, 'Audit ' + 'modules'.repeat(25), 'Cy', 'failed')
    else {
      const current = mission === 'current'
      const build = stage(buildStep, 'Build', current ? 'Bo' : 'Ari', current ? 'interrupted' : 'completed')
      stage(publishStep, 'Publish', 'Cy', current ? 'waiting' : 'completed', [build])
    }
    return { id: mission, goal: 'Prepare release', at, steps }
  })
  return {
    id,
    name: id,
    cwd: '/' + id,
    branch: 'main',
    missions,
    tasks,
    issues: [],
    messages: [],
    workers: ['Ari', 'Bo', 'Cy'].map((name, skin) => ({
      id: name,
      name: id === 'local' ? name : 'Remote ' + name,
      skin,
      chat: [],
    })),
  }
}

async function tabTo(page, target) {
  for (let i = 0; i < 20; i++) {
    if (await target.evaluate((el) => document.activeElement === el)) {
      assert.ok(
        await target.evaluate((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
        }),
        'Tab should reveal the focused control',
      )
      return
    }
    await page.keyboard.press('Tab')
  }
  assert.fail('Tab did not reach ' + target)
}

async function checkLayout(panel) {
  assert.ok(
    await panel.evaluate((el) =>
      [el.closest('.missions'), el, ...el.querySelectorAll('button, select')].every((node) => {
        const { left, right } = node.getBoundingClientRect()
        return left >= -1 && right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1
      }),
    ),
    'Comparison controls must fit the panel',
  )
}

test('compare exact mission runs with the keyboard and follow local task links', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission comparison checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const p = project('local')
  const other = project('remote')
  const refresh = (local = p, alternate = other) =>
    page.evaluate((args) => window.render(args), [local, alternate])
  const toggle = page.getByRole('button', { name: 'Compare runs', exact: true })
  const panel = page.getByRole('region', { name: 'Compare runs', exact: true })
  const picker = panel.getByRole('combobox', { name: 'Compare with', exact: true })
  const mission = page.getByRole('combobox', { name: 'Mission', exact: true })
  const focused = (target) => target.evaluate((el) => el === document.activeElement)
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.style.setProperty('--accent', '#ae9cff')
  })
  await refresh({ ...p, missions: p.missions.slice(0, 1) })
  assert.equal(await toggle.count(), 0)
  await refresh()
  assert.ok(await panel.isHidden())
  assert.equal(new Set(await mission.locator('option').allTextContents()).size, 3)
  await tabTo(page, toggle)
  await page.keyboard.press('Enter')
  assert.ok(await focused(picker))
  assert.equal(await picker.inputValue(), '')
  const options = await picker.evaluate((el) =>
    [...el.options].filter((o) => o.value).map((o) => [o.value, o.label]),
  )
  assert.deepEqual(options.map(([id]) => id).sort(), ['other', 'prior'])
  assert.notEqual(
    options[0][1],
    options[1][1],
    'Runs with the same goal and launch time must be distinguishable',
  )
  // Native select type-ahead chooses the first numbered run.
  await picker.press('r')
  assert.equal(await picker.inputValue(), 'prior')
  const comparison = await panel.innerText()
  for (const item of ['Bo', 'Ari', 'Interrupted', 'Completed', 'Owner changed'])
    assert.ok(comparison.includes(item), item + ' absent from run comparison')
  assert.doesNotMatch(comparison, /Remote|Private/)
  await checkLayout(panel)
  await panel
    .locator('summary')
    .filter({ hasText: /1 blocker/ })
    .press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
    { kind: 'task', id: 'mission:current:' + buildStep },
  ])
  for (const [side, id] of [
    ['this', 'current'],
    ['other', 'prior'],
  ]) {
    const target = panel.getByRole('button', { name: 'Open ' + side + ' run stage 1 Build', exact: true })
    await picker.focus()
    await tabTo(page, target)
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
      { kind: 'task', id: 'mission:' + id + ':' + buildStep },
    ])
  }
  assert.equal(await mission.inputValue(), 'current')
  const buildTask = p.tasks.find((t) => t.mission === 'current' && t.step === buildStep)
  buildTask.checkRuns = [{ id: 'specific-check', worker: 'Bo', status: 'failed' }]
  await refresh()
  assert.equal(await picker.inputValue(), 'prior')
  await panel.getByRole('button', { name: 'Last check failed · this run stage 1 Build' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
    { kind: 'task', id: buildTask.id, tab: 'checks', source: 'specific-check' },
  ])
  await page.keyboard.press('Escape')
  assert.ok(await focused(toggle))
  assert.ok(await panel.isHidden())

  await page.setViewportSize({ width: 1250, height: 810 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.style.removeProperty('--accent')
  })
  await toggle.press('Space')
  await picker.selectOption('other')
  assert.match(await panel.innerText(), /Shown separately/)
  assert.doesNotMatch(await panel.innerText(), /Owner changed/)
  await checkLayout(panel)
  const longer = structuredClone(p)
  for (let i = 1; i <= 4; i++) {
    const id = 'extra-' + i
    longer.missions[2].steps.push({ id, task: id })
    longer.tasks.push({
      id,
      mission: 'other',
      step: id,
      worker: 'Cy',
      title: 'Extra',
      status: 'queued',
      deps: [],
    })
  }
  await refresh(longer)
  await panel.locator('summary').filter({ hasText: 'More stages from other run' }).press('Enter')
  await panel.getByRole('button', { name: 'Open other run stage 5 Extra' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [{ kind: 'task', id: 'extra-4' }])
  await refresh()
  await picker.selectOption('prior')
  await panel.getByRole('button', { name: 'Open other run stage 1 Build' }).focus()
  await refresh({ ...p, missions: p.missions.filter((m) => m.id !== 'prior') })
  assert.match(await panel.innerText(), /Comparison run unavailable/)
  assert.ok(await focused(picker))
  assert.notEqual(await picker.inputValue(), 'other')
  assert.doesNotMatch(await panel.innerText(), /Ari|Audit/)
  // A removed run must not be silently rebound on a later snapshot.
  await refresh()
  assert.equal(await picker.inputValue(), '')
  assert.equal(await panel.getByRole('button', { name: /Open other run/ }).count(), 0)

  // A tall header on the narrowest two-pane layout still allows keyboard
  // access to the final stage. Removing the last available alternative
  // should leave a working Escape target even after the opener disappears.
  await page.setViewportSize({ width: 761, height: 571 })
  p.missions[0].turnLimit = 9
  p.missions[0].schedule = { id: 'weekly', first: '2026-03-03', through: '2026-03-04' }
  p.missionSchedules = [{ id: 'weekly' }]
  await refresh()
  await picker.selectOption('prior')
  await picker.focus()
  await tabTo(page, panel.getByRole('button', { name: 'Open other run stage 2 Publish' }))
  assert.ok(await panel.evaluate((el) => el.scrollTop > 0))
  await checkLayout(panel)
  await refresh({ ...p, missions: [p.missions[0]] })
  assert.match(await panel.innerText(), /No other runs available/)
  assert.ok(await focused(picker))
  await page.keyboard.press('Escape')
  assert.ok(await focused(mission))
  assert.ok(await panel.isHidden())

  // Identical run and task IDs in another repository do not carry the selection.
  await refresh()
  await toggle.press('Enter')
  await picker.selectOption('prior')
  await refresh(other, p)
  assert.ok(await panel.isHidden())
  await toggle.press('Enter')
  assert.equal(await picker.inputValue(), '')
  assert.deepEqual(await page.evaluate(() => window.routes), [])
  assert.deepEqual(errors, [])
})
