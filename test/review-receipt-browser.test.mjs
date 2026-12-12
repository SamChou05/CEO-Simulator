import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'
import { reviewChanges, reviewReceipt } from '../server/project-notes.mjs'

const at = Date.parse('2026-05-24T18:15:06Z')
const worker = { id: 'ari', name: 'Ari', skin: 1, role: 'Developer', chat: [] }
const run = {
  id: 'reviewed-attempt',
  brief: {
    revision: 1,
    decisions: [
      { id: 'api', revision: 1 },
      { id: 'limit', revision: 1 },
    ],
  },
  worker: worker.id,
  cwd: '/fixture',
  startedAt: at - 5000,
  endedAt: at - 3000,
  status: 'completed',
  after: { revision: 'a'.repeat(40), dirty: true },
  turn: 'original-turn',
}
const later = {
  ...run,
  id: 'new-attempt',
  startedAt: at + 1000,
  endedAt: at + 2000,
  after: { revision: 'b'.repeat(40) },
  turn: 'new-turn',
}
const version = (revision, text) => ({ revision, text, at: at - 8000 + revision })
const note = (id, text) => ({ id, decision: true, ...version(1, text) })
const api = { ...note('api', 'Use ISO dates'), worker: worker.id, issue: 'source' }
const utc = note('zone', 'Store UTC')
const limit = note('limit', 'Limit results')
const notes = [
  { ...api, revision: 2, text: 'Use Unix timestamps', history: [api] },
  utc,
  { ...limit, revision: 2, withdrawn: true, history: [limit] },
]
const task = {
  id: 'api-change',
  title: 'Update dates',
  status: 'completed',
  worker: worker.id,
  at: at - 6000,
  deps: [],
  attempts: [run],
  decisionRefs: ['api', 'zone', 'limit', 'missing'].map((id) => ({ id, revision: 1 })),
}
const acceptance = { ...reviewReceipt({ notes }, task, reviewChanges({ notes }, task)), at }
const issue = {
  id: 'review',
  worker: worker.id,
  task: task.id,
  kind: 'review',
  title: 'Review dates',
  at: at - 2500,
  closed: 'Accept result',
  result: 'Original **result**',
  acceptance,
}
const revised = {
  ...notes[0],
  revision: 3,
  text: 'Subsequent change',
  history: [api, version(2, notes[0].text)],
}
const project = {
  id: 'calendar',
  name: 'Calendar',
  branch: 'new-branch',
  cwd: '/new-checkout',
  brief: { goals: 'Use dates' },
  briefRevision: 2,
  briefHistory: [
    { revision: 1, brief: { goals: 'Parse imported calendars', conventions: 'No new dependencies' } },
  ],
  workers: [worker],
  events: [],
  messages: [],
  notes: [revised, ...notes.slice(1)],
  tasks: [
    {
      ...task,
      attempts: [run, later],
      result: 'Replacement result',
      decisionRefs: [{ id: 'api', revision: 3 }],
    },
  ],
  issues: [issue],
}

