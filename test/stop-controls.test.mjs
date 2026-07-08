import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { checkStopTarget } from '../server/stop.mjs'

function snapshot(id, { worker, status, turn }, unrelatedTurn = 'background') {
  const workers = ['Nova', 'Pip', 'Fern'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Engineer',
    chat: [],
  }))
  const task = { id, worker, status, title: 'Review session expiry', at: 1000, deps: [] }
  // A queued assignment can belong to someone busy with a different task.
  const owner = workers.find((w) => w.id === worker)
  owner.run = turn ? { task: id, turn } : { task: 'other', turn: unrelatedTurn }
  return {
    id: 'project',
    name: 'Orchard',
    cwd: '/fixture',
    branch: 'main',
    workers,
    issues: [],
    events: [],
    messages: [],
    notes: [],
    tasks: turn ? [task] : [task, { ...task, id: 'other', status: 'working', title: 'Unrelated work' }],
  }
}

test('task cancellation and reassignment require a fresh review when the target changes', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the task confirmation test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('main'))
        window.calls = []
        window.closedPanels = 0
        const act = async (type, data) => window.calls.push({type, ...data})
        const close = () => window.closedPanels++
        window.show = p => flushSync(() => root.render(
          <Details p={p} panel={{kind:'task', id:p.tasks[0].id}} act={act} close={close}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent('<main></main>')
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const render = (p) => page.evaluate((p) => window.show(p), p)
  const calls = () => page.evaluate(() => window.calls)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const warning = page.getByText('The assignment changed. Review it again.', { exact: true })
  const working = { worker: 'Nova', status: 'working', turn: 'first' }
  const queued = { worker: 'Nova', status: 'queued' }
  const changes = [
    ['cancel', working, { ...working, turn: 'replacement' }],
    ['cancel', queued, { ...queued, status: 'waiting' }],
    ['reassign', queued, { ...queued, worker: 'Fern' }],
    ['reassign', working, { ...working, turn: 'replacement' }],
  ]
  for (const [i, [type, before, after]] of changes.entries()) {
    const id = 'task-' + i
    const move = type === 'reassign'
    const confirm = button(move ? 'Reassign task' : 'Confirm cancellation')
    const review = async () => {
      await button(move ? 'Reassign' : 'Cancel task').click()
      if (move) await page.getByLabel('Reassign to').selectOption('Pip')
      assert.ok(await confirm.isEnabled())
    }
    const stale = snapshot(id, before)
    await render(stale)
    await review()
    await render(snapshot(id, after))
    await warning.waitFor()
    assert.equal(await confirm.count(), 0)
    // Returning to the old owner or state cannot revive a discarded review.
    await render(stale)
    assert.equal(await confirm.count(), 0, 'An invalidated confirmation must stay closed')
    await render(snapshot(id, after))
    assert.equal((await calls()).length, i)
    assert.equal(await page.evaluate(() => window.closedPanels), i)

    await review()
    // Another snapshot or another task's turn does not invalidate this review.
    const current = snapshot(id, after, 'new-background')
    await render(current)
    await confirm.click()
    await page.waitForFunction((count) => window.closedPanels === count, i + 1)
    const recorded = await calls()
    assert.equal(recorded.length, i + 1)
    const action = recorded.at(-1)
    assert.equal(action.type, type)
    assert.equal(action.id, id)
    assert.equal(action.expectedStatus, after.status)
    assert.equal(action.expectedWorker, after.worker)
    assert.equal(action.expectedTurnId, after.turn ?? null)
    if (move) assert.equal(action.worker, 'Pip')
    const owner = current.workers.find((w) => w.id === after.worker)
    assert.doesNotThrow(() => checkStopTarget(owner, current.tasks[0], action))
    // The same values also protect a request that raced a server-side change.
    const previous = stale.workers.find((w) => w.id === before.worker)
    assert.throws(() => checkStopTarget(previous, stale.tasks[0], action), /changed/)
  }
  assert.deepEqual(errors, [])
})
