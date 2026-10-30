import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('peer answer identifies the exact assignment across repeated mission runs', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = makeProject('Studio', '/fixture', 'main')
  p.missions = []
  p.workers = ['Kai', 'Luna'].map((name, skin) => ({ id: name, name, role: 'Writer', chat: [], skin }))
  for (const [index, tag] of ['east0001', 'west0002'].entries()) {
    const task = 'assignment-' + tag
    const at = 1 + index
    p.tasks.push({
      id: task,
      at,
      title: 'Check endpoint',
      worker: 'Kai',
      status: 'waiting',
      deps: [],
      assignmentVersion: tag,
    })
    p.missions.unshift({ id: 'run-' + tag, goal: 'Release docs', at, steps: [{ id: 'check', task }] })
    p.messages.push({
      id: 'q-' + tag,
      task,
      kind: 'question',
      from: 'Kai',
      to: 'Luna',
      text: 'Which route?',
      state: 'received',
      at: 5,
      receivedAt: 6,
    })
    p.issues.push({
      id: 'issue-' + tag,
      task,
      message: 'q-' + tag,
      kind: 'question',
      peerQuestion: true,
      worker: 'Kai',
      at: 7,
      title: 'Which route?',
      answerVersion: (index ? 'a' : 'b').repeat(64),
    })
  }
  const show = (tag) =>
    page.evaluate(
      ([project, id]) =>
        window.show([project, { kind: 'issue', id }, { projects: [project], online: true, signedIn: true }]),
      [p, 'issue-' + tag],
    )
  const team = page.getByRole('group', { name: 'Peer question' })
  const assignment = page.getByRole('button', { name: /Check endpoint/ })
  const editor = page.getByRole('textbox')
  const fits = () => page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  for (const [width, tag, run] of [
    [990, 'east0001', 1],
    [320, 'west0002', 2],
  ]) {
    await page.setViewportSize({ width, height: 620 })
    await show(tag)
    assert.match(await team.innerText(), new RegExp('Run ' + run + ' · Release docs'))
    assert.match(await team.innerText(), new RegExp('Task #' + tag))
    assert.ok(await fits())
    await assignment.press('Enter')
  }
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'task', id: 'assignment-east0001' },
    { kind: 'task', id: 'assignment-west0002' },
  ])

  await editor.fill('Use the west route')
  p.tasks.reverse()
  p.workers.reverse()
  p.missions.unshift({ id: 'new', goal: 'Release docs', at: 8, steps: [{ id: 'check', task: 'later' }] })
  await show('west0002')
  assert.match(await team.innerText(), /Run 2 · Release docs/)
  assert.match(await team.innerText(), /Task #west0002/)
  assert.equal(await editor.inputValue(), 'Use the west route')
  assert.ok(await editor.evaluate((el) => document.activeElement === el))

  p.activityStale = true
  await show('west0002')
  assert.match(await team.innerText(), /Last known · Mission · Run 2/)
  p.activityStale = false

  // A second run claiming the same task cannot supply a reliable mission.
  p.missions[0].steps[0].task = 'assignment-west0002'
  await show('west0002')
  assert.doesNotMatch(await team.innerText(), /Release docs/)
  assert.match(await team.innerText(), /Task #west0002/)
  // Reassignment invalidates the question itself, including its editor.
  p.tasks[0].worker = 'Luna'
  await show('west0002')
  await page.getByText('Question unavailable').waitFor()
  assert.equal(await team.count(), 0)
  assert.equal(await editor.count(), 0)
  assert.equal(await page.evaluate(() => window.events.length), 2)
  assert.deepEqual(errors, [])
})
