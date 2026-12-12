import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const at = Date.now()
  const worker = {
    id: 'opal',
    name: 'Opal',
    role: 'Release engineer',
    skin: 4,
    branch: 'ops/plan',
    cwd: '/worktrees/opal',
    run: { turn: 'turn', task: 't' },
  }
  const issue = {
    id: 'i',
    kind: 'permission',
    request: 0,
    at,
    worker: worker.id,
    task: 't',
    method: 'item/commandExecution/requestApproval',
    title: 'Allow this command?',
    reason: 'Verify local assets\nnpm run check\n/worktrees/opal',
  }
  const p = {
    id: 'p',
    name: 'Orchard',
    cwd: '/work/orchard',
    branch: 'main',
    workers: [worker],
    events: [],
    messages: [],
    notes: [],
    issues: [issue],
    tasks: [{ id: 't', title: 'Check launch files', deps: [], at, worker: worker.id, status: 'blocked' }],
  }
  return { p, issue, worker }
}

async function review(t) {
  const fixturePage = await detailsPage(t)
  if (!fixturePage) return
  const { page, errors } = fixturePage
  t.after(() => assert.deepEqual(errors, []))
  const { p, worker, issue } = fixture()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const show = () => page.evaluate((p) => window.show([p, { kind: 'issue', id: p.issues[0].id }]), p)
  const events = () => page.evaluate(() => window.events.splice(0))
  const details = page.getByRole('region', { name: 'Permission details' })
  return { page, p, issue, worker, button, details, show, events }
}

test('permission details stay complete, keyboard-scrollable and tied to the original checkout', async (t) => {
  const app = await review(t)
  if (!app) return
  const { page, p, issue, worker, button, details, show, events } = app
  const command = structuredClone(issue)
  const patch = [
    'Requested root · /worktrees/opal',
    'update config.ini',
    '@@ -20 +20 @@',
    ...Array.from({ length: 640 }, (_, i) => (i % 2 ? '+ ' : '- ') + 'Permission detail line ' + i),
    '+ ' + 'Z'.repeat(1024),
    '+ <img src=x> [unchanged](https://example.invalid)',
    '+ end of file',
  ].join('\n')
  // A native keyboard animation can resume after a synchronous scrollTop = 0.
  // Check the focused region again after the browser has painted that reset.
  const afterPaint = () =>
    page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const offset = () => details.evaluate((el) => el.scrollTop)
  const fits = async () => {
    assert.ok(
      await page
        .locator('.modal')
        .evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight,
        ),
    )
    assert.ok(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 820 })
    await page.evaluate((width) => {
      document.documentElement.dataset.theme = width === 390 ? 'dark' : 'light'
      document.body.style.margin = '0'
    }, width)
    Object.assign(issue, command)
    await show()
    await fits()
    assert.equal(await details.textContent(), command.reason)
    assert.equal(await button('Expand').count(), 0)
    assert.ok(await button('Allow once').evaluate((el) => el.getBoundingClientRect().bottom < innerHeight))
    await page.getByText('Release engineer', { exact: true }).waitFor()
    await page.getByText(worker.cwd, { exact: true }).waitFor()
    if (width === 1366) {
      issue.reason = 'Details\n'.repeat(7)
      await show()
      assert.equal(await button('Expand').count(), 0)
    }

    Object.assign(issue, {
      method: 'item/fileChange/requestApproval',
      title: 'Allow these file changes?',
      reason: patch,
    })
    await show()
    await fits()
    assert.equal(await details.textContent(), patch)
    assert.equal(await details.locator('a, img').count(), 0)
    assert.ok(await page.locator('.modal').evaluate((el) => el.scrollHeight < innerHeight + 120))
    assert.ok(await details.evaluate((el) => el.scrollHeight > el.clientHeight * 10))
    await button('Expand').focus()
    await page.keyboard.press('Tab')
    assert.ok(await details.evaluate((el) => el === document.activeElement))
    // The focus must stay put without locator.press refocusing the region.
    for (const [down, up] of [
      ['PageDown', 'PageUp'],
      ['Space', 'Shift+Space'],
      ['ArrowDown', 'ArrowUp'],
    ]) {
      await page.keyboard.press(down)
      assert.ok((await offset()) > 0)
      await page.keyboard.press(up)
      assert.equal(await offset(), 0)
    }
    await page.keyboard.press('PageDown')
    await page.keyboard.press('End')
    assert.ok(await details.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
    await page.keyboard.press('Home')
    assert.equal(await offset(), 0)
    await afterPaint()
    assert.equal(await offset(), 0)
    assert.ok(await details.evaluate((el) => el === document.activeElement))
    await button('Expand').press('Enter')
    assert.ok(await details.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
    await show()
    await button('Collapse').press('Space')
    await button('Allow once').focus()
    assert.ok(
      await button('Opal').evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      }),
    )
    await details.press('PageDown')
    const position = await offset()
    assert.ok(position > 0)
    await show()
    assert.equal(await offset(), position)
    assert.ok(await details.evaluate((el) => el === document.activeElement))
    await button('Allow once').focus()
    issue.reason += '\n+ replacement'
    await show()
    assert.ok(!(await button('Allow once').evaluate((el) => el === document.activeElement)))
    assert.equal(await offset(), 0)
    assert.equal(await page.locator('.modal').evaluate((el) => el.scrollTop), 0)
    await afterPaint()
    assert.ok(await page.locator('.permission-origin').evaluate((el) => el === document.activeElement))
    assert.equal(await offset(), 0)
    assert.equal(await page.locator('.modal').evaluate((el) => el.scrollTop), 0)
  }
  issue.requestActor = { name: worker.name, role: worker.role, project: p.name, checkout: worker.cwd }
  Object.assign(worker, { name: 'Changed worker', role: 'Changed role', cwd: '/work/new' })
  p.name = 'New project alias'
  await show()
  const origin = page.locator('.permission-origin')
  assert.match(await origin.innerText(), /Requested by Opal · Release engineer/)
  await origin.getByText('Orchard', { exact: true }).waitFor()
  await origin.getByText('/worktrees/opal', { exact: true }).waitFor()
  assert.doesNotMatch(await origin.innerText(), /Changed worker|\/work\/new/)
  await button('Changed worker').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: worker.id, source: undefined }])
  Object.assign(worker, { name: 'W'.repeat(60), role: 'R'.repeat(100) })
  issue.requestActor.checkout = '/work/' + 'a'.repeat(500)
  issue.requestActor.name = 'O'.repeat(100)
  issue.requestActor.role = 'R'.repeat(100)
  issue.reason = 'x'.repeat(4000)
  await show()
  await fits()
  assert.ok(await page.locator('.permission-agent .rd-muted').evaluate((el) => el.clientWidth > 100))
  assert.equal(await details.textContent(), issue.reason)
  assert.ok((await origin.innerText()).includes(issue.requestActor.checkout))
  issue.closed = 'Declined because the patch changed'
  await show()
  assert.equal(await button('Allow once').count(), 0)
  await page.getByText(issue.closed, { exact: true }).waitFor()
  assert.deepEqual(await events(), [])
})

