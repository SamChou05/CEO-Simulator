import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Brief opens only the current project decision version as a task draft at 320px', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade drawer panel-brief'))
  const p = makeProject('Docs', '/fixture/docs', 'main')
  p.brief.goals = 'Private project goal'
  const agent = { id: 'author', name: 'Sky', role: 'Engineer', skin: 0, chat: [] }
  const decision = { id: 'locale', at: 1, text: 'Private decision ' + 'x'.repeat(90), decision: true }
  const finding = { id: 'observation', at: 2, text: 'Private finding' }
  p.workers = [agent]
  p.notes = [finding, decision]
  const other = makeProject('Web', '/fixture/web', 'main')
  other.notes = [{ ...decision, text: 'Another project', revision: 11 }]
  const show = (current = p, projects = [other, current]) =>
    page.evaluate(
      ([current, projects]) => window.show([current, { kind: 'brief' }, { projects }]),
      [current, projects],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const create = page.getByRole('button', { name: 'Create task with decision', exact: true })
  await show()
  assert.equal(await create.count(), 1)
  const card = page.locator('.rd-box').filter({ has: create })
  await card.getByRole('button', { name: 'Share passage' }).focus()
  await page.keyboard.press('Tab')
  assert.ok(
    await create.evaluate((el) => el === document.activeElement && el.getAttribute('type') === 'button'),
  )
  assert.ok(
    await card.evaluate((el) =>
      [el, ...el.querySelectorAll('button')].every(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
  )
  await page.keyboard.press('Enter')
  const pin = (revision) => [{ kind: 'task', decisionPin: { project: p.id, id: decision.id, revision } }]
  assert.deepEqual(await events(), pin(1))

  // A key held through a correction must not activate its replacement.
  await page.keyboard.down('Space')
  decision.revision = 2
  decision.text = 'Private correction'
  await show()
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  await create.press('Space')
  assert.deepEqual(await events(), pin(2))

  await page.getByTitle('Edit note').first().press('Enter')
  assert.equal(await create.count(), 0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
  assert.ok(await create.isVisible())
  for (const change of [
    { demo: true },
    { activityStale: true },
    { storageHold: { id: 'hold', since: 1 } },
    { workers: [] },
    { workers: [{ ...agent, archived: true }] },
    { workers: [agent, { ...agent }] },
    { notes: [decision, { ...finding, id: decision.id }] },
    { notes: [{ ...decision, withdrawn: true }] },
    { notes: [{ ...decision, revision: 0 }] },
    { notes: [{ ...decision, text: ' ' }] },
  ]) {
    await show({ ...p, ...change })
    assert.equal(await create.count(), 0, JSON.stringify(change))
  }
  await show(p, [p, { ...p }])
  assert.equal(await create.count(), 0)
  await show(p, [{ ...p, notes: [] }])
  assert.equal(await create.count(), 0)
  await show(p, [p])
  assert.ok(await create.isVisible())
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
