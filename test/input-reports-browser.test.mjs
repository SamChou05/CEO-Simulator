import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const at = Date.UTC(2026, 1, 1)
const revision = 'a'.repeat(40)
const stream = { bytes: 0, digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }

function fixture() {
  const p = makeProject('Release', '/fixture', 'main')
  p.id = 'release-project'
  p.workers = ['build', 'docs', 'qa', 'ship'].map((id, skin) => ({
    id,
    name: ['Sky', 'Dee', 'Sky', 'Sam'][skin],
    skin,
    role: 'Developer',
    chat: [],
    accountId: id === 'qa' ? 'studio' : 'default',
    cwd: '/fixture/' + id,
    branch: id,
  }))
  const task = (id, title, worker, start) => {
    const { accountId, cwd } = p.workers.find((w) => w.id === worker)
    const run = {
      id: 'attempt-' + id,
      turn: 'turn-' + id,
      worker,
      accountId,
      cwd,
      status: 'completed',
      startedAt: at + start,
      endedAt: at + start + 500,
    }
    return {
      id,
      title,
      worker,
      status: 'completed',
      deps: [],
      at,
      result: 'UNTRUSTED_RESULT',
      attempts: [run],
    }
  }
  const build = task('fix', 'Fix parser', 'build', 1000)
  build.attempts[0].after = { branch: 'build', revision: 'c'.repeat(40), dirty: true }
  const docs = task('guide', 'Update guide', 'docs', 2000)
  const qa = task('verify', 'Verify release', 'qa', 4000)
  const verified = qa.attempts[0]
  // Native turn IDs can coincide on different profiles, Relay attempt IDs cannot.
  verified.turn = build.attempts[0].turn
  const check = {
    id: 'passed',
    worker: 'qa',
    name: 'parser-tests',
    source: 'relay.json',
    cwd: verified.cwd,
    branch: 'qa',
    revision,
    status: 'passed',
    code: 0,
    startedAt: at + 3000,
    endedAt: at + 3500,
    stdout: stream,
    stderr: stream,
  }
  qa.checkRuns = [check]
  verified.before = { branch: check.branch, revision, dirty: false }
  verified.after = { ...verified.before }
  verified.checkRunId = check.id
  qa.result = 'x'.repeat(3501) + qa.result
  const dest = task('release', 'Prepare release', 'ship', 5000)
  const refs = [build, docs, qa].map((row, index) => ({
    id: 'R' + (index + 1),
    task: row.id,
    worker: row.worker,
    attempt: row.attempts[0].id,
    truncated: row === qa,
  }))
  dest.deps = refs.map((r) => r.task)
  delete dest.result
  const first = dest.attempts[0]
  first.status = dest.status = 'interrupted'
  first.inputReports = [refs[0], refs[2]]
  p.tasks = [dest, build, docs, qa]
  return { p, dest, first, qa, verified, check, refs }
}

function changeOwner(p, qa, check) {
  qa.worker = 'docs'
  const newer = {
    ...check,
    id: 'latest',
    name: 'new-check',
    worker: 'docs',
    cwd: '/fixture/docs',
    branch: 'docs',
    revision: 'b'.repeat(40),
    startedAt: at + 7000,
    endedAt: at + 7500,
  }
  qa.checkRuns.push(newer)
  qa.attempts.push({
    ...p.tasks[2].attempts[0],
    id: 'later-attempt',
    checkRunId: newer.id,
    before: { branch: newer.branch, revision: newer.revision, dirty: false },
    turn: 'later',
    startedAt: at + 8000,
    endedAt: at + 8500,
  })
}

const sourcePanel = (qa, verified) => ({
  kind: 'task',
  id: qa.id,
  tab: 'attempt',
  source: verified.id,
  worker: verified.worker,
})
const show = (page, p, panel = { kind: 'task', id: 'release' }) =>
  page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, panel])
const reports = (page, id) =>
  page.locator('[data-attempt="' + id + '"] summary').filter({ hasText: /^Prerequisite results/ })
const events = (page) => page.evaluate(() => window.events.splice(0))

test('Run history keeps prerequisite receipt gaps, exact historical source and passed check across retries', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, dest, first, qa, verified, check, refs } = fixture()
  await page.setViewportSize({ width: 320, height: 568 })
  await show(page, p)
  await page.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  const original = reports(page, first.id)
  assert.equal(await original.count(), 1)
  await original.press('Enter')
  const receipt = original.locator('..')
  await receipt.locator(':scope > .rd-stack').waitFor()
  async function verifyOriginal() {
    const text = await receipt.innerText()
    assert.match(text, /\bR1\b.*Fix parser.*\bR3\b.*Verify release/s)
    assert.match(text, /Sky.*\bqa\b/)
    for (const part of [
      'attempt-fix',
      'attempt-verify',
      'Excerpt shortened',
      'Uncommitted changes',
      'c'.repeat(40),
      revision,
    ])
      assert.ok(text.includes(part), text)
    assert.doesNotMatch(text, /\bR2\b|Update guide|UNTRUSTED|later-attempt|new-check|b{40}/)
  }
  await verifyOriginal()

  // A later submission restored the omitted input. Subsequent edits changed
  // both the source owner and dependency list, without changing either receipt.
  dest.status = 'completed'
  dest.attempts.push({
    ...first,
    id: 'retry',
    turn: 'retry-turn',
    status: 'completed',
    startedAt: at + 6000,
    endedAt: at + 6500,
    inputReports: refs,
  })
  dest.deps = []
  changeOwner(p, qa, check)
  await show(page, p)
  await reports(page, 'retry').press('Space')
  const retry = reports(page, 'retry').locator('..')
  await retry.locator(':scope > .rd-stack').waitFor()
  assert.match(await retry.innerText(), /\bR1\b.*\bR2\b.*Update guide.*\bR3\b/s)
  assert.doesNotMatch(await retry.textContent(), /UNTRUSTED/)
  await verifyOriginal()
  assert.ok(
    await receipt.evaluate((el) =>
      [el, el.closest('.modal'), ...el.querySelectorAll('button,code')].every(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
  )
  assert.deepEqual(await events(page), [])
  await receipt.getByRole('button', { name: 'Verify release', exact: true }).press('Enter')
  await receipt.getByRole('button', { name: /parser-tests/ }).press('Enter')
  assert.deepEqual(await events(page), [
    sourcePanel(qa, verified),
    { kind: 'task', id: qa.id, tab: 'checks', source: check.id },
  ])
  assert.deepEqual(errors, [])
})

