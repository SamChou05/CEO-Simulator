import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('a narrow handoff identifies both selected agents through roster changes and saves their exact evidence', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 740 })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Launch', '/fixture', 'main')
  seed.workers = ['Ada', 'Morgan', 'Casey'].map((name, i) => ({
    id: '11111111-2222-4444-888' + i + '-abcdefabcdef',
    codex: 'native' + i,
    skin: i,
    name,
    role: 'Software Engineer',
    chat: [],
  }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'turn/start') starts.push(params.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects,
    [sender, peer, target] = p.workers
  const act = async (type, data) => {
    const result = await c.action({ project: p.id, type, key: id(), ...data })
    await flush()
    return result
  }
  const finish = async (w, text) => {
    w.run.output = text
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const files = 'src/profile.ts',
    result = 'Profile ready using displayName.',
    remaining = 'Exercise fallback names.'
  const source = await act('task', { worker: sender.id, title: 'Prepare profile', files })
  c.agent(p, sender, 'relay_send', { to: peer.id, kind: 'question', text: 'Which field?' })
  await flush()
  await finish(sender)
  await finish(peer, 'Use displayName.')
  c.agent(p, sender, 'relay_ack', { id: p.messages[0].id, result: 'Mapped' })
  await finish(sender, result)
  assert.equal(p.tasks[0].status, 'completed')

  const show = (panel, workers) => {
    const s = c.snapshot()
    if (workers) s.projects[0].workers = workers
    return page.evaluate((args) => window.show(args), [s.projects[0], panel, s])
  }
  const actions = []
  await page.exposeFunction('submitAction', async ({ type, data }) => {
    actions.push(type)
    return act(type, data)
  })
  await page.evaluate(() => {
    window.panels = []
    window.events.push = (event) => (event.type ? window.submitAction(event) : window.panels.push(event))
  })
  const next = async () => {
    await page.waitForFunction(() => window.panels.length)
    return page.evaluate(() => window.panels.shift())
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  await show({ kind: 'task', id: source })
  await button('Hand off result').click()
  const draft = await next()
  assert.equal(draft.task, source)
  await show(draft)
  const from = page.getByRole('combobox', { name: 'From', exact: true })
  const to = page.getByRole('combobox', { name: 'To', exact: true })
  const cues = page.locator('.rd-pair bdi')
  assert.equal(await cues.count(), 0)
  await to.selectOption(target.id)
  await page.locator('[name=remaining]').fill(remaining)
  await page.locator('[name=defer]').check()

  // The sender is excluded from To, but both fields still need a qualifier.
  sender.name = target.name = 'Morgan, profile migration and release engineering'
  p.workers.reverse()
  await show(draft)
  assert.deepEqual(await cues.allTextContents(), [sender.id, target.id])
  assert.equal(
    await to.locator('option:checked').innerText(),
    target.name + ' · ' + target.role + ' · ' + target.id,
  )
  peer.name = target.name
  await show(draft)
  await from.selectOption(peer.id)
  assert.deepEqual(await cues.allTextContents(), [peer.id, target.id])
  assert.equal(await to.locator('option[value="' + peer.id + '"]').count(), 0)
  await from.selectOption(sender.id)
  await to.selectOption(peer.id)
  assert.deepEqual(await cues.allTextContents(), [sender.id, peer.id])
  await to.selectOption(target.id)
  await to.blur()
  for (const w of [sender, target]) {
    await show(draft, [...p.workers, { ...w, name: 'Other' }])
    assert.ok(await button('Send handoff').isDisabled())
    assert.ok(!(await cues.allTextContents()).includes(w.id))
    await show(
      draft,
      p.workers.filter((row) => row !== w),
    )
    assert.ok(await button('Send handoff').isDisabled())
  }
  await show(draft)
  assert.equal(await from.inputValue(), sender.id)
  assert.equal(await to.inputValue(), target.id)
  assert.deepEqual(await cues.allTextContents(), [sender.id, target.id])
  for (const cue of await cues.all()) {
    await cue.scrollIntoViewIfNeeded()
    assert.ok(
      await cue.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          box.width > 0 &&
          box.left >= 0 &&
          box.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight
        )
      }),
    )
  }
  assert.deepEqual(actions, [])
  await button('Send handoff').press('Enter')
  const receipt = await next()
  const m = db.load()[0].messages.find((row) => row.id === receipt.id)
  assert.deepEqual(
    [m.from, m.to, m.task, m.text, m.files, m.remaining, m.defer],
    [sender.id, target.id, source, result, files, remaining, true],
  )
  await show(receipt)
  for (const w of [sender, target]) {
    const label = w.name + ' (' + w.id + ')'
    await button(label).click()
    const link = await next()
    assert.deepEqual([link.kind, link.id], ['thread', w.id])
  }
  await page
    .getByText('You sent this on behalf of ' + sender.name + ' (' + sender.id + ').', { exact: true })
    .waitFor()
  await page.getByText(target.id + ') will get this').waitFor()
  await button('Prepare assignment').click()
  await page.getByRole('textbox', { name: 'Goal', exact: true }).fill('Check fallback')
  await button('Review assignment').click()
  p.workers.reverse()
  await show(receipt)
  await button('Assign task').click()
  await button('Open assigned task').waitFor()
  const stored = db.load()[0].tasks.find((row) => row.title === 'Check fallback')
  assert.equal(stored.worker, target.id)
  const evidence = stored.evidence
  assert.deepEqual(
    [evidence.source.from, evidence.source.to, evidence.source.message, evidence.source.task],
    [sender.id, target.id, m.id, source],
  )
  assert.equal(evidence.edited, false)
  assert.deepEqual(JSON.parse(evidence.text), { remaining, files, result })
  assert.deepEqual(actions, ['message', 'task'])
  assert.deepEqual(starts, ['native0', 'native1', 'native0', 'native2'])
  assert.deepEqual(errors, [])
})
