import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('role effort holds follow the next turn across thread and task details', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const project = makeProject('Docs', '/fixture', 'main')
  const worker = {
    id: 'dev',
    name: 'Ari',
    role: 'Engineer',
    skin: 1,
    chat: [],
    accountId: 'work',
    model: 'shared',
  }
  project.workers.push(worker)
  project.effortPolicy = 'high'
  const primary = {
    id: 'default',
    name: 'Default',
    online: true,
    signedIn: true,
    provider: 'codex',
    models: [{ id: 'shared', name: 'Personal model', efforts: ['high'] }],
  }
  const model = { id: 'shared', name: 'Studio model', efforts: ['low'] }
  const work = { ...primary, id: 'work', name: 'Studio', models: [model] }
  const catalog = { ...primary, accounts: [primary, work] }
  const task = { id: 'docs', worker: worker.id, title: 'Update docs', status: 'queued', at: 1, deps: [] }
  async function show(kind = 'thread') {
    const p = presentProject(project, catalog, () => true, { limit: 0, occupied: 0 })
    const panel = { kind, id: kind === 'thread' ? worker.id : task.id }
    await page.evaluate(
      (args) => {
        document.documentElement.dataset.theme = 'dark'
        document.querySelector('.shade').className =
          args[1].kind === 'thread' ? 'shade drawer panel-thread' : 'shade panel-task'
        window.show(args)
      },
      [p, panel, { ...catalog, projects: [p] }],
    )
    return p.workers[0].effortHold
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settings = button('Project settings')
  const send = button('Send')
  const warning = page.locator('.rd-effort-hold')
  const next = page.locator('.rd-checkout-policy')
  const events = () => page.evaluate(() => window.events.splice(0))
  const checkLink = async (reason) => {
    assert.ok(reason && (await warning.innerText()).includes(reason))
    assert.ok(
      await warning.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
      ),
    )
    await settings.press('Enter')
    assert.deepEqual(await events(), [{ kind: 'settings', tab: 'project' }])
  }

  await page.setViewportSize({ width: 320, height: 640 })
  await checkLink(await show())
  assert.equal(await next.count(), 0)
  assert.match(await send.getAttribute('title'), /Queue assignment/)
  assert.equal(await page.getByText('Ready for an assignment').count(), 0)
  project.tasks.push(task)
  await checkLink(await show('task'))
  assert.ok(await page.getByText('Queue position 1 of 1').isVisible())
  await show()
  await button('Tasks').press('Space')
  assert.ok(await settings.isVisible())
  model.efforts = ['low', 'medium']
  await show()
  assert.equal(await warning.count(), 0)
  assert.match(await next.innerText(), /Next turn · medium reasoning · Role effort policy/)

  await page.setViewportSize({ width: 1160, height: 780 })
  await button('Chat').click()
  worker.lead = true
  const current = { model: 'original', effort: 'low' }
  worker.run = { key: 'run', task: task.id, turn: 'turn', settings: current }
  task.status = 'working'
  model.efforts = ['medium', 'xhigh', 'high']
  await show()
  await page.locator('.rd-checkout summary').press('Enter')
  const turns = page.locator('.turn-settings')
  assert.match(
    await turns.innerText(),
    /Current turn\s*original · low reasoning.*Next turn\s*shared · xhigh reasoning/s,
  )
  assert.match(await next.innerText(), /xhigh reasoning/)
  work.models = []
  await checkLink(await show())
  assert.match(await turns.innerText(), /Current turn\s*original · low reasoning/)
  assert.match(await send.getAttribute('title'), /Steer now/)
  await show('task')
  assert.equal(await warning.count(), 0)

  delete worker.run
  task.status = 'completed'
  task.attempts = [
    {
      id: 'run',
      turn: 'turn',
      worker: worker.id,
      status: 'completed',
      settings: current,
      startedAt: 2,
      endedAt: 3,
    },
  ]
  await show('task')
  await page.locator('summary').filter({ hasText: 'Run history' }).press('Enter')
  assert.ok(await page.getByText('original · low reasoning').isVisible())
  assert.equal(await warning.count(), 0)
  project.effortPolicy = 'off'
  await show()
  assert.equal(await warning.count(), 0)
  assert.equal(await next.count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
