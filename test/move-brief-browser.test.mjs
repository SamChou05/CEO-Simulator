import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.paused = true
  p.workers = ['ada', 'ben'].map((id, skin) => ({
    id,
    name: id,
    role: 'Editor',
    codex: id,
    skin,
    chat: [{ id: 'chat', at: 1, role: 'agent', text: 'Private reply' }],
  }))
  p.brief = {
    goals: name + ' goals',
    constraints: 'Local only\nNo  imports',
    conventions: 'Use <em>literal</em> ' + '🧪'.repeat(150),
  }
  p.notes = Array.from({ length: 12 }, (_, i) => ({
    id: 'd' + i,
    decision: true,
    text: name + ' rule ' + i,
    at: i + 1,
  }))
  p.tasks = [
    {
      id: 'task',
      title: 'Review',
      status: 'failed',
      worker: 'ada',
      at: 2,
      deps: [],
      decisionRefs: [
        { id: 'd1', revision: 1 },
        { id: 'd10', revision: 1 },
      ],
    },
  ]
  return p
}

async function panel(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const show = (p, projects = [p]) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: 'task' }, { online: true, signedIn: true, projects }],
    )
  const toggle = page.getByText('Preview shared brief and decisions', { exact: true })
  const preview = page.getByRole('region', { name: 'Shared project context' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  return { page, show, toggle, preview, button }
}

test('Reassign shows current shared context with exact dispatch text, versions and no action payload changes', async (t) => {
  const ui = await panel(t)
  if (!ui) return
  const { page, show, toggle, preview, button } = ui
  const seed = project('Docs')
  const privateDecision = { id: 'dup', text: 'Private duplicate', decision: true, at: 1 }
  seed.notes.unshift(
    privateDecision,
    privateDecision,
    { id: 'gone', text: 'Private withdrawn', decision: true, at: 1, withdrawn: true },
    { id: 'finding', text: 'Private finding', at: 1 },
    { id: 'broken', text: 'Private invalid', decision: true, revision: 0, at: 1 },
  )
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  c.bind = async () => {}
  async function act(type, data) {
    await c.action({ project: seed.id, key: id(), type, ...data })
    await flush()
  }
  const current = () => c.snapshot().projects[0]
  await show(current())
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption('ben')
  assert.equal(await preview.count(), 0)
  await toggle.press('Enter')
  await preview.waitFor()
  assert.match(await preview.innerText(), /Docs · Brief v1/)
  assert.match(await preview.innerText(), /Docs rule 0/)
  await act('brief', { ...seed.brief, expectedRevision: 1, goals: 'New goal' })
  await act('note', { id: 'd0', expectedRevision: 1, text: 'Updated rule' })
  await show(current())
  const text = await preview.innerText()
  assert.match(text, /Docs · Brief v2/)
  assert.match(text, /Decision · v2/)
  assert.match(text, /Also required · v1/)
  assert.match(text, /Required separately · v1/)
  assert.doesNotMatch(text, /Private|Docs goals|Docs rule 0|Docs rule 11/)
  assert.equal(await preview.locator('em,button,input').count(), 0)
  assert.ok(
    await preview.evaluate((el) => el.clientWidth >= el.scrollWidth && el.scrollHeight > el.clientHeight),
  )
  await page.keyboard.press('Tab')
  assert.ok(await preview.evaluate((el) => el === document.activeElement))
  const visible = await preview.locator('.rd-copy').allTextContents()
  assert.ok(await button('Reassign task').isDisabled())
  await button('Use latest context').click()
  await button('Reassign task').click()
  const actions = await page.evaluate(() => window.events)
  assert.equal(actions.length, 1)
  const [{ type, data }] = actions
  assert.equal(type, 'reassign')
  assert.equal(data.expectedMoveBrief.revision, 2)
  assert.doesNotMatch(JSON.stringify(data), /brief|New goal|Updated rule|Docs rule|Private/)
  await act(type, data)
  await act('pause', { paused: false })
  assert.equal(starts.length, 1)
  const body = groupText(starts[0].additionalContext)
  const sent = JSON.parse(body.split('Shared brief: ')[1].split('\n')[0])
  const pins = JSON.parse(body.split('Required project decisions for this assignment: ')[1].split('\n')[0])
  assert.deepEqual(sent.decisions, [
    'Updated rule',
    ...Array.from({ length: 8 }, (_, i) => 'Docs rule ' + (i + 2)),
  ])
  assert.equal(pins[0].text, 'Docs rule 1')
  // The preview marks the overlapping rule in place. The prompt carries its
  // text once, in the required section, alongside the older pin.
  const recent = sent.decisions.toSpliced(1, 0, pins[0].text)
  assert.deepEqual(visible, [sent.goals, sent.constraints, sent.conventions, ...recent, pins[1].text])
  const receipt = current().tasks[0].attempts.at(-1).brief
  assert.equal(receipt.revision, 2)
  assert.deepEqual(receipt.decisions[0], { id: 'd0', revision: 2 })
})

test('Edit previews the selected project and draft pins, hiding stale or superseded content', async (t) => {
  const ui = await panel(t)
  if (!ui) return
  const { page, show, toggle, preview, button } = ui
  // Both projects use the same task, agent and decision IDs.
  const a = project('Alpha'),
    b = project('Beta')
  for (const p of [a, b]) {
    Object.assign(p.workers[1], { cwd: p.cwd + '/isolated', branch: 'review' })
    p.tasks[0].status = 'interrupted'
  }
  const projects = [a, b]
  async function choose(p) {
    await show(p, projects)
    await button('Edit').click()
    assert.equal(await toggle.count(), 0)
    await page.getByRole('combobox', { name: /^Assign to/ }).selectOption('ben')
    assert.equal(await preview.count(), 0)
    await toggle.press('Space')
    await preview.waitFor()
  }
  await choose(a)
  assert.match(await preview.innerText(), /Alpha rule 10/)
  await choose(b)
  assert.match(await preview.innerText(), /Beta · Brief v1/)
  assert.doesNotMatch(await preview.innerText(), /Alpha|Beta rule 11/)
  const choice = page.getByRole('checkbox', { name: 'Beta rule 11 v1', exact: true })
  await choice.check()
  assert.match(await preview.innerText(), /Beta rule 11/)
  await choice.uncheck()
  assert.doesNotMatch(await preview.innerText(), /Beta rule 11/)
  for (const changed of [{ activityStale: true }, { storageHold: { id: 'hold', since: 1 } }]) {
    await show({ ...b, ...changed }, projects)
    assert.match(await preview.innerText(), /unverified/)
    assert.equal(await preview.locator('.rd-copy').count(), 0)
  }
  b.notes[1] = {
    ...b.notes[1],
    revision: 2,
    text: 'Corrected term',
    history: [{ revision: 1, text: 'Private past term', at: 1 }],
  }
  await show(b, projects)
  const changed = await preview.innerText()
  assert.match(changed, /changed from v1 to v2/)
  assert.match(changed, /Corrected term/)
  assert.doesNotMatch(changed, /Private|Also required|Required separately|Beta rule 10/)
  b.notes[1].withdrawn = true
  await show(b, projects)
  assert.match(await preview.innerText(), /withdrawn/)
  assert.doesNotMatch(await preview.innerText(), /Corrected term|Private/)
  await page.getByRole('combobox', { name: /^Assign to/ }).selectOption('ada')
  assert.equal(await preview.count(), 0)
  assert.equal(await toggle.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
})
