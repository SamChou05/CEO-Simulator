import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { checkAlerts } from '../server/checks/requirements.mjs'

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
        function Shell({p}) {
          const focus = useModalFocus('panel', panel)
          return <div {...focus} className="app">
            <div className="shade panel-missions">
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                <Missions p={p} panel={panel} open={next => window.routes.push(next)}
                  act={unexpected} close={unexpected} snapshot={{online:true,signedIn:true,projects:[p]}}/>
              </div>
            </div>
          </div>
        }
        window.render = p => flushSync(() => root.render(<Shell p={p}/>))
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

const issue = (id, kind, task, worker, title) => ({ id, kind, task, worker, title, at: 1 })

function project() {
  const task = (id, worker, status, deps = []) => ({ id, worker, status, deps, title: id, at: 1 })
  const external = task('deployment', 'Ari', 'blocked')
  const stages = [
    task('build', 'Bo', 'waiting', [external.id]),
    task('migration', 'Cy', 'waiting', [external.id]),
    ...Array.from({ length: 6 }, (_, i) => task('suite' + i, 'Cy', 'waiting', ['build', 'migration'])),
    {
      ...task('lint', 'Dee', 'waiting'),
      requireCheck: true,
      checkRuns: [{ id: 'run', status: 'failed', endedAt: 2 }],
    },
    task('review', 'Ed', 'queued'),
    task('publish', 'Ed', 'queued'),
    task('cleanup', 'Fran', 'interrupted'),
    task('notes', 'Bo', 'completed'),
    task('archive', 'Cy', 'cancelled'),
  ]
  return {
    id: 'project',
    name: 'Staged release',
    branch: 'main',
    workers: ['Ari', 'Bo', 'Cy', 'Dee', 'Ed', 'Fran'].map((name, skin) => ({
      id: name,
      name,
      skin,
      chat: [],
      queuePaused: name === 'Ed',
    })),
    missions: [
      { id: 'ship', goal: 'Ship the release', at: 1, steps: stages.map(({ id }) => ({ id, task: id })) },
    ],
    tasks: [external, ...stages],
    messages: [],
    issues: [
      issue('grant', 'permission', 'deployment', 'Ari', 'Approve ' + 'deployment'.repeat(15)),
      issue('resume', 'interrupted', 'cleanup', 'Fran', 'Inspect interruption'),
    ],
  }
}

