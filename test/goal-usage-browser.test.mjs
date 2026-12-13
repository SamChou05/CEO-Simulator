import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function setup(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = makeProject('Docs', '/fixture', 'main')
  p.workers = ['lead', 'editor'].map((id, skin) => ({
    id,
    name: 'Sky',
    role: 'Engineer',
    skin,
    chat: [],
    lead: !skin,
  }))
  const run = (id, worker, meter) => ({
    id,
    worker,
    turn: 'turn-' + id,
    cwd: p.cwd,
    status: 'completed',
    startedAt: 10,
    endedAt: 20,
    meter,
  })
  const root = {
    id: 'docs',
    title: 'Publish release notes',
    worker: 'lead',
    status: 'completed',
    at: 1,
    deps: [],
    attempts: [run('first', 'lead')],
  }
  const child = {
    ...root,
    id: 'delegate',
    title: 'Edit ' + 'a'.repeat(70),
    worker: 'editor',
    parent: root.id,
    attempts: [run('child', 'editor')],
  }
  p.tasks = [
    root,
    child,
    { ...root, id: 'other', title: 'Other goal', attempts: [run('other', 'lead', { tokens: 999 })] },
  ]
  const show = (id = child.id, accounts) =>
    page.evaluate(
      ([p, id, accounts]) => window.show([p, { kind: 'task', id }, { projects: [p], accounts }]),
      [p, id, accounts],
    )
  const toggle = page.locator('summary').filter({ hasText: 'Goal token usage' })
  const usage = page.getByRole('region', { name: 'Goal token usage' })
  t.after(() => assert.deepEqual(errors, []))
  return { page, p, root, child, show, run, toggle, usage }
}

