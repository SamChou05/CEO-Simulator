// Run with node --test test/goal-review.integration.mjs
// Installed Codex and real Relay tools. Responses and repository changes are
// scripted locally, so this measures coordination, not model quality.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { goalUsage } from '../src/usage/goalUsage.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const goal = 'Show the approved retention period in the settings banner'
const question = 'How long should archived reports be kept?'
const answer = 'Keep reports for 30 days.'
const result = 'Settings now shows the approved 30-day retention period.'
const assignments = [
  { to: 'Policy', goal: 'Set retention in days', files: 'policy.json', expected: 'Approved period' },
  { to: 'Banner', goal: 'Format the retention banner', files: 'banner.cjs', expected: 'Readable label' },
]
const reports = ['policy.json sets days to 30.', 'banner.cjs formats the supplied period.']
const checkName = 'check-retention'

// Use literal objects in a disposable repository, separate from the CLI home
// and SQLite. The check can only pass on the combined fixture revision.
function checkout(root) {
  const cwd = join(root, 'settings')
  mkdirSync(cwd)
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, input, encoding: 'utf8' }).trim()
  git(['init', '--quiet', '--template=', '-b', 'main'])
  const files = {
    'relay.json': JSON.stringify({
      version: 1,
      actions: { [checkName]: { purpose: 'check', command: 'node verify.cjs' } },
    }),
    'verify.cjs': `
      const { days } = require('./policy.json')
      require('node:assert/strict').equal(require('./banner.cjs')(days), 'Keep reports for 30 days')
      require('node:child_process').execFileSync('git', ['rev-parse','HEAD'], {stdio:'inherit'})
    `,
  }
  let head
  function version(additions) {
    Object.assign(files, additions)
    const tree = git(
      ['mktree'],
      Object.entries(files)
        .map(
          ([path, data]) => '100644 blob ' + git(['hash-object', '-w', '--stdin'], data) + '\t' + path + '\n',
        )
        .join(''),
    )
    const author = 'Trial <trial@example.invalid> 1700000000 +0000'
    const parent = head ? 'parent ' + head + '\n' : ''
    head = git(
      ['hash-object', '-w', '-t', 'commit', '--stdin'],
      'tree ' + tree + '\n' + parent + 'author ' + author + '\ncommitter ' + author + '\n\nFixture\n',
    )
    git(['update-ref', 'refs/heads/main', head])
    git(['read-tree', '--reset', '-u', head])
    assert.equal(git(['status', '--porcelain']), '')
    return head
  }
  return { cwd, base: version({}), version, revision: () => git(['rev-parse', 'HEAD']) }
}

function verifyReports(input, active, children) {
  assert.equal(active.mode, 'continuation')
  assert.equal(active.delegate, false)
  const current = input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1)
  const parts = (role) =>
    current.filter((item) => item.role === role).flatMap((item) => item.content.map((part) => part.text))
  const body = providerGroup(parts('developer'), 'relayBody', active.groups.relayBody)
  for (const report of reports) assert.ok(!body.includes(report))
  const sources = JSON.parse(body.split('Prerequisite sources: ')[1].split('\n')[0])
  const results = JSON.parse(providerGroup(parts('user'), 'relayResults', active.groups.relayResults))
  assert.deepEqual(
    sources.map((row) => [row.task, row.worker, row.lastAttempt.id, row.status]),
    children.map((child) => [child.id, child.worker, child.attempts[0].id, 'completed']),
  )
  assert.deepEqual(
    results,
    sources.map((row, i) => ({ id: row.id, source: 'result', text: reports[i], truncated: false })),
  )
  return sources.map(({ task, worker, lastAttempt }) => ({ task, worker, attempt: lastAttempt.id }))
}

