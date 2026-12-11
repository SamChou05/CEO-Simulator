// Production workspace in offline Chromium. All assignment and receipt states
// are simulated. Opening a replay must never start a turn or send a message.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { p, page, button, publish, ari, scout } = app
  const [first, second] = (p.tasks = ['first', 'second'].map((id, i) => ({
    id,
    worker: ari.id,
    title: 'Verify checkout',
    context: id + ' assignment',
    expected: '',
    at: 100 + i,
    status: 'queued',
    deps: [],
  })))
  const note = (id, task, fields = {}) => ({
    id: 'event-' + id,
    task: task.id,
    from: ari.id,
    to: scout.id,
    kind: 'message',
    text: 'Update ' + id,
    at: 1000 + id,
    state: 'received',
    receivedAt: 2000 + id,
    ...fields,
  })
  const player = page.getByRole('group', { name: 'Message replay' })
  const frame = player.locator('.map-replay-message')
  const slider = player.getByRole('slider')
  const open = async (task = first) => {
    await page.keyboard.press('Control+k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill(task.context)
    await page.getByRole('option').filter({ hasText: 'Tasks' }).filter({ hasText: task.title }).click()
    await page.getByRole('heading', { name: 'Task details' }).waitFor()
  }
  await button('Open Ari conversation').waitFor()
  await publish()
  return { ...app, first, second, note, player, frame, slider, open }
}

test('follow one live task before any exchange, ignore namesakes and stop on a replacement', async (t) => {
  const app = await setup(t)
  if (!app) return
  const {
    page,
    p,
    first,
    second,
    note,
    button,
    ari,
    scout,
    open,
    publish,
    player,
    frame,
    slider,
    actions,
    errors,
  } = app
  await open()
  await button('Follow messages on Map').click()
  await player.getByText('Waiting for messages about this task.').waitFor()
  await player.getByRole('button', { name: first.title }).waitFor()
  p.messages = [note(1, second)]
  await publish()
  assert.equal(await frame.count(), 0)
  const question = note(2, first, { kind: 'question', text: 'Ready to release?' })
  p.messages.unshift(question)
  await publish()
  await frame.getByText('Ready to release?').waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
  Object.assign(question, { state: 'acted', result: 'Yes, tested.' })
  p.messages.unshift(
    note(4, second),
    note(3, second, { from: scout.id, to: ari.id, replyTo: question.id, text: question.result }),
  )
  await publish()
  await frame.getByText('Yes, tested.').waitFor()
  assert.equal(await slider.getAttribute('max'), '2')
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'true')
  first.at += 30
  await publish()
  await player.getByText(/no longer available/).waitFor()
  assert.equal(await frame.count(), 0)
  assert.ok(await button('Task unavailable').isDisabled())
  await button('Close replay').click()
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('completed task replay starts at its first message and only clears an unrelated mission', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, first, second, note, button, open, publish, player, frame, slider, actions, errors } = app
  first.status = second.status = 'completed'
  p.missions = [{ id: 'delivery', goal: 'Release', at: 100, steps: [{ id: 'step', task: first.id }] }]
  p.messages = [
    note(5, first),
    note(4, second),
    note(3, first, { withdrawnAt: 3000, dismissed: true }),
    note(2, first),
    note(1, second),
  ]
  await publish()
  const mission = page.getByRole('group', { name: 'Missions in Garden' }).getByRole('combobox')
  await mission.selectOption('delivery')
  await open()
  await button('Replay messages on Map').press('Enter')
  await frame.getByText('Update 2').waitFor()
  assert.equal(await mission.inputValue(), 'delivery')
  assert.equal(await slider.getAttribute('max'), '2')
  await button('Next message').click()
  await frame.getByText('Update 5').waitFor()
  await frame.click()
  await page.getByRole('dialog').getByText('Update 5', { exact: true }).first().waitFor()
  await button('Close').click()
  await button('Close replay').click()
  await open(second)
  await button('Replay messages on Map · All missions').click()
  await frame.getByText('Update 1').waitFor()
  assert.equal(await mission.inputValue(), '')
  assert.equal(await slider.getAttribute('max'), '2')
  await page.setViewportSize({ width: 320, height: 650 })
  await page.waitForFunction(() => {
    const el = document.querySelector('.map-replay')
    return el && el.clientWidth === 320 && el.scrollWidth <= el.clientWidth + 1
  })
  assert.ok(
    await player.locator('button, select, input').evaluateAll((items) =>
      items.every((el) => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth
      }),
    ),
  )
  await button('Close replay').click()
  p.messages = [
    note(5, first),
    note(5, first),
    note(6, first, { from: undefined }),
    note(7, first, { to: 'old' }),
  ]
  await publish()
  await open()
  assert.equal(await button('Replay messages on Map').count(), 0)
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})