test('goal usage is opt-in and follows the whole assignment across refreshed snapshots', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, root, child, show, run, toggle, usage } = ui
  await show()
  assert.equal(await page.locator('[aria-label="Goal token usage"]').count(), 0)
  await toggle.press('Enter')
  await usage.waitFor()
  assert.match(await usage.innerText(), /Whole goal.*Publish release notes.*Tokens unknown/s)
  const mix = usage.getByRole('region', { name: 'Token breakdown' })
  assert.equal(await mix.count(), 0)

  root.attempts[0].meter = {
    tokens: 50,
    breakdown: { inputTokens: 40, cachedInputTokens: 20, outputTokens: 10, reasoningTokens: 3 },
  }
  await show()
  assert.match(await usage.innerText(), /50 reported tokens \(partial\)/)
  assert.match(await mix.innerText(), /40.*20 cached.*10.*3 reasoning/s)

  child.attempts[0].meter = { tokens: 0 }
  p.messages = [
    {
      id: 'peer',
      text: 'Private message',
      kind: 'message',
      state: 'acted',
      from: 'lead',
      to: 'editor',
      at: 2,
      usageRoot: 'task:docs',
      attempts: [run('message', 'editor', { tokens: 7 })],
    },
  ]
  await show()
  assert.match(await usage.innerText(), /57 reported tokens \(partial\).*Lifetime start count unavailable/s)
  p.usage = { roots: [{ root: 'task:docs', total: 3 }], workers: [], waits: [] }
  await show()
  const text = await usage.innerText()
  assert.match(text, /57 reported tokens/)
  assert.match(text, /50 of 57 reported tokens/)
  assert.doesNotMatch(text, /999|Other goal|Private message|partial/i)
  const rows = usage.getByRole('listitem')
  assert.equal(await rows.count(), 3)
  assert.match(await rows.first().innerText(), /Account unknown/)
  assert.match(
    await rows.filter({ hasText: 'Publish release notes' }).innerText(),
    /Sky \(lead\).*50 tokens/s,
  )
  assert.match(await rows.filter({ hasText: child.title }).innerText(), /Sky \(editor\).*0 tokens/s)
  assert.match(await rows.filter({ hasText: 'Message' }).innerText(), /Sky \(editor\).*7 tokens/s)
  assert.ok(
    await usage.evaluate((el) =>
      [el, ...el.querySelectorAll('li,dl')].every(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
  )
  for (let i = 1; i <= 3; i++) root.attempts.push(run('retry-' + i, 'lead', { tokens: 1 }))
  p.usage.roots[0].total = 6
  await show()
  assert.equal(await rows.count(), 5)
  await usage.getByRole('button', { name: /Show more attempts/ }).press('Enter')
  assert.equal(await rows.count(), 6)
  await toggle.press('Space')
  await page.locator('[aria-label="Goal token usage"]').waitFor({ state: 'detached' })
  await show(root.id)
  await toggle.press('Enter')
  await usage.waitFor()
  assert.match(await usage.innerText(), /60 reported tokens/)
  assert.equal(await rows.count(), 5)
  delete child.attempts[0].turn
  p.tasks[2].attempts[0].id = 'message'
  await show(root.id)
  assert.match(await usage.innerText(), /53 reported tokens \(partial\).*1 unconfirmed · 1 ambiguous/s)
  assert.equal(await mix.getByText(/50 of 53/).count(), 1)
  p.demo = true
  await show(root.id)
  assert.equal(await toggle.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
})

test('goal usage opens exact sources and focuses local attempts without stacking another task', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, root, child, show, run, toggle, usage } = ui
  const events = () => page.evaluate(() => window.events.splice(0))
  const original = root.attempts[0]
  root.worker = 'editor'
  root.attempts.push({ ...run('new', 'editor', { tokens: 42 }), startedAt: 30, endedAt: 40 })
  child.status = child.attempts[0].status = 'failed'
  // Task and message IDs can overlap. Only the dedicated turn owns its receipt.
  const message = {
    id: root.id,
    from: 'lead',
    to: 'editor',
    kind: 'message',
    text: 'Private message',
    state: 'acted',
    at: 2,
    usageRoot: 'task:' + root.id,
    attempts: [run('peer', 'editor', { tokens: 3 })],
  }
  p.messages = [message]
  await show()
  await toggle.press('Enter')
  await usage.waitFor()
  const button = (name) => usage.getByRole('button', { name })
  await button(/^Whole goal/).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: root.id }])
  await button(/^Show in Run history/).press('Space')
  const focused = page.locator('[data-attempt]:focus')
  assert.equal(await focused.getAttribute('data-attempt'), 'child')
  assert.ok(
    await focused.evaluate(
      (el) =>
        el.closest('details').open &&
        el.getBoundingClientRect().top >= document.querySelector('.rd-head').getBoundingClientRect().bottom,
    ),
  )
  assert.deepEqual(await events(), [])
  const peer = button(/^Open message receipt/)
  assert.doesNotMatch(await usage.innerText(), /Private message/)
  await peer.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: message.id }])

  await peer.focus()
  await page.keyboard.down('Space')
  message.id = 'replacement'
  await show()
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  message.to = 'lead'
  await show()
  assert.equal(await peer.count(), 0)
  message.to = 'editor'
  message.attempts[0].id = original.id
  await show()
  assert.equal(await peer.count(), 0)
  const first = button(/^Open task attempt.*#first/)
  assert.equal(await first.count(), 0)
  message.attempts[0].id = 'peer'
  p.activityStale = true
  await show()
  assert.equal(await usage.getByRole('button').count(), 0)
  p.activityStale = false
  await show()
  await first.press('Enter')
  const destinations = await events()
  assert.deepEqual(destinations, [
    {
      kind: 'task',
      id: root.id,
      tab: 'attempt',
      source: original.id,
      worker: original.worker,
      expectedRun: { turn: original.turn, accountId: 'default' },
    },
  ])
  await page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, destinations[0]])
  assert.equal(await focused.getAttribute('data-attempt'), original.id)
  // A later refresh must never silently select an unrelated result.
  const ambiguous = {
    ...p,
    tasks: [{ ...root, title: 'Wrong destination', result: 'Private report' }, ...p.tasks],
  }
  await page.evaluate(
    ([p, panel]) => window.show([p, panel, { projects: [p] }]),
    [ambiguous, destinations[0]],
  )
  await page.getByText('Item unavailable').waitFor()
  assert.doesNotMatch(
    await page.locator('.rd').innerText(),
    /Wrong destination|Private report|Hand off result/i,
  )
  await page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, destinations[0]])
  await toggle.press('Enter')
  await button(/^Open task .*#child/).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: child.id }])
  await peer.press('Enter')
  const [receipt] = await events()
  await page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, receipt])
  await page.getByText(message.text, { exact: true }).waitFor()
  await page.locator('summary').filter({ hasText: 'Run history' }).press('Enter')
  assert.ok(await page.locator('[data-attempt="peer"]').isVisible())
  assert.deepEqual(await events(), [])
})

