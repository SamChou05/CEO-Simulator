import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { checkCheckout } from '../server/checks/checkout.mjs'
import { reviewIntegration } from '../server/integration-review.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function fixture(t) {
  const cwd = temporaryRepository(t)
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  function object(parent, a, b) {
    const entry = (name, content) =>
      '100644 blob ' + git(['hash-object', '-w', '--stdin'], content) + '\t' + name + '\n'
    const tree = git(['mktree'], entry('api.txt', a) + entry('ui.txt', b))
    const actor = 'Fixture <t@example.invalid> 1700000000 +0000'
    return git(
      ['hash-object', '-w', '-t', 'commit', '--stdin'],
      'tree ' +
        tree +
        '\n' +
        (parent ? 'parent ' + parent + '\n' : '') +
        'author ' +
        actor +
        '\ncommitter ' +
        actor +
        '\n\nFixture\n',
    )
  }
  function head(revision) {
    git(['update-ref', 'refs/heads/main', revision])
    git(['read-tree', '--reset', '-u', revision])
  }
  const base = object(null, 'a', 'b')
  const revision = object(base, 'new', 'next')
  const later = object(revision, 'revised', 'next')
  head(base)
  const { identity, branch } = await checkCheckout(cwd, cwd)
  const source = {
    id: 'run',
    worker: 'dev',
    status: 'interrupted',
    startedAt: 2,
    endedAt: 3,
    cwd: '/unavailable',
    after: { branch: 'feature', revision: base, dirty: false },
  }
  const pin = {
    attempt: source.id,
    worker: 'qa',
    revision,
    base,
    identity,
    branch,
    files: ['api.txt', 'ui.txt'],
    count: 2,
  }
  const task = {
    id: 'test',
    worker: 'qa',
    status: 'waiting',
    at: 1,
    title: 'Verify',
    deps: [],
    attempts: [source],
    moveCommit: pin,
    waitReason: 'Waiting for code',
  }
  const workers = ['dev', 'qa'].map((id, skin) => ({ id, skin, name: 'Alex', role: 'Engineer', chat: [] }))
  const p = {
    id: 'project',
    cwd,
    name: 'Review',
    branch,
    workers,
    tasks: [task],
    messages: [],
    events: [],
    notes: [],
    issues: [],
  }
  const review = () =>
    reviewIntegration(p, { type: 'reviewIntegration', view: 'requirements', project: p.id, task: task.id })
  return { p, task, pin, review, base, head, revision, later, git }
}

test('read-only inspection follows the selected commit independently of producer task dependencies', async (t) => {
  const { p, task, pin, review, base, head, revision, later, git } = await fixture(t)
  const row = async () => (await review()).targets[0].items[0]
  const before = structuredClone(p)
  const missing = await row()
  assert.equal(missing.status, 'missing')
  assert.equal(missing.revision, revision)
  assert.equal(missing.worker, 'dev')
  assert.deepEqual(missing.differences, [0, 1])
  assert.doesNotMatch(JSON.stringify(missing), /api\.txt|ui\.txt|unavailable/)
  assert.equal(git(['rev-parse', 'HEAD']), base)
  assert.deepEqual(p, before)
  head(revision)
  assert.equal((await row()).status, 'present')
  const dirty = join(p.cwd, 'dirty')
  writeFileSync(dirty, 'untracked')
  assert.equal((await row()).status, 'dirty')
  unlinkSync(dirty)
  pin.identity = 'a'.repeat(64)
  assert.equal((await row()).status, 'unverifiable')
  pin.identity = before.tasks[0].moveCommit.identity
  head(later)
  task.deps = task.codeDeps = ['ordinary']
  p.tasks.push({ id: 'ordinary', worker: 'dev', status: 'queued' })
  const [changed, ordinary] = (await review()).targets[0].items
  assert.equal(changed.status, 'changed')
  assert.deepEqual(changed.differences, [0])
  assert.equal(ordinary.task, 'ordinary')
  assert.equal(ordinary.status, 'unverifiable')
  const pending = review()
  pin.revision = base
  await assert.rejects(pending, /changed/)
  assert.equal(task.status, 'waiting')
  assert.equal(git(['rev-parse', 'HEAD']), later)
})

test('the task opens its own read-only commit inspection and rejects mismatched evidence on refresh', async (t) => {
  const { p, task, review, head, later, revision } = await fixture(t)
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 680 })
  head(later)
  task.assignmentVersion = assignmentVersion(task)
  const data = await review()
  await page.evaluate((result) => {
    window.result = result
    window.calls = []
    window.events.push = (event) => {
      window.calls.push(event)
      if (event.type === 'reviewIntegration') return window.result
    }
  }, data)
  const show = (panel) => page.evaluate((args) => window.show(args), [p, panel])
  const calls = () => page.evaluate(() => window.calls.splice(0))
  await show({ kind: 'task', id: task.id })
  await page.getByRole('button', { name: 'Inspect code prerequisites' }).press('Enter')
  const [route] = await calls()
  assert.deepEqual(route, { kind: 'codeReview', tab: 'consumer', id: task.id })
  await show(route)
  await page.getByText('Files changed', { exact: true }).waitFor()
  await page.getByText(/Required files/).press('Enter')
  const body = page.locator('.cr-body')
  const text = await body.innerText()
  assert.match(text, /Alex \(dev\).*Run 1.*interrupted/)
  assert.match(text, /Source checkout revision selected/)
  assert.match(text, new RegExp(revision))
  assert.match(text, /api.txt · Differs/)
  assert.match(text, /ui.txt · Matches/)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.evaluate(() => {
    window.result.targets[0].items[0].attempt = 'other'
  })
  await page.getByRole('button', { name: 'Refresh inspection' }).click()
  await page.getByRole('alert').waitFor()
  assert.doesNotMatch(await body.innerText(), /Files changed/)
  const read = { type: 'reviewIntegration', data: { task: task.id, view: 'requirements' } }
  assert.deepEqual(await calls(), [read, read])
  assert.deepEqual(errors, [])
})