test(
  'one goal, parallel delegates, one blocker, checked lead review and durable acceptance',
  { timeout: 30000 },
  async (t) => {
    let p, repo, revision, deliveredReports
    const task = (key) => p.tasks.find((row) => row.id === key)
    const children = () => p.tasks.filter((row) => row.parent === goalId)
    const goalId = id()
    const delegated = []
    const starts = []
    const finished = []
    function observe({ method, params }) {
      if (method === 'turn/started') starts.push([params.threadId, params.turn.id])
      if (method === 'turn/completed') finished.push(params.turn.id)
    }
    // Wait for both model requests, not an arbitrary delay. The independent
    // worker can then finish while Policy is blocked on a live tool request.
    const activeChildren = new Set()
    const scriptedResponse = async ({ input }, n) => {
      assert.ok(n <= 8, 'Unexpected extra model request')
      const latest = input.findLast((item) => item.role === 'user').content.at(-1).text
      const output =
        input.at(-1).type === 'function_call_output' ? JSON.parse(input.at(-1).output) : undefined
      const marker = activeMarker(input)
      const current = task(marker.task)
      assert.equal(current.title, latest)
      assert.equal(current.worker, marker.worker)
      assert.equal(current.attempts.at(-1).id, marker.attempt)
      if (latest === goal) {
        assert.equal(marker.task, goalId)
        if (marker.mode === 'continuation') {
          deliveredReports = verifyReports(input, marker, children())
          return result
        }
        if (!output) return tool('relay_team', {})
        if (output.team) {
          for (const { to } of assignments)
            assert.ok(output.team.some((w) => w.name === to && w.receiveDelegation))
        } else {
          assert.equal(output.worker, assignments[delegated.length].to)
          assert.equal(task(output.task).parent, goalId)
          delegated.push(output.task)
        }
        const next = assignments[delegated.length]
        return next ? tool('relay_delegate', { ...next, context: goal }) : 'Waiting for both reports.'
      }
      const index = assignments.findIndex((a) => a.goal === latest)
      assert.ok(index >= 0, 'Unexpected user input')
      assert.equal(current.parent, goalId)
      if (output !== undefined) {
        assert.equal(index, 0)
        assert.equal(output, answer)
        revision = repo.version({ 'policy.json': '{"days":30}' })
        return reports[0]
      }
      activeChildren.add(marker.task)
      await until(
        () => activeChildren.size === 2 && task(goalId).status === 'waiting',
        'overlapping delegates',
      )
      if (index === 0)
        return tool('relay_decide', {
          question,
          reason: 'Policy is unspecified.',
          recommendation: 'Choose the approved retention window.',
        })
      await until(() => p.issues.some((i) => i.kind === 'question' && !i.closed), 'policy blocker')
      repo.version({ 'banner.cjs': "module.exports = days => 'Keep reports for ' + days + ' days'" })
      return reports[1]
    }
    const { root, c, requests } = await isolated(t, scriptedResponse, undefined, {
      input_tokens: 3,
      input_tokens_details: { cached_tokens: 1 },
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 1 },
      total_tokens: 4,
    })
    repo = checkout(root)
    const path = join(root, 'trial.sqlite')
    let store = new Store(path)
    store.save(makeProject('Settings', repo.cwd, 'main'))
    let relay
    function boot() {
      c.on('event', observe)
      relay = new Coordinator(store, c)
      p = relay.projects[0]
      relay.pumpAll()
    }
    boot()
    t.after(async () => {
      await relay.checks.close()
      store.close()
    })
    const action = (type, fields) => ({ type, project: p.id, key: id(), ...fields })
    const act = (type, fields) => relay.action(action(type, fields))
    const worker = (name, role, lead = false) => act('worker', { name, role, lead })
    const lead = await worker('Lead', 'Owner', true)
    const policy = await worker('Policy', 'Retention')
    const banner = await worker('Banner', 'Settings')
    const begin = performance.now()
    const submit = action('task', {
      key: goalId,
      worker: lead,
      title: goal,
      review: true,
      checkAfterDelegation: true,
      delegation: { mode: 'existing', limit: 2 },
    })
    assert.equal(await relay.action(submit), goalId)
    await until(
      () => p.issues.some((i) => !i.closed) && children().some((t) => t.status === 'completed'),
      'independent report while blocked',
    )
    const [blocked, done] = children()
    assert.deepEqual(delegated, [blocked.id, done.id])
    assert.deepEqual(task(goalId).deps, delegated)
    assert.deepEqual(
      children().map((t) => [t.worker, t.status, t.delegationOrigin]),
      [
        [policy, 'blocked', { from: lead, to: policy }],
        [banner, 'completed', { from: lead, to: banner }],
      ],
    )
    assert.equal(task(goalId).status, 'waiting')
    assert.equal(starts.length, 3)
    const [issue] = p.issues
    assert.ok(issue.request != null)
    assert.deepEqual(
      [issue.kind, issue.task, issue.worker, issue.title],
      ['question', blocked.id, policy, question],
    )
    assert.equal(done.result, reports[1])

    // Linking both child reports arms the check without a task edit.
    const snapshot = relay.snapshot().projects[0]
    const pending = snapshot.tasks.find((t) => t.id === goalId)
    const version = snapshot.issues.find((i) => i.id === issue.id).answerVersion
    assert.ok(version && pending.checkAfterDelegation && pending.requireCheck && pending.checkGeneration)
    assert.ok(pending.checkWaitingForReports)
    assert.equal(
      snapshot.issues.some((i) => i.kind === 'check' && i.task === goalId),
      false,
    )
    assert.equal(pending.checkRuns?.length ?? 0, 0)
    const respond = action('resolve', { id: issue.id, answer, expectedAnswerVersion: version })
    await relay.action(respond)
    await until(() => blocked.status === 'completed' && p.workers.every((w) => !w.run), 'both reports')
    assert.equal(blocked.result, reports[0])
    assert.equal(task(goalId).status, 'waiting')
    assert.equal(starts.length, 3)
    assert.notEqual(revision, repo.base)
    assert.equal(revision, repo.revision())

    // Cold restart with no outstanding provider request. Replay the goal
    // and answer with the original keys as if their receipts were lost.
    await relay.checks.close()
    const offline = once(c, 'offline')
    c.close()
    await offline
    for (const channel of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(channel)
    store.close()
    store = new Store(path)
    await c.connect()
    boot()
    assert.equal(await relay.action(submit), goalId)
    assert.equal(task(goalId).checkGeneration, pending.checkGeneration)
    await relay.action(respond)
    assert.equal(task(goalId).status, 'waiting')
    assert.deepEqual(task(goalId).deps, delegated)
    const ready = relay.snapshot().projects[0]
    assert.equal(ready.tasks.find((t) => t.id === goalId).checkWaitingForReports, undefined)
    assert.equal(ready.issues.filter((i) => i.kind === 'check' && i.task === goalId).length, 1)
    const preview = await act('checkPreview', { task: goalId })
    assert.deepEqual([preview.worker, preview.branch, preview.revision], [lead, 'main', revision])
    const [check] = preview.actions
    assert.deepEqual(
      [check.name, check.source, check.steps],
      [checkName, 'relay.json', [{ name: checkName, command: 'node verify.cjs' }]],
    )
    assert.equal(starts.length, 3)
    const approve = action('runCheck', {
      task: goalId,
      review: preview.review,
      fingerprint: check.fingerprint,
    })
    const run = await relay.action(approve)
    assert.equal(await relay.action(approve), run)
    await until(() => p.issues.some((i) => !i.closed), 'lead review')
    const review = p.issues.find((i) => !i.closed)
    assert.deepEqual(
      [review.kind, review.task, review.worker, review.result],
      ['review', goalId, lead, result],
    )
    const parent = task(goalId)
    assert.equal(parent.status, 'blocked')
    assert.equal(parent.checkRuns.length, 1)
    const [proof] = parent.checkRuns
    assert.deepEqual(
      [proof.id, proof.worker, proof.name, proof.fingerprint, proof.status, proof.code, proof.revision],
      [run, lead, checkName, check.fingerprint, 'passed', 0, revision],
    )
    assert.equal(
      proof.stdout.digest,
      createHash('sha256')
        .update(revision + '\n')
        .digest('hex'),
    )
    const [initial, final] = parent.attempts
    assert.equal(initial.before.revision, repo.base)
    assert.equal(initial.checkRunId, undefined)
    assert.deepEqual(
      [final.checkRunId, final.before.revision, final.after.revision],
      [run, revision, revision],
    )
    const accept = action('resolve', { id: review.id, answer: 'Accept result' })
    await relay.action(accept)
    await relay.action(accept)
    relay.pumpAll()
    const [saved] = store.load()
    const accepted = saved.issues.find((i) => i.id === review.id)
    assert.deepEqual(
      [accepted.closed, accepted.acceptance.attempt, accepted.acceptance.revision],
      ['Accept result', final.id, revision],
    )
    // Compare the stored links with sources actually delivered through the CLI.
    const acceptedRun = saved.tasks
      .find((t) => t.id === goalId)
      .attempts.find((a) => a.id === accepted.acceptance.attempt)
    assert.equal(deliveredReports.length, 2)
    assert.deepEqual(acceptedRun.delegatedReports, deliveredReports)
    assert.equal(initial.delegatedReports, undefined)
    assert.doesNotMatch(JSON.stringify(requests), /delegatedReports/)
    assert.equal(saved.issues.length, 2)
    assert.equal(saved.issues.find((i) => i.id === issue.id).closed, answer)
    assert.deepEqual(
      saved.notes.map((note) => [note.issue, note.worker, note.decision]),
      [[issue.id, policy, true]],
    )
    assert.equal(saved.messages.length, 0)
    assert.ok(saved.workers.every((w) => !w.run))
    assert.deepEqual(
      saved.tasks.map((t) => [t.id, t.result, t.status, t.attempts.length]),
      [
        [goalId, result, 'completed', 2],
        [blocked.id, reports[0], 'completed', 1],
        [done.id, reports[1], 'completed', 1],
      ],
    )
    const attempts = saved.tasks.flatMap((t) => t.attempts)
    const expectedStarts = 4
    assert.equal(new Set(attempts.map((a) => a.id)).size, expectedStarts)
    assert.equal(new Set(saved.workers.map((w) => w.codex)).size, 3)
    assert.equal(new Set(attempts.map((a) => a.turn)).size, expectedStarts)
    assert.equal(new Set(finished).size, expectedStarts)
    assert.equal(finished.length, expectedStarts)
    assert.equal(starts.length, expectedStarts)
    for (const a of attempts) {
      assert.equal(a.status, 'completed')
      const owner = saved.workers.find((w) => w.id === a.worker)
      assert.ok(starts.some(([thread, turn]) => thread === owner.codex && turn === a.turn))
      assert.ok(finished.includes(a.turn))
    }
    const [a, b] = children().map((t) => t.attempts[0])
    const overlapMs = Math.min(a.endedAt, b.endedAt) - Math.max(a.startedAt, b.startedAt)
    assert.ok(overlapMs > 0 && a.concurrent && b.concurrent)
    assert.deepEqual(Object.keys(saved.usage.roots), ['task:' + goalId])
    assert.deepEqual(
      [lead, policy, banner].map((id) => saved.usage.workers['worker:' + id].turns),
      [2, 1, 1],
    )
    const charged = saved.usage.roots['task:' + goalId].total
    assert.equal(charged, expectedStarts)
    assert.equal(requests.length, 8)
    // Synthetic counters exercise the actual CLI event stream. A tool response
    // can add another model request to a turn without adding a Relay start.
    const checkUsage = (meter, calls) => {
      assert.equal(meter.tokens, 4 * calls)
      assert.deepEqual(meter.breakdown, {
        inputTokens: 3 * calls,
        cachedInputTokens: calls,
        outputTokens: calls,
        reasoningTokens: calls,
      })
    }
    for (const [id, calls] of [
      [lead, [4, 1]],
      [policy, [2]],
      [banner, [1]],
    ]) {
      const runs = attempts.filter((run) => run.worker === id)
      assert.equal(runs.length, calls.length)
      runs.forEach((run, i) => checkUsage(run.meter, calls[i]))
      checkUsage(
        saved.usage.workers['worker:' + id].meter,
        calls.reduce((a, b) => a + b, 0),
      )
    }
    // Open the same aggregate from the lead and either delegate, using
    // the public project snapshot after the review and the cold restart.
    const view = relay.snapshot().projects[0]
    for (const taskId of [goalId, ...delegated]) {
      const usage = goalUsage(view, taskId)
      assert.equal(usage.root, 'task:' + goalId)
      assert.equal(usage.starts, expectedStarts)
      assert.equal(usage.reported, expectedStarts)
      assert.equal(usage.partial, false)
      checkUsage(usage, requests.length)
    }
    const metrics = {
      elapsedMs: Math.round(performance.now() - begin),
      overlapMs,
      delegates: delegated.length,
      linkedReports: acceptedRun.delegatedReports.length,
      answers: saved.issues.filter((i) => i.kind === 'question').length,
      relays: saved.messages.length,
      checks: parent.checkRuns.length,
      check: proof.name,
      revision,
      acceptances: saved.issues.filter((i) => i.acceptance).length,
      expectedStarts,
      starts: starts.length,
      charged,
      modelRequests: requests.length,
    }
    t.diagnostic('relay-goal ' + JSON.stringify(metrics))
  },
)
