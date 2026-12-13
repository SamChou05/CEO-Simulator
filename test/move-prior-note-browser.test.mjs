import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoveNote } from '../server/move-note.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Reassign can inspect the returning thread’s earlier note without carrying it forward', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const agent = (id, name, accountId = 'default') => ({
    id,
    name,
    accountId,
    codex: 'thread-' + id,
    missionVersion: 'v1',
    role: 'Developer',
    skin: 1,
    chat: [],
  })
  const owner = agent('ada', 'Ada')
  const to = agent('west', 'Morgan', 'work')
  const other = agent('east', 'Morgan')
  to.codex = 'acct:work:d2VzdA'
  const account = (id) => ({ id, name: id, provider: 'codex', online: true, signedIn: true })
  const accounts = [account('default'), account('work')]
  const first = {
    id: 'first',
    worker: owner.id,
    turn: 'same',
    startedAt: 1,
    endedAt: 2,
    status: 'failed',
    cwd: '/fixture',
  }
  const note = {
    attempt: first.id,
    worker: to.id,
    completed: 'Built the release.',
    remaining: 'Verify <strong>formatting</strong>.\nRun tests.',
    caution: 'x'.repeat(220),
  }
  // The same native turn on different accounts has distinct Relay attempt IDs.
  const received = {
    ...first,
    id: 'received',
    worker: to.id,
    accountId: to.accountId,
    startedAt: 3,
    endedAt: 4,
    status: 'interrupted',
    recovery: { thread: to.codex, task: 'docs' },
    moveNote: note,
  }
  const latest = {
    ...first,
    id: 'latest',
    turn: 'again',
    startedAt: 5,
    endedAt: 6,
    moveNote: { attempt: received.id, worker: owner.id, remaining: 'For Ada only' },
  }
  const task = {
    id: 'docs',
    title: 'Ship docs',
    assignmentVersion: 'v1',
    at: 1,
    deps: [],
    worker: owner.id,
    status: 'failed',
    attempts: [first, received, latest],
  }
  const show = (changes = {}, profiles = accounts) => {
    const p = {
      id: 'p',
      name: 'Docs',
      cwd: '/fixture',
      branch: 'main',
      workers: [owner, to, other],
      tasks: [task],
      messages: [],
      issues: [],
      notes: [],
      events: [],
      ...changes,
    }
    return page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { projects: [p], accounts: profiles }],
    )
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const prior = page.locator('summary').filter({ hasText: 'Earlier note' })
  await show()
  await button('Reassign').press('Enter')
  assert.equal(await prior.count(), 0)
  await select.selectOption(other.id)
  assert.equal(await prior.count(), 0)
  await select.selectOption(to.id)
  assert.equal(await prior.count(), 1)
  assert.match(await prior.innerText(), /Morgan · west.*Run 2/s)
  await prior.press('Enter')
  const box = prior.locator('..')
  assert.equal(await box.locator('.rd-copy').textContent(), formatMoveNote(note))
  assert.doesNotMatch(await box.innerText(), /For Ada only/)
  assert.match(await box.innerText(), /won’t resend/)
  assert.equal(await box.locator('.rd-copy strong').count(), 0)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.locator('summary').filter({ hasText: 'Add continuation note' }).press('Enter')
  const field = page.getByLabel('Remaining work', { exact: true })
  assert.equal(await field.inputValue(), '')
  await field.fill('Only this new instruction')
  await show({ workers: [other, to, owner] })
  assert.ok(await field.evaluate((el) => el === document.activeElement))
  assert.ok(await box.locator('.rd-copy').isVisible())

  const replace = (patch) => ({ tasks: [{ ...task, attempts: [first, { ...received, ...patch }, latest] }] })
  // An updated record must close the inspector without touching the draft.
  await show(replace({ moveNote: { ...note, remaining: 'Revised record' } }))
  assert.equal(await box.locator('.rd-copy').isVisible(), false)
  assert.equal(await field.inputValue(), 'Only this new instruction')
  for (const changes of [
    { activityStale: true },
    { storageHold: { id: 'wait', since: 1 } },
    replace({ turn: undefined }),
    replace({ recovery: { thread: to.codex, task: 'unrelated' } }),
    replace({ moveNote: { ...note, remaining: 42 } }),
    replace({ accountId: 'default' }),
    replace({ provider: 'claude' }),
    replace({ moveNote: { ...note, worker: other.id } }),
    replace({ moveNote: { ...note, attempt: 'missing' } }),
    replace({ recovery: { thread: 'replaced', task: task.id } }),
    replace({ moveNote: { worker: to.id, attempt: first.id, skipDeferred: true }, skippedDeferred: 0 }),
    { tasks: [task, { ...task, id: 'elsewhere', attempts: [{ ...received, turn: 'distinct' }] }] },
    { tasks: [task, { ...task, id: 'elsewhere', attempts: [{ ...received, id: 'alias' }] }] },
    { workers: [owner, to, { ...other, accountId: 'work', codex: to.codex }] },
  ]) {
    await show(changes)
    assert.equal(await prior.count(), 0, JSON.stringify(changes))
  }
  await show({}, accounts.slice(0, 1))
  assert.equal(await prior.count(), 0)
  await show()
  assert.equal(await prior.count(), 1)
  assert.equal(await box.locator('.rd-copy').isVisible(), false)
  assert.equal(await field.inputValue(), 'Only this new instruction')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await button('Reassign task').press('Enter')
  const events = await page.evaluate(() => window.events)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'reassign')
  assert.equal(events[0].data.worker, to.id)
  assert.deepEqual(events[0].data.moveNote, { attempt: latest.id, remaining: 'Only this new instruction' })
  // A later failed start without an acknowledgement cannot replace Run 2.
  const unconfirmed = {
    ...received,
    id: 'lost',
    turn: undefined,
    startedAt: 7,
    endedAt: 8,
    moveNote: { worker: to.id, attempt: latest.id, remaining: 'Unconfirmed text' },
  }
  const again = { ...first, id: 'again', turn: 'last', startedAt: 9, endedAt: 10 }
  await show({
    tasks: [{ ...task, assignmentVersion: 'v2', attempts: [...task.attempts, unconfirmed, again] }],
  })
  await button('Reassign').press('Enter')
  await select.selectOption(to.id)
  await prior.press('Space')
  assert.match(await prior.innerText(), /Run 2/)
  assert.equal(await box.locator('.rd-copy').textContent(), formatMoveNote(note))
  await button('Reassign task').press('Enter')
  const sent = await page.evaluate(() => window.events)
  assert.equal(sent.length, 2)
  assert.equal(Object.hasOwn(sent[1].data, 'moveNote'), false)
  assert.deepEqual(errors, [])
})