test('a linked goal attempt cannot follow a replacement turn, account or worker', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, root, show, toggle, usage } = ui
  const first = root.attempts[0]
  await show()
  await toggle.press('Enter')
  await usage.getByRole('button', { name: /^Open task attempt/ }).press('Enter')
  const [link] = await page.evaluate(() => window.events.splice(0))
  const visit = (data) =>
    page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [data, link])
  const focused = page.locator('[data-attempt]:focus')
  for (const change of [{ turn: 'replacement' }, { accountId: 'studio' }, { worker: 'editor' }]) {
    await show()
    await visit(p)
    assert.equal(await focused.getAttribute('data-attempt'), first.id)
    const next = structuredClone(p)
    Object.assign(next.tasks[0].attempts[0], change)
    // The new account is internally consistent, even with the same native turn.
    if (change.accountId) next.workers[0].accountId = change.accountId
    await visit(next)
    assert.equal(await focused.count(), 0)
    assert.equal(await page.locator('[data-attempt="first"]').isVisible(), false)
    assert.match(await page.getByRole('alert').innerText(), /linked attempt is unavailable/)
    // A destination already stale when opened must stay closed, too.
    await show()
    await visit(next)
    assert.equal(await page.locator('[data-attempt="first"]').isVisible(), false)
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
})

test('local Run history keeps focus through start and metering but drops it on identity change', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, child, show, toggle, usage } = ui
  const a = child.attempts[0]
  delete a.turn
  delete a.endedAt
  a.status = 'working'
  await show()
  await toggle.press('Enter')
  const jump = usage.getByRole('button', { name: /^Show in Run history/ })
  const focused = page.locator('[data-attempt]:focus')
  await jump.press('Enter')
  for (const update of [
    { turn: 'accepted' },
    { status: 'completed', endedAt: 45 },
    { accountId: 'default', meter: { tokens: 21 } },
    { turn: undefined },
    { turn: 'accepted' },
  ]) {
    Object.assign(a, update)
    await show()
    assert.equal(await focused.getAttribute('data-attempt'), a.id)
  }
  for (const replacement of [{ turn: 'different' }, { worker: 'lead' }, { accountId: 'studio' }]) {
    await jump.press('Enter')
    assert.equal(await focused.getAttribute('data-attempt'), a.id)
    if (replacement.turn) {
      delete a.turn
      await show()
      assert.equal(await focused.getAttribute('data-attempt'), a.id)
    }
    Object.assign(a, replacement)
    if (replacement.accountId) p.workers[0].accountId = replacement.accountId
    await show()
    assert.equal(await focused.count(), 0)
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
})

test('an interrupted Codex attempt keeps its tokens when another provider reuses its ID', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, root, child, show, toggle, usage } = ui
  const profile = { id: 'work', provider: 'codex', name: 'Original Codex', online: true, signedIn: true }
  p.workers[0].accountId = 'work'
  root.status = 'interrupted'
  Object.assign(root.attempts[0], {
    accountId: 'work',
    status: 'interrupted',
    meter: { tokens: 41, partial: true },
  })
  child.attempts = []
  p.usage = { roots: [{ root: 'task:docs', total: 1 }], workers: [], waits: [] }
  await show(root.id, [profile])
  await toggle.press('Enter')
  assert.match(await usage.innerText(), /41 tokens \(partial\).*Original Codex/s)
  const replacement = { ...profile, provider: 'claude', name: 'Replacement Claude' }
  await show(root.id, [replacement])
  assert.match(await usage.innerText(), /41 reported tokens \(partial\).*Codex · work \(historical\)/s)
  assert.doesNotMatch(await usage.innerText(), /Replacement/)
  p.workers[0].threadAccountMismatch = true
  await show(root.id, [profile])
  assert.doesNotMatch(await usage.innerText(), /Original Codex/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
})