async function tabTo(page, target) {
  for (let i = 0; i < 18; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  assert.fail('Tab did not reach ' + target)
}

test('mission progress groups the actions behind a long run and updates live', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission progress checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const p = project()
  const refresh = () =>
    page.evaluate((p) => window.render(p), { ...p, issues: [...p.issues, ...checkAlerts(p)] })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await refresh()
  const toggle = (count) => page.getByRole('button', { name: 'Review blockers (' + count + ')', exact: true })
  const panel = page.getByRole('region', { name: 'Mission blockers' })
  const actions = panel.getByRole('button')
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  const open = async (label, target) => {
    const button = panel.getByRole('button', { name: label })
    assert.equal(await button.count(), 1)
    await button.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [target])
  }

  const header = await toggle(4).innerText()
  for (const item of ['12 stages affected', 'Permission', 'Paused queue', 'Check', 'Interrupted'])
    assert.ok(header.includes(item), item + ' missing from the collapsed breakdown')
  const description = await toggle(4).evaluate((el) =>
    el
      .getAttribute('aria-describedby')
      .split(' ')
      .map((id) => document.getElementById(id).textContent)
      .join(' '),
  )
  assert.match(description, /12 stages affected.*Permission/)
  await tabTo(page, toggle(4))
  await page.keyboard.press('Enter')
  assert.ok(await focused(panel))
  assert.equal(await actions.count(), 4)
  await page.keyboard.press('Tab')
  assert.ok(await focused(actions.first()))
  assert.ok(
    await panel.evaluate((el) =>
      [el.closest('.missions'), el, ...el.querySelectorAll('button')].every((node) => {
        const { left, right } = node.getBoundingClientRect()
        return left >= 0 && right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1
      }),
    ),
    'The phone layout must keep every action within the dialog',
  )

  // Two branches and six diamond descendants all wait for one external grant.
  await open(/Review permission.*8 stages affected/i, { kind: 'issue', id: 'grant' })
  await open(/Review check/i, { kind: 'task', id: 'lint', tab: 'checks' })
  await open(/Open paused queue.*2 stages affected/i, { kind: 'thread', id: 'Ed' })
  await open(/Interrupted/i, { kind: 'issue', id: 'resume' })
  await refresh()
  assert.ok(await focused(panel.getByRole('button', { name: /Interrupted/ })))

  // If an issue clears in another tab, preserve a useful next Tab target.
  p.issues = p.issues.filter((i) => i.id !== 'resume')
  p.tasks.find((t) => t.id === 'cleanup').status = 'completed'
  await refresh()
  assert.ok(await focused(panel))
  await page.keyboard.press('Tab')
  assert.ok(await focused(actions.first()))
  await page.keyboard.press('Escape')
  assert.ok(await focused(toggle(3)))
  assert.ok(await panel.isHidden())

  // Just above the mobile breakpoint, extra schedule and limit rows must
  // not leave the next keyboard target inside a zero-height graph.
  await page.setViewportSize({ width: 761, height: 571 })
  p.missions[0].turnLimit = 9
  p.missions[0].schedule = { id: 'weekly', first: '2025-02-05', through: '2025-02-06' }
  p.missionSchedules = [{ id: 'weekly' }]
  await refresh()
  await toggle(3).press('Enter')
  await actions.last().focus()
  await page.keyboard.press('Tab')
  const graph = page.getByRole('group', { name: 'Stage dependencies' })
  assert.ok(
    await graph.evaluate((el) => {
      const card = document.activeElement
      if (!el.contains(card)) return false
      const { top, bottom } = card.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return top >= Math.max(0, box.top) - 1 && bottom <= Math.min(box.bottom, innerHeight) + 1
    }),
    'Tab from the final action should reveal the focused stage',
  )
  await toggle(3).press('Enter')

  // Two ready stages now share a single mission budget decision.
  await page.setViewportSize({ width: 1260, height: 810 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  const root = 'mission:ship'
  const reason = 'Mission turn limit reached'
  for (const w of p.workers) w.queuePaused = false
  for (const t of p.tasks) if (['blocked', 'interrupted', 'queued'].includes(t.status)) t.status = 'completed'
  p.tasks
    .find((t) => t.id === 'lint')
    .checkRuns.push({ id: 'retry', status: 'running', worker: 'Dee', name: 'Lint' })
  const held = p.tasks.filter((t) => ['build', 'migration'].includes(t.id))
  for (const t of held) t.status = 'queued'
  p.issues = [issue('budget:' + root, 'budget', 'build', 'Bo', 'Review mission limit')]
  const hold = { reason, root, kind: 'mission', mission: 'ship' }
  p.usage = {
    roots: [{ root: 'task:notes', total: 9 }],
    waits: held.map(({ worker, id: task }) => ({ ...hold, worker, task })),
  }
  await refresh()
  assert.match(await toggle(1).innerText(), /8 stages affected\s+Turn limit/)
  await toggle(1).press('Space')
  await open(/Review budget/i, { kind: 'usage', id: 'budget:' + root })

  // The budget alert alone is insufficient after the live denials disappear.
  // Running checks, ordinary capacity waits and terminal work need no decision.
  p.missions[0].turnLimit = 15
  p.usage.waits = [{ task: 'build', worker: 'Bo', kind: 'capacity', reason: 'Waiting for a slot' }]
  await refresh()
  assert.ok(await panel.isHidden())
  assert.ok(await focused(page.getByRole('button', { name: 'Graph', exact: true })))
  assert.equal(await page.getByRole('button', { name: /Review blockers/ }).count(), 0)
  await page.getByRole('button', { name: 'View check', exact: true }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
    { kind: 'task', id: 'lint', tab: 'checks', source: 'retry' },
  ])
  for (const task of p.tasks) if (task.status !== 'cancelled') task.status = 'completed'
  await refresh()
  await page.getByText('13 of 14 complete', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /Review blockers/ }).count(), 0)
  assert.deepEqual(errors, [])
})