test('Task and Inbox show the last confirmed note separately from Resume and its new guidance', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 610 })
  const workers = ['west', 'east'].map((id, skin) => ({
    id,
    name: 'Morgan',
    role: 'Developer',
    skin,
    missionVersion: 'v1',
    codex: 'thread-' + id,
    chat: [],
  }))
  const prior = {
    id: 'source',
    worker: 'west',
    turn: 'one',
    startedAt: 1,
    endedAt: 2,
    status: 'failed',
    cwd: '/guide',
  }
  const note = {
    worker: 'east',
    attempt: prior.id,
    remaining: 'Check the guide again.',
    holdForBrief: true,
    atMove: { revision: 1, decisions: [] },
    previewMatched: true,
  }
  const last = {
    ...prior,
    id: 'received',
    worker: 'east',
    turn: 'two',
    startedAt: 3,
    endedAt: 4,
    status: 'interrupted',
    moveNote: note,
    brief: note.atMove,
  }
  const task = {
    id: 'guide',
    at: 1,
    title: 'Publish guide',
    worker: 'east',
    assignmentVersion: 'v3',
    status: 'interrupted',
    attempts: [prior, last],
    deps: [],
  }
  const issue = {
    id: 'issue',
    kind: 'interrupted',
    title: 'Work interrupted',
    worker: 'east',
    task: task.id,
    at: 5,
  }
  const p = {
    id: 'project',
    name: 'Guide',
    cwd: '/guide',
    branch: 'main',
    workers,
    tasks: [task],
    messages: [],
    issues: [issue],
    notes: [],
    events: [],
    brief: { goals: 'Updated guidance' },
    briefRevision: 2,
  }
  const show = (inbox = false) =>
    page.evaluate(
      (args) => window.show(args),
      [
        p,
        inbox ? { kind: 'issue', id: issue.id } : { kind: 'task', id: task.id },
        { projects: [p], online: true, signedIn: true },
      ],
    )
  const heading = page.locator('summary').filter({ hasText: 'Resume won’t resend the note from Run 2' })
  for (const inbox of [true, false]) {
    await show(inbox)
    await heading.press('Enter')
    const body = heading.locator('..')
    assert.equal(await body.locator('.rd-copy').textContent(), formatMoveNote(note))
    assert.match(await body.innerText(), /Morgan · east received/)
    await page.getByText(/Resume won’t pause for guidance changes/).waitFor()
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await heading.press('Space')
    if (inbox) continue
    await page.getByText('Preview task inputs', { exact: true }).press('Enter')
    await page.getByText('New message to Codex', { exact: true }).press('Enter')
    const inputs = page.getByRole('region', { name: 'Task inputs' })
    await inputs.getByText('Updated guidance', { exact: true }).waitFor()
    assert.equal(
      await inputs.getByRole('region', { name: 'New message to Codex' }).locator('p').textContent(),
      task.title,
    )
    assert.doesNotMatch(await inputs.textContent(), /Check the guide again/)
    await page.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
    await page.locator('summary').filter({ hasText: 'Continuation note' }).press('Enter')
    await page
      .getByText(/Source attempt/)
      .filter({ hasText: 'Morgan · west' })
      .waitFor()
  }
  for (const change of [
    { turn: undefined },
    { accountId: 'other' },
    { id: 'source' },
    { recovery: { thread: 'replaced', task: task.id } },
  ]) {
    task.attempts[1] = { ...last, ...change }
    await show()
    assert.equal(await heading.count(), 0)
  }
  task.attempts = [
    prior,
    last,
    { ...last, id: 'unconfirmed', startedAt: 5, endedAt: 6, turn: undefined, moveNote: undefined },
  ]
  await show()
  assert.equal(await heading.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('Task and Inbox warn before retrying a consumed note without a turn acknowledgement', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 610 })
  const agent = { name: 'Sam', role: 'Developer', skin: 1, chat: [], missionVersion: 'v1' }
  const from = { ...agent, id: 'one', codex: 'original' }
  const to = { ...agent, id: 'two', codex: 'acct:work:dHdv', accountId: 'work' }
  const accounts = ['default', 'work'].map((id) => ({
    id,
    name: id,
    provider: 'codex',
    online: true,
    signedIn: true,
  }))
  const source = {
    id: 'source',
    worker: from.id,
    status: 'failed',
    cwd: '/docs',
    turn: 'first',
    startedAt: 1,
    endedAt: 2,
  }
  const note = { worker: to.id, attempt: source.id, remaining: 'Private note for the receiving agent' }
  const lost = {
    id: 'lost',
    worker: to.id,
    status: 'failed',
    cwd: source.cwd,
    accountId: to.accountId,
    startedAt: 3,
    endedAt: 4,
    moveNote: note,
    recovery: { thread: to.codex, task: 'docs', version: 'v2' },
  }
  const task = {
    id: 'docs',
    at: 1,
    title: 'Update docs',
    worker: to.id,
    assignmentVersion: 'v2',
    status: lost.status,
    attempts: [source, lost],
    deps: [],
  }
  const issue = { id: 'hold', title: 'Turn failed', worker: to.id, task: task.id, at: 4, kind: task.status }
  const project = {
    id: 'p',
    name: 'Docs',
    cwd: source.cwd,
    branch: 'main',
    workers: [from, to],
    tasks: [task],
    issues: [issue],
    messages: [],
    notes: [],
    events: [],
  }
  const warning = page.getByRole('status').filter({ hasText: /continuation note from Run 2/ })
  const resume = page.getByRole('button', { name: 'Resume', exact: true })
  const events = () => page.evaluate(() => JSON.parse(JSON.stringify(window.events.splice(0))))
  for (const kind of ['task', 'issue']) {
    if (kind === 'issue') {
      task.status = lost.status = issue.kind = 'interrupted'
      issue.title = 'Turn interrupted'
    }
    const panel = { kind, id: kind === 'task' ? task.id : issue.id }
    const show = (patch = {}, profiles = accounts) => {
      const p = { ...project, ...patch }
      return page.evaluate(
        (args) => window.show(args),
        [p, panel, { projects: [p], accounts: profiles, online: true, signedIn: true }],
      )
    }
    const replace = (patch) => ({ tasks: [{ ...task, attempts: [source, { ...lost, ...patch }] }] })
    await show()
    assert.ok(await warning.isVisible())
    assert.match(
      await warning.innerText(),
      /may have reached.*Resume could repeat work and won’t resend the note.*Run history and the checkout/s,
    )
    assert.doesNotMatch(await page.locator('.rd-body').innerText(), /Private note|received this note/)
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const history = page.locator('summary').filter({ hasText: 'Run history (2)' })
    await history.press('Enter')
    const receipt = page.locator('summary').filter({ hasText: 'Delivery unconfirmed' })
    await receipt.press('Space')
    assert.match(await receipt.locator('..').innerText(), /Private note/)
    await history.press('Space')

    const check = page.getByRole('button', { name: 'Check submission', exact: true })
    assert.equal(await check.count(), 0)
    const origin = { ...source, recovery: { task: task.id, thread: from.codex, version: 'v1' } }
    const bound = {
      ...lost,
      moveNote: { ...note, atMove: { revision: 1, decisions: [] } },
      recovery: { ...lost.recovery, moveSubmission: 'a'.repeat(64) },
    }
    const moved = {
      tasks: [{ ...task, attempts: [origin, bound] }],
      issues: [
        issue,
        {
          id: 'closed',
          title: 'Earlier',
          task: task.id,
          worker: from.id,
          kind: 'failed',
          at: 2,
          closed: 'Reassigned',
        },
      ],
    }
    await show(moved)
    await check.waitFor()
    assert.ok(await warning.isVisible())
    assert.equal((await page.locator('.rd-body').innerText()).match(/Resume could repeat work/g)?.length, 1)
    await show(moved, [{ ...accounts[0], online: false }, accounts[1]])
    assert.equal(await check.count(), 0)

    for (const patch of [
      { activityStale: true },
      { tasks: [{ ...task, moveNote: note }] },
      { workers: [from, to, { ...from, id: 'alias', codex: to.codex }] },
      { tasks: [task, { ...task, id: 'other' }] },
      { tasks: [{ ...task, attempts: [{ ...source, accountId: 'work' }, lost] }] },
      replace({ accountId: 'default' }),
      replace({ recovery: { ...lost.recovery, thread: 'different' } }),
      replace({ recovery: { ...lost.recovery, version: 'old' } }),
      replace({ moveNote: { ...note, attempt: 'other' } }),
      replace({ moveNote: { ...note, worker: from.id } }),
      replace({ moveNote: { attempt: source.id, worker: to.id, skipDeferred: true }, skippedDeferred: 0 }),
      replace({ moveNote: undefined }),
      replace({ turn: 'ack' }),
    ]) {
      await show(patch)
      assert.equal(await warning.count(), 0, JSON.stringify(patch))
    }
    for (const profiles of [
      [...accounts, accounts[1]],
      [accounts[0], { ...accounts[1], accountChanged: true }],
      [accounts[1]],
    ]) {
      await show({}, profiles)
      assert.equal(await warning.count(), 0)
    }
    await show(replace({ recovery: undefined }))
    assert.ok(await warning.isVisible())
    await resume.focus()
    assert.deepEqual(await events(), [])
    await resume.press('Enter')
    const target = { expectedAssignmentVersion: task.assignmentVersion, expectedAttemptId: lost.id }
    assert.deepEqual(await events(), [
      kind === 'task'
        ? { type: 'resume', data: { id: task.id, ...target } }
        : { type: 'resolve', data: { id: issue.id, answer: 'Resume', ...target } },
    ])
  }
  assert.deepEqual(errors, [])
})
