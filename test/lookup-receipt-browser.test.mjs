import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareLookup } from '../server/project-lookup.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('brief lookups show only verified returned versions, independent of current brief text', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade drawer panel-brief'))
  const ref = { project: 'garden', id: 'lookup', worker: 'ada', at: 100 }
  const panel = { kind: 'brief', lookupEvent: ref }
  const decision = { id: 'rule', kind: 'decision', revision: 1, at: 4, truncated: false }
  const finding = { ...decision, kind: 'finding', id: 'sample', at: 5 }
  const partial = { ...decision, id: 'long'.repeat(40), at: 6, truncated: true }
  const entries = [finding, decision, partial]
  const event = {
    id: ref.id,
    worker: ref.worker,
    at: ref.at,
    kind: 'lookup',
    text: 'PRIVATE event title',
    detail: 'PRIVATE Decision v4 · misleading',
    ref: 'another',
    lookup: { project: ref.project, entries },
  }
  const sample = { id: finding.id, at: finding.at, text: 'Exact finding 🪴', source: 'PRIVATE chat' }
  const rule = { id: decision.id, at: decision.at, decision: true, revision: 1, text: 'Use UTC' }
  const p = {
    id: ref.project,
    name: 'Garden',
    events: [event],
    workers: [{ id: ref.worker, name: 'Ada', chat: [] }],
    notes: [rule, { id: partial.id, decision: true, at: partial.at, text: 'PRIVATE full version' }, sample],
    issues: [],
    tasks: [],
    messages: [],
    brief: { goals: 'PRIVATE plan', constraints: '', conventions: '' },
  }
  const show = async (project = p, view = panel, duplicate = false) => {
    const text = await page.evaluate(
      ([project, view, duplicate]) => {
        window.show([project, view, { projects: duplicate ? [project, project] : [project] }])
        return document.body.textContent
      },
      [project, view, duplicate],
    )
    assert.doesNotMatch(text, /PRIVATE/)
    return text
  }
  const rows = page.getByRole('article')
  const open = page.getByRole('button', { name: 'Open project brief' })
  assert.match(await show(), /Ada.*doesn’t show whether the agent used it/s)
  assert.equal(await page.getByRole('textbox').count(), 0)
  assert.equal(await rows.count(), 3)
  assert.match(await rows.nth(0).innerText(), /Finding · v1.*Exact finding 🪴/s)
  assert.match(await rows.nth(1).innerText(), /Decision · v1.*Use UTC/s)
  assert.match(await rows.nth(2).innerText(), /Excerpt only.*wasn’t recorded/s)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await open.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'brief' }])

  const edit = { ...rule, revision: 2, text: 'PRIVATE new rule', history: [rule] }
  const updated = { ...sample, revision: 2, text: 'PRIVATE new finding' }
  await show({ ...p, notes: [updated, edit] })
  assert.match(await rows.nth(0).innerText(), /Revised.*v2.*unavailable/s)
  assert.match(await rows.nth(1).innerText(), /Revised.*v2.*Use UTC/s)
  assert.match(await rows.nth(2).innerText(), /unavailable/)
  assert.equal(await rows.nth(2).getByRole('button').count(), 0)
  await rows.nth(0).getByRole('button', { name: 'View current finding' }).press('Enter')
  const link = page.getByRole('button', { name: 'View current decision' })
  await link.press('Space')
  await link.focus()
  await page.keyboard.down('Space')
  assert.match(await show({ ...p, notes: [{ ...edit, withdrawn: true }] }), /Since withdrawn.*Use UTC/s)
  await page.keyboard.up('Space')
  assert.equal(await link.count(), 0)
  const navigation = [{ kind: 'brief' }, { kind: 'brief', id: sample.id }, { kind: 'brief', id: rule.id }]
  assert.deepEqual(await page.evaluate(() => window.events), navigation)
  for (const notes of [
    [],
    [rule, rule],
    [null],
    {},
    [{ ...rule, revision: 0 }],
    [{ ...rule, at: 9 }],
    [{ ...rule, decision: false }],
    [{ ...edit, history: [] }],
    [{ ...edit, history: [rule, rule] }],
    [{ ...rule, withdrawn: true }],
  ]) {
    const text = await show({ ...p, notes })
    assert.match(text, /This version is unavailable/)
    assert.doesNotMatch(text, /Use UTC/)
  }
  const results = (entries) => ({ ...p, events: [{ ...event, lookup: { project: p.id, entries } }] })
  assert.match(await show(results([])), /No matches returned/)
  const single = results([decision])
  // Preserve the entire decision returned at lookup time, even after a revision.
  const query = 'Harbor dispatch'
  const original = { ...rule, text: 'Pack 17 units. '.padEnd(1920 - query.length, 'x') + query }
  const lookup = prepareLookup({ ...p, notes: [original] }, { kind: 'decision', query })
  await show({ ...results(lookup.entries), notes: [{ ...edit, history: [original] }] })
  assert.equal(await rows.locator('.rd-copy').textContent(), original.text)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  const prefix = 'PRIVATE 🌕'
  const passage = '🌱 Exact <i>passage</i>\n文🍎'
  const historical = { ...rule, text: prefix + passage + ' PRIVATE' }
  const start = prefix.length
  const end = start + passage.length
  const ranged = (range, truncated = true) => ({
    ...results([{ ...decision, truncated, range }]),
    notes: [{ ...edit, history: [historical] }],
  })
  assert.match(await show(ranged({ start, end })), /Excerpt only/)
  assert.equal(await rows.locator('.rd-copy').textContent(), passage)
  assert.equal(await open.count(), 0)
  assert.equal(await link.count(), 1)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  const tail = results([{ ...finding, truncated: true, range: { start, end } }])
  await show({ ...tail, notes: [{ ...sample, text: prefix + passage }] })
  assert.equal(await rows.locator('.rd-copy').textContent(), passage)
  assert.equal(await page.getByRole('button', { name: 'View current finding' }).count(), 1)
  const max = 'x'.repeat(2046) + '🌍'
  const long = { ...rule, text: max + 'PRIVATE' }
  await show({ ...ranged({ start: 0, end: 2048 }), notes: [long] })
  assert.equal(await rows.locator('.rd-copy').textContent(), max)
  for (const invalid of [
    null,
    { start, end: start },
    { start, end: start - 1 },
    { start: -1, end },
    { start: start + 0.5, end },
    { start, end: String(end) },
    { start: start + 1, end },
    { start, end: end - 1 },
    { start: 0, end: historical.text.length },
    { start, end: historical.text.length + 1 },
  ]) {
    assert.match(await show(ranged(invalid)), /lookup receipt is unavailable/)
    assert.equal(await link.count(), 0)
  }
  assert.match(await show(ranged({ start, end }, false)), /lookup receipt is unavailable/)
  assert.match(
    await show({ ...ranged({ start: 0, end: 2049 }), notes: [long] }),
    /lookup receipt is unavailable/,
  )
  for (const notes of [
    [rule, rule],
    [{ ...rule, at: 9 }],
    [{ ...rule, decision: false }],
    [{ ...rule, text: '  ' }],
    [{ ...rule, withdrawn: true }],
    [{ ...rule, revision: 0 }],
    [{ ...edit, history: [edit] }],
  ]) {
    await show({ ...single, notes })
    assert.equal(await link.count(), 0)
    assert.equal(await open.count(), 1)
  }
  await show(results([{ ...decision, revision: 2 }]))
  assert.equal(await link.count(), 0)
  assert.equal(await open.count(), 1)
  await show({ ...tail, notes: [updated] })
  assert.equal(await rows.locator('.rd-copy').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'View current finding' }).count(), 1)
  assert.equal(await open.count(), 0)
  for (const state of [
    { ...p, activityStale: true },
    { ...p, storageHold: { id: 'hold', since: 1 } },
    { ...p, events: undefined },
    { ...p, events: {} },
    { ...p, workers: {} },
    { ...p, workers: [null] },
    { ...single, notes: [{ ...rule, text: 'PRIVATE' + 'x'.repeat(2048) }] },
    { ...p, events: [] },
    { ...p, events: [event, event] },
    { ...p, workers: [...p.workers, ...p.workers] },
    ...[
      { worker: 'other' },
      { at: 101 },
      { kind: 'note' },
      { lookup: undefined },
      { lookup: { project: 'other', entries } },
    ].map((change) => ({ ...p, events: [{ ...event, ...change }] })),
    results([decision, decision]),
    results([{ ...decision, truncated: undefined }]),
    results(Array.from({ length: 6 }, (_, i) => ({ ...decision, id: String(i) }))),
  ]) {
    const text = await show(state)
    assert.match(text, /lookup receipt is unavailable/)
    assert.doesNotMatch(text, /Use UTC|Exact finding/)
  }
  assert.match(await show(p, panel, true), /lookup receipt is unavailable/)
  assert.match(
    await show(p, { kind: 'brief', lookupEvent: { ...ref, project: 'other' } }),
    /lookup receipt is unavailable/,
  )
  assert.equal(await open.count(), 0)
  await page.evaluate((project) => window.show([project, window.events[0], { projects: [project] }]), p)
  await page.getByRole('heading', { name: 'Project brief', exact: true }).waitFor()
  await page.getByText(p.brief.goals, { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.events), navigation)
  assert.deepEqual(errors, [])
})
