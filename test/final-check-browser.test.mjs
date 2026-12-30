import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

// Production panels in offline Chromium. Mock command previews and check
// results, including a late response from an earlier attempt.
test('review the final revision, stop or retry, and accept only the latest matching pass', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 650 })
  const worker = { id: 'w', name: 'Scout', role: 'Reviewer', skin: 1, chat: [] }
  const checkout = { worker: worker.id, cwd: '/repo/' + 'long-'.repeat(26) }
  const after = { revision: 'a'.repeat(40), branch: 'main', dirty: false }
  const attempt = { ...checkout, id: 'a', turn: 'turn', status: 'completed', startedAt: 2, endedAt: 4, after }
  const task = {
    id: 'task',
    at: 1,
    title: 'Fix checkout',
    worker: worker.id,
    status: 'blocked',
    assignmentVersion: 'v1',
    deps: [],
    attempts: [attempt],
    result: 'Payment checks updated.',
  }
  const issue = {
    id: 'review',
    task: task.id,
    at: 5,
    worker: worker.id,
    kind: 'review',
    title: 'Review payment fix',
    result: task.result,
  }
  const project = {
    id: 'p',
    name: 'Payments',
    cwd: checkout.cwd,
    branch: after.branch,
    workers: [worker],
    notes: [],
    messages: [],
    events: [],
  }
  const target = { task: task.id, finalReview: issue.id }
  const fingerprint = 'f'.repeat(64)
  const command = {
    name: 'verify',
    source: 'relay.json',
    launch: 'node verify.mjs',
    steps: [{ name: 'verify', command: 'node verify.mjs' }],
    fingerprint,
  }
  const preview = {
    ...checkout,
    ...after,
    finalReview: issue.id,
    finalAttempt: attempt.id,
    review: 'preview',
    actions: [command],
    warnings: [],
  }
  const running = {
    ...checkout,
    ...after,
    finalReview: issue.id,
    finalAttempt: attempt.id,
    id: 'first',
    name: command.name,
    source: command.source,
    startedAt: 6,
    status: 'running',
  }
  const fail = { ...running, endedAt: 7, status: 'failed', code: 7 }
  const stream = { bytes: 0, digest: 'b'.repeat(64) }
  const pass = {
    ...running,
    id: 'second',
    startedAt: 8,
    endedAt: 9,
    code: 0,
    status: 'passed',
    stdout: stream,
    stderr: stream,
  }
  const show = (fields = {}, job = task, updates = {}) =>
    page.evaluate((p) => window.show([p, { kind: 'issue', id: 'review' }, { projects: [p] }]), {
      ...project,
      tasks: [job],
      issues: [{ ...issue, ...fields }],
      ...updates,
    })
  await page.evaluate(() => {
    window.events.push = function (event) {
      Array.prototype.push.call(this, event)
      if (event.type === 'checkPreview')
        return new Promise((resolve) => {
          window.reply = resolve
        })
      if (event.type === 'runCheck')
        return new Promise((resolve) => {
          window.started = resolve
        })
    }
  })
  const events = () => page.evaluate(() => window.events.splice(0))
  const reply = (patch = {}) => page.evaluate((data) => window.reply(data), { ...preview, ...patch })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const verify = button('Verify final revision')
  const run = button('Run check')
  const accept = button('Accept result')
  const back = button('Send back')
  const field = page.getByRole('textbox', { name: 'Request changes' })
  const selector = page.getByRole('combobox', { name: 'Check to run' })
  const card = page.getByRole('region', { name: 'Result comparison' })
  const request = async () => {
    await verify.press('Enter')
    assert.deepEqual(await events(), [
      { type: 'checkPreview', data: { ...target, finalAttempt: attempt.id } },
    ])
  }

  for (const change of [
    { after: { ...after, dirty: true } },
    { after: {} },
    { recoveredAt: 4 },
    { provider: 'claude' },
  ]) {
    await show({}, { ...task, attempts: [{ ...attempt, ...change }] })
    assert.equal(await verify.count(), 0)
  }
  await show()
  assert.ok(await accept.isEnabled())
  await request()
  await show({}, { ...task, attempts: [{ ...attempt, id: 'another' }] })
  await reply()
  assert.equal(await selector.count(), 0)
  await show()
  for (const patch of [
    { finalReview: 'other' },
    { finalAttempt: 'prior' },
    { revision: 'b'.repeat(40) },
    { branch: 'topic' },
  ]) {
    await request()
    await reply(patch)
    await card.getByRole('alert').waitFor()
    assert.equal(await selector.count(), 0)
    assert.ok(await verify.evaluate((el) => el === document.activeElement))
  }
  const focused = (locator) => locator.evaluate((el) => document.activeElement === el)
  await request()
  await field.fill('Add a regression case')
  await field.evaluate((el) => el.setSelectionRange(6, 16, 'backward'))
  await reply()
  await selector.waitFor()
  assert.ok(await focused(field), 'A delayed preview must leave the feedback editor focused')
  assert.deepEqual(
    await field.evaluate((el) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
    [6, 16, 'backward'],
  )
  await page.keyboard.type('rounding')
  assert.equal(await field.inputValue(), 'Add a rounding case')
  assert.equal(await selector.inputValue(), '')
  await button('Close review').press('Enter')
  assert.ok(await focused(verify), 'Closing the preview should return to its trigger')
  await field.fill('Add a regression case')
  await request()
  await reply()
  await selector.waitFor()
  assert.ok(await focused(selector), 'The picker should be ready for the next keystroke')
  await selector.selectOption(fingerprint)
  assert.match(await card.innerText(), /latest run must pass/)
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(await events(), [])
  await run.press('Enter')
  assert.deepEqual(await events(), [
    { type: 'runCheck', data: { ...target, review: preview.review, fingerprint } },
  ])
  assert.ok(await accept.isDisabled())
  assert.ok(await back.isDisabled())
  await show({ checkRuns: [running] })
  await page.evaluate(() => window.started('first'))
  assert.ok(await focused(page.getByRole('region', { name: 'Final revision checks' })))
  await button('Stop check').click()
  assert.deepEqual(await events(), [{ type: 'stopCheck', data: { ...target, run: running.id } }])
  assert.ok(await accept.isDisabled())
  assert.ok(await back.isDisabled())

  for (const latest of [
    fail,
    { ...fail, status: 'cancelled' },
    { ...pass, finalAttempt: 'older' },
    { ...pass, revision: 'b'.repeat(40) },
  ]) {
    await show({ checkRuns: [latest] })
    assert.ok(await accept.isDisabled())
    assert.ok(await back.isEnabled())
    assert.equal(await field.inputValue(), 'Add a regression case')
    assert.ok(await verify.isEnabled())
  }
  await show({ checkRuns: [pass, { ...fail, startedAt: 10, endedAt: 11 }] })
  assert.ok(await accept.isDisabled())
  await show({ checkRuns: [fail, pass] })
  assert.ok(await accept.isEnabled())
  assert.equal(await field.inputValue(), 'Add a regression case')
  assert.deepEqual(await events(), [])
  await accept.press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'resolve',
      data: { id: issue.id, answer: 'Accept result', reviewChanges: undefined, finalCheck: pass.id },
    },
  ])

  const receipt = page.getByRole('region', { name: 'Accepted final check' })
  const accepted = {
    closed: 'Accept result',
    checkRuns: [fail, pass],
    acceptance: { at: 10, attempt: attempt.id, revision: after.revision, decisions: [], finalCheck: pass.id },
  }
  await show(accepted)
  await receipt.locator('summary[data-check-run=second]').press('Enter')
  const body = await receipt.innerText()
  assert.ok(body.includes(after.revision) && body.includes(checkout.cwd))
  assert.ok(await receipt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  // Only an explicit preview reads GitHub. A separate click must approve each action.
  await page.evaluate(() => {
    window.events.push = function (event) {
      Array.prototype.push.call(this, event)
      const opened = window.events.some((e) => e.type === 'confirmPullDelivery')
      const view = {
        repo: 'example/payments',
        account: 'alex',
        head: 'fix/total',
        base: 'trunk',
        revision: 'a'.repeat(40),
        baseOid: 'b'.repeat(40),
        title: 'Correct the total',
        patch: '+price * count',
      }
      if (event.type === 'previewPullDelivery')
        return opened
          ? {
              ...view,
              operation: 'merge',
              approval: 'merge-id',
              number: 8,
              checks: 'SUCCESS',
              review: 'APPROVED',
              mergeState: 'CLEAN',
            }
          : { ...view, operation: 'publish', approval: 'create-id', body: 'The verified change' }
      if (event.type === 'confirmPullDelivery')
        return { ...view, number: 8, state: event.data.operation === 'publish' ? 'published' : 'merged' }
    }
  })
  await button('Preview pull request').click()
  await button('Publish pull request').waitFor()
  assert.equal(await page.evaluate(() => window.events.length), 1)
  await page.getByText('Review diff', { exact: true }).click()
  await page.getByText('+price * count', { exact: true }).waitFor()
  await button('Publish pull request').click()
  await button('Refresh delivery').click()
  const merge = button('Merge pull request #8')
  await merge.waitFor()
  assert.equal(await page.evaluate(() => window.events.length), 3)
  await merge.click()
  await page.getByText('Merged on GitHub', { exact: true }).waitFor()
  assert.deepEqual(await events(), [
    { type: 'previewPullDelivery', data: { issue: issue.id } },
    { type: 'confirmPullDelivery', data: { issue: issue.id, operation: 'publish', approval: 'create-id' } },
    { type: 'previewPullDelivery', data: { issue: issue.id } },
    { type: 'confirmPullDelivery', data: { issue: issue.id, operation: 'merge', approval: 'merge-id' } },
  ])
  assert.ok(
    await page
      .getByRole('region', { name: 'Pull request delivery' })
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  for (const change of [
    { checkRuns: [fail] },
    { checkRuns: [pass, pass] },
    { checkRuns: [{ ...pass, finalReview: 'other' }] },
    { acceptance: { ...accepted.acceptance, at: 8 } },
    { acceptance: { ...accepted.acceptance, finalCheck: fail.id } },
  ]) {
    await show({ ...accepted, ...change })
    await page.getByText('Final check evidence unavailable.').waitFor()
    assert.equal(await receipt.count(), 0)
  }
  await show({ ...accepted, acceptance: { ...accepted.acceptance, finalCheck: undefined } })
  await page.getByText('No final check recorded at acceptance.').waitFor()
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
