import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('review the exact Claude files, edits, branch and command in separate steps', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const settings = { model: 'claude-sonnet-4-6', effort: 'medium' }
  const defaults = {
    id: 'default',
    provider: 'codex',
    name: 'Default',
    signedIn: true,
    online: true,
    models: [],
  }
  const account = {
    ...defaults,
    id: 'text',
    provider: 'claude',
    name: 'Analysis',
    models: [{ id: settings.model, efforts: ['medium'] }],
  }
  const worker = {
    ...settings,
    id: 'scout',
    name: 'Scout',
    role: 'Engineer',
    skin: 1,
    provider: 'claude',
    accountId: account.id,
    missionVersion: 'worker-version',
    nextSettings: settings,
    chat: [],
    lead: false,
    receiveDelegation: false,
  }
  const p = makeProject('Review', '/repo', 'main')
  p.workers.push(worker)
  const goal = 'Change the label'
  const base = { branch: 'main', revision: 'a'.repeat(40) }
  const path = 'src/label.ts'
  const before = 'const label = "Before"'
  const after = 'const label = "After"'
  const input = {
    review: 'input',
    title: goal,
    base,
    account: account.id,
    owner: worker.missionVersion,
    dirty: true,
    files: [{ path, text: before }],
  }
  const target = { cwd: '/worktrees/new', branch: 'relay/claude-change' }
  const patch = {
    target,
    review: 'proposal',
    summary: 'Change the label text',
    changes: [{ path, text: after, edits: [{ before, after, start: 0, line: 1 }] }],
  }
  const applied = { ...target, revision: 'b'.repeat(40), attempt: 'attempt', paths: [path] }
  const check = {
    ...applied,
    worker: worker.id,
    review: 'command',
    finalReview: 'issue',
    finalAttempt: 'attempt',
    warnings: [],
    actions: [
      {
        name: 'test',
        source: 'package.json',
        launch: 'npm run test',
        steps: [{ name: 'test', command: 'node check.js' }],
        fingerprint: 'fingerprint',
      },
    ],
  }
  const render = async (kind, id) => {
    const state = { projects: [p], online: true, signedIn: true, accounts: [defaults, account] }
    await page.evaluate(
      ([args, replies]) => {
        document.querySelector('.shade').className =
          args[1].kind === 'thread' ? 'shade drawer panel-thread' : 'shade panel-issue'
        window.responses = replies
        window.show(args)
      },
      [
        [p, { kind, id }, state],
        {
          previewClaudeCode: input,
          task: 'task',
          previewClaudePatch: patch,
          applyClaudePatch: applied.revision,
          checkPreview: check,
        },
      ],
    )
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.filter((e) => e.type))
  await render('thread', worker.id)
  await page.getByText('Propose code changes', { exact: true }).click()
  await page.getByRole('textbox', { name: 'Goal', exact: true }).fill(goal)
  await page.getByLabel('Relative file paths, one per line').fill(path)
  await button('Review files').click()
  await page.getByText(before, { exact: true }).waitFor()
  assert.equal((await events()).length, 1)
  await page.getByRole('textbox', { name: 'Goal', exact: true }).fill('another goal')
  assert.equal(await button('Send files to Claude').count(), 0)
  await page.getByRole('textbox', { name: 'Goal', exact: true }).fill(goal)
  await button('Review files').click()
  await button('Send files to Claude').click()
  const request = (await events()).at(-1)
  assert.equal(request.type, 'task')
  assert.equal(request.data.claudePatch, input.review)
  assert.equal(request.data.review, true)
  assert.doesNotMatch(JSON.stringify(request), /Before/)
  const attempt = {
    id: 'attempt',
    worker: worker.id,
    accountId: account.id,
    provider: 'claude',
    turn: 'turn',
    status: 'completed',
    cwd: '',
    startedAt: 1,
    endedAt: 2,
    settings,
  }
  const result = JSON.stringify(patch.changes)
  const task = {
    worker: worker.id,
    id: 'task',
    title: goal,
    expected: 'Propose edits',
    claudePatch: { base, paths: [path], account: account.id },
    status: 'blocked',
    at: 1,
    deps: [],
    result,
    review: true,
    assignmentVersion: 'version',
    attempts: [attempt],
  }
  const issue = {
    kind: 'review',
    worker: worker.id,
    id: 'issue',
    task: task.id,
    title: 'Review result',
    at: 3,
    result,
  }
  p.tasks.push(task)
  p.issues.push(issue)
  await render('issue', issue.id)
  await button('Review proposed edits').click()
  await page.getByText(after, { exact: true }).first().waitFor()
  assert.equal((await events()).at(-1).type, 'previewClaudePatch')
  await button('Create reviewed branch').click()
  const branch = (await events()).at(-1)
  assert.equal(branch.type, 'applyClaudePatch')
  assert.equal(branch.data.review, patch.review)
  assert.doesNotMatch(JSON.stringify(branch), /After/)
  issue.claudeChange = applied
  await render('issue', issue.id)
  await button('Verify final revision').click()
  await page.getByLabel('Check to run').selectOption('fingerprint')
  await page.getByText('node check.js', { exact: true }).waitFor()
  assert.equal((await events()).at(-1).type, 'checkPreview')
  await button('Run check').click()
  const command = (await events()).at(-1)
  assert.equal(command.type, 'runCheck')
  assert.equal(command.data.fingerprint, 'fingerprint')
  const stream = { bytes: 0, digest: 'a'.repeat(64) }
  issue.checkRuns = [
    {
      ...check,
      id: 'run',
      name: 'test',
      source: 'package.json',
      status: 'passed',
      startedAt: 4,
      endedAt: 5,
      code: 0,
      stdout: stream,
      stderr: stream,
    },
  ]
  await render('issue', issue.id)
  await button('Accept result').click()
  const accepted = (await events()).at(-1)
  assert.equal(accepted.type, 'resolve')
  assert.equal(accepted.data.finalCheck, 'run')
  assert.deepEqual(errors, [])
})