test('a closed review shows the recorded acceptance, independent of later tasks and decision revisions', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const review = { kind: 'issue', id: issue.id }
  const show = (fields = {}, panel = review) =>
    page.evaluate((data) => window.show(data), [{ ...project, ...fields }, panel])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const receipt = page.getByRole('region', { name: 'Review receipt' })
  const entries = receipt.getByRole('article').filter({ hasText: 'Pinned' })
  const openDecision = button('Open decision')
  await show({}, { kind: 'task', id: task.id })
  await button('View review receipt').click()
  assert.deepEqual(await events(), [review])
  await show()
  await receipt.getByText('Result accepted').waitFor()
  assert.equal(await receipt.locator('time').getAttribute('datetime'), new Date(at).toISOString())
  assert.ok(await receipt.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await button('Accept result').count(), 0)
  assert.equal(await button('Send back').count(), 0)
  await receipt.getByText('Run history (1)').click()
  await receipt.getByText('Reviewed result').click()
  const text = await receipt.innerText()
  for (const part of [run.id, 'Observed revision', run.after.revision, run.turn, 'Original result'])
    assert.ok(text.includes(part), text)
  assert.doesNotMatch(text, /new-attempt|new-turn|bbbbbbbb|Replacement result|Subsequent change|v3/)
  const summary = receipt.getByText('Project brief at dispatch · v1 · Now v2')
  await summary.click()
  const brief = summary.locator('..')
  const context = await brief.innerText()
  assert.match(context, /Parse imported calendars[\s\S]*No new dependencies/)
  assert.match(context, /Since edited · Use ISO dates/)
  assert.match(context, /Since withdrawn · Limit results/)
  assert.doesNotMatch(context, /Use dates|Use Unix timestamps|Subsequent change/)
  await brief.getByRole('button', { name: /Use ISO dates/ }).click()
  assert.deepEqual(await events(), [{ kind: 'brief', id: api.id }])
  await brief.getByRole('button', { name: 'Open current brief' }).click()
  assert.deepEqual(await events(), [{ kind: 'brief' }])
  assert.equal(await entries.count(), 4)
  assert.match(
    await entries.nth(0).innerText(),
    /Pinned v1[\s\S]*Use ISO dates[\s\S]*At acceptance · v2 · Revised[\s\S]*Use Unix timestamps/,
  )
  assert.match(await entries.nth(1).innerText(), /Store UTC[\s\S]*At acceptance · v1/)
  assert.match(await entries.nth(2).innerText(), /Limit results[\s\S]*At acceptance · Withdrawn v2/)
  assert.match(await entries.nth(3).innerText(), /Pinned v1[\s\S]*At acceptance · Missing/)
  assert.equal(await openDecision.count(), 3)
  await openDecision.first().click()
  const link = { kind: 'brief', id: api.id }
  assert.deepEqual(await events(), [link])
  await show({}, link)
  await page.getByRole('button', { name: /View source/ }).click()
  assert.deepEqual(await events(), [{ kind: 'issue', id: api.issue }])

  // Even a matching decision ID or version number can be ambiguous.
  await show({ notes: [revised, { ...revised, text: 'Duplicate decision' }, utc], briefHistory: [] })
  await receipt.getByText('Run history (1)').click()
  await summary.click()
  assert.match(await brief.innerText(), /This brief version is unavailable/)
  assert.doesNotMatch(await brief.innerText(), /Use dates|Use ISO dates|Duplicate decision/)
  assert.equal(await openDecision.count(), 1)
  assert.match(await entries.first().innerText(), /Pinned text unavailable/)
  assert.doesNotMatch(await entries.first().innerText(), /Subsequent change|Duplicate decision|Use ISO dates/)
  await show({ notes: [{ ...revised, history: [api] }], tasks: [{ ...task, attempts: [later] }] })
  await receipt.getByText('Run details unavailable.').waitFor()
  assert.match(await entries.first().innerText(), /Text unavailable for this version/)
  assert.doesNotMatch(await receipt.textContent(), /Subsequent change|new-turn/)
  assert.ok((await receipt.textContent()).includes(run.after.revision))
  await show({
    tasks: [{ ...task, attempts: [{ ...later, id: run.id }] }],
    notes: [note('missing', 'Added after acceptance'), { ...utc, revision: 2, text: 'Later UTC decision' }],
  })
  await receipt.getByText('Run details unavailable.').waitFor()
  assert.doesNotMatch(
    await receipt.textContent(),
    /new-turn|bbbbbbbb|Added after acceptance|Later UTC decision/,
  )
  assert.match(await entries.nth(1).innerText(), /Pinned text unavailable[\s\S]*At acceptance · v1/)

  const absent = { ...issue, acceptance: undefined }
  await show({ issues: [absent] })
  assert.match(await receipt.innerText(), /No acceptance record was saved/)
  assert.equal(await receipt.locator('time').count(), 0)
  assert.equal(await openDecision.count(), 0)
  assert.doesNotMatch(await receipt.innerText(), /Result accepted|v3|new-attempt|bbbbbbbb/)
  await show({ issues: [{ ...issue, acceptance: { at, decisions: [] } }] })
  assert.match(
    await receipt.innerText(),
    /Attempt not recorded[\s\S]*Observed revision not recorded[\s\S]*No decisions were pinned/,
  )
  await show({ issues: [{ ...issue, closed: 'Revise dates' }] })
  assert.equal(await receipt.count(), 0)
  await page.getByText('Revise dates').waitFor()
  await show({ issues: [{ ...issue, closed: undefined }] })
  assert.equal(await receipt.count(), 0)
  assert.ok(await button('Accept result').isVisible())
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
