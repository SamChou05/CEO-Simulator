import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'
import { missionFixture } from './mission-question-fixture.mjs'

test('an ended mission question distinguishes receipt from answer and offers explicit manual recovery', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { c, p, view, ask, act, finish, starts } = await missionFixture(t)
  const key = await act('message', ask())
  const show = (project = view()) =>
    page.evaluate((args) => window.show(args), [project, { kind: 'message', id: key }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  await page.setViewportSize({ width: 320, height: 568 })
  await show()
  await page.getByText(/Waiting for a response/).waitFor()
  const api = p.workers[2]
  await act('chat', { worker: api.id, expectedTurnId: api.run.turn, text: 'Separate instruction' })
  await finish('api', 'Unrelated output')
  await show()
  await page.getByText('Turn ended · No linked answer', { exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('.modal').innerText(), /Waiting for a response|Unrelated output/)
  assert.deepEqual(await events(), [])
  await button('Review conversation').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: 'api' }])
  await button('Record answer').press('Space')
  await page.getByRole('textbox', { name: /Answer for QA \(api\)/ }).fill('Checked separately')
  assert.deepEqual(await events(), [])
  await button('Submit answer').press('Enter')
  const [action] = await events()
  assert.deepEqual(action, { type: 'ack', data: { id: key, result: 'Checked separately' } })
  await act(action.type, action.data)
  await show()
  await page.getByText('You recorded this answer.').waitFor()
  assert.equal(await button('Record answer').count(), 0)
  assert.equal(starts.length, 2)

  const stopped = await act('message', ask('web'))
  const w = p.workers[1]
  const turn = w.run.turn
  await act('interrupt', { worker: w.id, expectedTurnId: turn })
  await c.finish(p, w, { id: turn, status: 'interrupted' })
  await page.evaluate((args) => window.show(args), [view(), { kind: 'message', id: stopped }])
  await page.getByText('Interrupted · No linked answer', { exact: true }).waitFor()
  assert.equal(await page.getByText(/Waiting for a response/).count(), 0)
  assert.equal(starts.length, 3)
  assert.deepEqual(errors, [])
})