test('legacy attempts omit receipts and unverified prerequisite identities never acquire links', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, first, refs, qa, verified, check } = fixture()
  delete first.inputReports
  await show(page, p)
  await page.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  const summary = reports(page, first.id)
  assert.equal(await summary.count(), 0)
  const ref = refs[2]
  first.inputReports = [ref]
  const attempt = page.locator('[data-attempt="' + first.id + '"]')
  async function inspect(project) {
    await show(page, project)
    if ((await summary.count()) && !(await summary.locator('..').evaluate((el) => el.open)))
      await summary.press('Enter')
    if (await summary.count())
      await summary.locator('..').locator(':scope > .rd-stack, :scope > .rd-warn').waitFor()
  }
  for (const change of [
    (f) => (f.first.inputReports = [null]),
    (f) => (f.first.inputReports = [{ ...ref, id: 'R0' }]),
    (f) => (f.first.inputReports = [{ ...ref, truncated: 'false' }]),
    (f) => (f.first.inputReports = [ref, ref]),
    (f) => (f.first.inputReports = [ref, refs[0]]),
    (f) => (f.first.moveNote = { worker: 'ship', omitResults: [ref.task] }),
    (f) => delete f.first.turn,
    (f) => delete f.verified.turn,
    (f) => (f.verified.accountId = 'unknown-profile'),
    (f) => (f.first.accountId = 'studio'),
    (f) => f.p.messages.push({ id: 'collision', attempts: [{ ...f.verified, id: 'another-attempt' }] }),
    (f) => (f.verified.status = 'failed'),
    (f) => (f.verified.endedAt = f.first.startedAt + 1),
    (f) => f.qa.attempts.push({ ...f.verified, turn: 'other-turn' }),
    (f) => f.p.tasks.push({ ...f.qa }),
    (f) => f.p.workers.push({ ...f.p.workers[2] }),
    (f) => f.p.messages.push({ id: 'collision', attempts: [f.first] }),
  ]) {
    const f = fixture()
    f.first.inputReports = [ref]
    change(f)
    await inspect(f.p)
    assert.match(await attempt.innerText(), /unavailable/i, String(change))
    assert.equal(await attempt.getByRole('button').count(), 0, String(change))
    assert.doesNotMatch(await attempt.innerText(), /Verify release|UNTRUSTED/)
  }
  for (const bad of [
    [check, check],
    [{ ...check, revision: 'b'.repeat(40) }],
    [{ ...check, endedAt: verified.startedAt + 1 }],
  ]) {
    qa.checkRuns = bad
    await inspect(p)
    assert.equal(await attempt.getByRole('button', { name: 'Verify release' }).count(), 1)
    assert.equal(await attempt.getByRole('button', { name: /parser-tests/ }).count(), 0)
    assert.match(await attempt.innerText(), /check.*unavailable/i)
  }
  assert.deepEqual(await events(page), [])
  assert.deepEqual(errors, [])
})

test('a source link focuses only its exact historical attempt, never a more recent run', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const focused = page.locator('[data-attempt]:focus')
  for (const change of [
    (f) => f.qa.attempts.shift(),
    (f) => f.qa.attempts.push({ ...f.verified, turn: 'other-turn' }),
    (f) => (f.panel.worker = 'docs'),
    (f) => (f.verified.accountId = 'unknown-profile'),
    (f) => f.p.messages.push({ id: 'collision', attempts: [{ ...f.verified, id: 'another-attempt' }] }),
  ]) {
    const f = fixture()
    changeOwner(f.p, f.qa, f.check)
    const panel = sourcePanel(f.qa, f.verified)
    change({ ...f, panel })
    await show(page, f.p)
    await show(page, f.p, panel)
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await focused.count(), 0, String(change))
  }
  const { p, qa, verified, check } = fixture()
  changeOwner(p, qa, check)
  await show(page, p)
  await show(page, p, sourcePanel(qa, verified))
  await focused.waitFor()
  assert.equal(await focused.getAttribute('data-attempt'), verified.id)
  assert.ok(
    await focused.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        el.closest('details').open &&
        box.top >= el.closest('.modal').querySelector('.rd-head').getBoundingClientRect().bottom &&
        box.top + 24 < el.closest('.modal').getBoundingClientRect().bottom &&
        box.right <= innerWidth + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
  assert.deepEqual(await events(page), [])
  assert.deepEqual(errors, [])
})
