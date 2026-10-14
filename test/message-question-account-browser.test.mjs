import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('manual question previews only the selected recipient’s current connection without changing delivery', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const home = { id: 'default', name: 'Home', provider: 'codex', online: true, signedIn: true }
  const work = { ...home, id: 'work', name: 'Office', accountChanged: true }
  const target = { id: 'docs-B', name: 'Docs', accountId: 'work' }
  const p = {
    id: 'app',
    name: 'App',
    workers: [{ id: 'dev', name: 'Dev' }, { id: 'docs-A', name: 'Docs' }, target],
    tasks: [],
    issues: [],
    messages: [],
  }
  const show = (accounts = [home, work], project = p) =>
    page.evaluate(
      ([snapshot, panel]) => window.show([snapshot.projects[0], panel, snapshot]),
      [
        { online: true, signedIn: true, projects: [project], accounts },
        { kind: 'message', worker: 'dev', source: target.id, tab: 'question' },
      ],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const notice = page.getByRole('status', { name: 'Recipient account' })
  const events = () => page.evaluate(() => window.events.splice(0))
  const to = page.getByRole('combobox', { name: 'To', exact: true })
  const draft = page.locator('textarea[name=text]')
  await show()
  await draft.fill('Which example should I use?')
  assert.equal(await notice.count(), 1)
  assert.match(await notice.innerText(), /Sign-in changed/)
  assert.match(await notice.innerText(), /Docs · docs-B/)
  assert.match(await notice.innerText(), /Office/)
  assert.ok(
    await notice.evaluate(
      (n) => n.scrollWidth <= n.clientWidth && n.getBoundingClientRect().right <= innerWidth,
    ),
  )
  assert.deepEqual(await events(), [])
  await button('Connection settings').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'settings', tab: 'account' }])

  await to.selectOption('docs-A')
  assert.equal(await notice.count(), 0)
  await to.selectOption('docs-B')
  await button('Message').click()
  assert.equal(await notice.count(), 0)
  await button('Question').click()
  await show([home])
  assert.match(await notice.innerText(), /Account unavailable/)
  assert.match(await notice.innerText(), /work/)
  await button('Connection settings').focus()
  await page.keyboard.down('Space')
  await show([home, { ...work, provider: 'claude', name: 'Recycled' }])
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.match(await notice.innerText(), /Thread account mismatch/)
  assert.doesNotMatch(await notice.innerText(), /Recycled|Sign-in changed/)
  await button('Open thread').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: target.id }])
  delete work.accountChanged
  target.threadAccountMismatch = true
  await show()
  assert.match(await notice.innerText(), /Thread account mismatch/)
  delete target.threadAccountMismatch
  await show()
  assert.equal(await notice.count(), 0)
  work.signedIn = false
  await show()
  assert.match(await notice.innerText(), /Check sign-in/)
  work.online = false
  await show([home, work, { ...work }])
  assert.equal(await notice.count(), 0)
  for (const changes of [
    { activityStale: true },
    { storageHold: true },
    { demo: true },
    { workers: [...p.workers, { ...target }] },
  ]) {
    await show([home, work], { ...p, ...changes })
    assert.equal(await notice.count(), 0)
  }
  target.queuePaused = true
  await show()
  assert.equal(await notice.count(), 0)
  assert.equal(await page.getByText(/queue is paused/).count(), 1)
  delete target.queuePaused
  await show()
  assert.match(await notice.innerText(), /Account offline/)
  // An account warning never overrides review of a changed sender.
  const dev = p.workers[0]
  dev.run = { key: 'next', turn: 'other' }
  await show()
  assert.ok(await button('Send question').isDisabled())
  await button('Use current source').click()
  assert.equal(await draft.inputValue(), 'Which example should I use?')
  assert.deepEqual(await events(), [])
  await button('Send question').click()
  const sent = (await events()).filter((e) => e.type)
  assert.equal(sent.length, 1)
  const [{ type, data }] = sent
  assert.equal(type, 'message')
  assert.equal(data.kind, 'question')
  assert.equal(data.exactAddress, true)
  assert.equal(data.to, target.id)
  assert.equal(data.from, 'dev')
  assert.equal(data.text, 'Which example should I use?')
  assert.deepEqual(data.expectedSource, {
    project: 'app',
    worker: 'dev',
    task: null,
    run: 'next',
    turn: 'other',
  })
  assert.equal(data.defer, undefined)
  assert.deepEqual(errors, [])
})

test('a personal question to Default distinguishes current sign-in drift from historical or pooled status', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 1200, height: 820 })
  const project = {
    id: 'p',
    name: 'Project',
    workers: [{ id: 'docs', name: 'Docs' }],
    tasks: [],
    messages: [],
    issues: [],
  }
  const show = (flags) =>
    page.evaluate((s) => window.show([s.projects[0], { kind: 'message', tab: 'question' }, s]), {
      projects: [project],
      online: true,
      signedIn: true,
      accountChanged: true,
      ...flags,
    })
  const notice = page.getByRole('status', { name: 'Recipient account' })
  await show()
  assert.match(await notice.innerText(), /Sign-in changed/)
  await show({
    accounts: [{ id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }],
  })
  assert.equal(await notice.count(), 0)
  project.activityStale = true
  await show()
  assert.equal(await notice.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
