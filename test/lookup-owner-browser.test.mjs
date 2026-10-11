import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('a brief lookup links only to its recorded task attempt across retries and reassignment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const ref = { project: 'docs', worker: 'author', at: 15, id: 'look' }
  const panel = { kind: 'brief', lookupEvent: ref }
  const entry = { id: 'rule', at: 2, revision: 1, kind: 'decision', truncated: false }
  const first = {
    id: 'original',
    worker: ref.worker,
    turn: 'turn',
    accountId: 'work',
    startedAt: 10,
    endedAt: 20,
    status: 'completed',
    cwd: '/fixture',
  }
  const task = {
    id: 'release',
    title: 'Check ' + 'a'.repeat(70),
    status: 'completed',
    worker: 'editor',
    at: 5,
    deps: [],
    attempts: [
      first,
      { ...first, id: 'retry', turn: 'retry-turn', status: 'interrupted', startedAt: 30, endedAt: 40 },
      // The same native turn ID on another account is not the same Relay attempt.
      { ...first, id: 'new', worker: 'editor', accountId: 'default', startedAt: 50, endedAt: 60 },
    ],
  }
  const event = {
    id: ref.id,
    kind: 'lookup',
    at: ref.at,
    worker: ref.worker,
    text: 'Brief lookup',
    lookup: { project: ref.project, entries: [entry] },
    lookupOwner: { task: task.id, attempt: first.id, turn: first.turn, accountId: first.accountId },
  }
  const p = {
    id: ref.project,
    name: 'Docs',
    cwd: first.cwd,
    branch: 'main',
    workers: [first.worker, task.worker].map((id, skin) => ({
      id,
      skin,
      name: 'QA',
      role: 'Engineer',
      chat: [],
      accountId: skin ? 'default' : 'work',
    })),
    issues: [],
    messages: [],
    tasks: [task],
    events: [event],
    notes: [{ id: entry.id, at: entry.at, text: 'Use UTC', decision: true }],
    brief: { goals: '', constraints: '', conventions: '' },
  }
  const foreign = { ...p, id: 'other', tasks: [{ ...task, title: 'Other project' }] }
  const show = (project = p, view = panel) =>
    page.evaluate(
      ([project, view, foreign]) => {
        document.querySelector('.shade').className =
          view.kind === 'brief' ? 'shade drawer panel-brief' : 'shade panel-task'
        window.show([project, view, { projects: [foreign, project] }])
      },
      [project, view, foreign],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const link = page.getByRole('button', { name: /Open task attempt/ })
  const body = page.locator('.rd-body')
  await show()
  assert.match(await body.innerText(), /QA · author/)
  assert.ok((await link.innerText()).includes(task.title))
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await link.press('Enter')
  const destinations = await events()
  assert.deepEqual(destinations, [
    {
      kind: 'task',
      id: task.id,
      tab: 'attempt',
      source: first.id,
      worker: ref.worker,
      expectedRun: { turn: first.turn, accountId: first.accountId },
    },
  ])
  await show(p, destinations[0])
  const focused = page.locator('[data-attempt]:focus')
  assert.equal(await focused.getAttribute('data-attempt'), first.id)
  assert.ok(await focused.isVisible())

  // Rebinding the same ID between click and opening cannot land on the replacement.
  await show()
  await link.focus()
  await page.keyboard.down('Space')
  const replaced = structuredClone(p)
  replaced.tasks[0].attempts[0].turn = 'replacement'
  await show(replaced)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  await show(replaced, destinations[0])
  await page.getByText('The linked attempt is unavailable.').waitFor()
  assert.equal(await focused.count(), 0)

  // Bad or legacy attribution hides only this shortcut. The returned entry stays intact.
  for (const change of [
    (s) => delete s.events[0].lookupOwner,
    (s) => (s.events[0].lookupOwner.task = 'unrelated'),
    (s) => (s.events[0].lookupOwner.attempt = 'new'),
    (s) => (s.tasks = []), // Only the other project still has the exact IDs.
    (s) => s.tasks.push({ ...task, attempts: [] }),
    (s) => s.messages.push({ id: 'message', attempts: [{ ...first, turn: 'other-turn' }] }),
    (s) => s.messages.push({ id: 'message', attempts: [{ ...first, id: 'other-attempt' }] }),
    (s) => (s.tasks[0].attempts[0].worker = task.worker),
    (s) => (s.tasks[0].attempts[0].turn = 'replacement-after-restart'),
    (s) => {
      s.tasks[0].attempts[0].accountId = 'rebound'
      s.workers[0].accountId = 'rebound'
    },
    (s) => (s.tasks[0].attempts[0].accountId = 'default'),
    (s) => (s.tasks[0].attempts[0].status = 'interrupted'),
    (s) => (s.tasks[0].attempts[0].endedAt = 14),
    (s) => delete s.tasks[0].attempts[0].turn,
  ]) {
    const copy = structuredClone(p)
    change(copy)
    await show(copy)
    assert.equal(await link.count(), 0, String(change))
    assert.match(await body.innerText(), /Use UTC/)
    assert.doesNotMatch(await body.innerText(), /Other project|Check aaa/)
  }
  await show({ ...p, activityStale: true })
  assert.equal(await link.count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