test('held keys cannot answer a permission or a following request, fresh keys answer only once', async (t) => {
  const app = await review(t)
  if (!app) return
  const { page, issue, button, show, events, details } = app
  const allow = button('Allow once')
  await show()
  // A key held elsewhere follows focus into the decision controls.
  for (const key of ['Enter', 'Space']) {
    await button('Close').focus()
    await page.keyboard.down(key)
    await allow.focus()
    await page.keyboard.down(key)
    await page.keyboard.up(key)
    assert.deepEqual(await events(), [])
  }
  await page.keyboard.down('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'resolve',
      data: { id: 'i', answer: 'Allow once', reviewChanges: undefined, deliveries: undefined },
    },
  ])
  Object.assign(issue, {
    id: 'next',
    request: 'replacement',
    permissions: { network: { enabled: true } },
    title: 'Grant these permissions for this turn?',
    reason: 'Network for tests\n' + 'example.org\n'.repeat(25),
  })
  await show()
  await page.getByText(/rest of this turn/).waitFor()
  const grant = button('Allow for turn')
  await grant.focus()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.deepEqual(await events(), [])
  await details.press('Control+Enter')
  assert.deepEqual(await events(), [])
  await grant.press('Space')
  const [decision, ...extra] = await events()
  assert.equal(decision.type, 'resolve')
  assert.equal(decision.data.id, 'next')
  assert.equal(decision.data.answer, 'Allow once')
  assert.deepEqual(extra, [])
  issue.id = 'another'
  await show()
  await button('Decline').press('Space')
  assert.deepEqual(
    (await events()).map((e) => [e.type, e.data.id, e.data.answer]),
    [['resolve', 'another', 'Decline']],
  )
})

test('structured requests cannot inherit answers from object prototype keys or an older request', async (t) => {
  const app = await review(t)
  if (!app) return
  const { page, button, issue, show } = app
  const ids = ['constructor', '__proto__', 'toString']
  Object.assign(issue, {
    kind: 'input',
    title: 'Answer these prompts',
    questions: ids.map((id) => ({ id, question: 'Prompt ' + id, header: 'Prompt ' + id })),
  })
  await show()
  for (const id of ids) {
    const input = page.getByLabel('Prompt ' + id)
    assert.equal(await input.inputValue(), '')
    await input.fill('old ' + id)
  }
  issue.questions[0].question = 'Replacement prompt'
  await show()
  assert.equal(await page.getByLabel('Prompt constructor').inputValue(), '')
  await page.getByLabel('Prompt constructor').fill('prior answer')
  issue.request = 1
  await show()
  for (const id of ids) {
    const input = page.getByLabel('Prompt ' + id)
    assert.equal(await input.inputValue(), '')
    await input.fill('new ' + id)
  }
  await button('Send and resume').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.map((e) => Object.entries(e.data.answers))), [
    ids.map((id) => [id, 'new ' + id]),
  ])
})
