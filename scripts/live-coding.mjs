// One real implementation per invocation. Copy this script, coding-cases.mjs
// and fixture directories unchanged to each snapshot. Keep CLI, model and effort fixed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageSnapshot } from '../server/usage/index.mjs'
import { codingCases, gradeFiles } from './coding-cases.mjs'

const clarified = process.argv[3] === 'delegated-retry'
const multi = /^(usage|files)-(solo|delegated)$/.exec(process.argv[3])
const trial = multi
  ? (await import('./multifile/' + multi[1] + '.mjs')).trial
  : codingCases.find((t) => t.name === (clarified ? 'delegated' : process.argv[3]))
if (process.argv[2] !== '--live' || process.argv.length !== 4 || !trial) {
  console.log(
    'Pass --live with solo, delegated, delegated-retry, usage-solo, usage-delegated, files-solo or files-delegated. Uses one live turn for solo or up to three for delegation in a temporary checkout.',
  )
  process.exit(0)
}

const { name, file, source, test, check, title } = trial
const files = trial.files ?? { [file]: source }
const edit = trial.edit ?? [file]
const delegated = (multi?.[2] ?? name) === 'delegated'
const limit = delegated ? 3 : 1
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-coding-')))
const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = (...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, encoding: 'utf8' }).trim()
const digest = (value) => createHash('sha256').update(value).digest('hex')
const visible = 'visible.test.mjs'
const cleanSource = (file) => {
  const path = join(cwd, file)
  const stat = lstatSync(path)
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 65536)
  return readFileSync(path, 'utf8')
}
const submission = () => Object.fromEntries(Object.keys(files).map((f) => [f, cleanSource(f)]))
const solutionHash = (code) => digest(multi ? JSON.stringify(code) : code[file])

const db = new Store(':memory:')
const client = new Codex()
const starts = []
let excessStarts = 0
const tools = new Map()
const samples = new Map()
const rpc = client.rpc.bind(client)
let relay,
  project,
  submitted,
  verified = false
const prompt = [
  delegated &&
    'Delegate implementation to the existing Engineer. After the implementation comes back, independently review the diff and verify the fix. Do not implement it yourself.',
  title,
  clarified &&
    'The earlier fix passed visible tests but missed backward compatibility. Stored titles produced by the original short() must still match even when they differ from both the new title and the raw truncation.',
  'Change only ' +
    edit.join(' and ') +
    '. Run node --test visible.test.mjs. Summarize the fix and verification briefly.',
]
  .filter(Boolean)
  .join(' ')
const fixture = digest(
  JSON.stringify(multi ? [files, edit, test, check, prompt] : [file, source, test, check, prompt]),
)
const workload = multi && digest(JSON.stringify([files, edit, test, check, title]))
let previousStart = 0
client.rpc = async (method, params) => {
  if (method === 'thread/start') {
    assert.equal(params.cwd, cwd)
    const r = await rpc(method, {
      ...params,
      ephemeral: true,
      selectedCapabilityRoots: [],
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      config: {
        ...params.config,
        'features.apps': false,
        'features.plugins': false,
        'features.hooks': false,
        web_search: 'disabled',
        mcp_servers: {},
        project_doc_max_bytes: 0,
        'sandbox_workspace_write.network_access': false,
      },
      developerInstructions:
        params.developerInstructions +
        ' Work only in this temporary repository. No network, external tools, connectors, other directories, dependency installation or Git writes. Use the supplied tests unchanged.',
    })
    assert.ok(
      r.thread.ephemeral &&
        r.approvalPolicy === 'never' &&
        r.sandbox.type === 'workspaceWrite' &&
        r.sandbox.networkAccess === false,
    )
    return r
  }
  if (method === 'turn/start') {
    if (starts.length >= limit) {
      excessStarts++
      throw new Error('Live coding trial turn limit reached')
    }
    assert.equal(params.cwd, cwd)
    assert.equal(params.model, project.model)
    assert.equal(params.effort, project.effort)
    const marker = JSON.parse(params.additionalContext.relayActive.value)
    const role = marker.lead ? (marker.delegate ? 'lead' : 'review') : 'engineer'
    if (role === 'review') submitted = solutionHash(submission())
    starts.push({ thread: params.threadId, attempt: marker.attempt, role })
    // Space the separate roles out when using a shared account.
    if (starts.length > 1) await delay(multi ? Math.max(0, 25000 - (Date.now() - previousStart)) : 25000)
    previousStart = Date.now()
    return rpc(method, {
      ...params,
      approvalPolicy: 'never',
      sandboxPolicy: marker.lead
        ? { type: 'readOnly', networkAccess: false }
        : {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
    })
  }
  return rpc(method, params)
}

// Count attempted actions even on errors. Match start/completion by item ID.
// Dynamic tools appear on both streams, so count only the actual RPC here.
client.on('request', ({ method, params: q }) => {
  if (method === 'item/tool/call')
    tools.set(JSON.stringify([q.threadId, q.turnId, 'relay', q.callId]), {
      thread: q.threadId,
      turn: q.turnId,
      kind: q.tool,
    })
})
client.on('event', ({ method, params: q }) => {
  if (method === 'thread/tokenUsage/updated' && q.tokenUsage?.total?.totalTokens > 0)
    samples.set(q.threadId, q.tokenUsage.total.totalTokens)
  if (!['item/started', 'item/completed'].includes(method)) return
  const i = q.item
  if (
    ![
      'commandExecution',
      'fileChange',
      'webSearch',
      'mcpToolCall',
      'collabAgentToolCall',
      'imageView',
      'imageGeneration',
    ].includes(i?.type)
  )
    return
  const row = { thread: q.threadId, turn: q.turnId, kind: i.type }
  if (i.type === 'commandExecution') {
    const cmd = i.command || ''
    if (cmd.includes('visible.test.mjs') && cmd.includes('--test'))
      row.check = i.exitCode === 0 ? 'passed' : 'attempted'
    if (/\bgit\s+diff\b/.test(cmd)) row.diff = true
  }
  tools.set(JSON.stringify([q.threadId, q.turnId, 'native', i.id]), row)
})

function report() {
  const workers = project ? usageSnapshot(project).workers : []
  const attempts = [...(project?.tasks ?? []), ...(project?.messages ?? [])].flatMap((t) => t.attempts ?? [])
  const sum = (f) => workers.reduce((n, w) => n + (f(w) ?? 0), 0)
  const tokens = sum((w) => w.tokens)
  const input = sum((w) => w.breakdown?.inputTokens)
  const cached = sum((w) => w.breakdown?.cachedInputTokens)
  const output = sum((w) => w.breakdown?.outputTokens)
  const actions = [...tools.values()]
  const roles = starts.map(({ thread, attempt, role }) => {
    const run = attempts.find(
      (a) => a.id === attempt && project.workers.some((w) => w.id === a.worker && w.codex === thread),
    )
    return {
      role,
      tokens: run?.meter?.tokens ?? null,
      tools: actions
        .filter((x) => x.thread === thread && x.turn === run?.turn)
        .map(({ thread, turn, ...x }) => x),
    }
  })
  const complete =
    excessStarts === 0 &&
    starts.length === limit &&
    sum((w) => w.turns) === limit &&
    attempts.length === limit &&
    roles.every((r) => r.tokens > 0) &&
    workers.every((w) => !w.partial && w.tokens > 0) &&
    attempts.every((a) => a.turn && a.meter?.tokens > 0 && !a.meter.partial) &&
    tokens === input + output &&
    tokens === attempts.reduce((n, a) => n + a.meter.tokens, 0) &&
    tokens === [...samples.values()].reduce((n, t) => n + t, 0) &&
    roles.reduce((n, r) => n + r.tools.length, 0) === tools.size
  return {
    name,
    ...(multi && { mode: multi[2], workload }),
    clarified,
    fixture,
    model: project?.model,
    effort: project?.effort,
    verified,
    complete,
    excessStarts,
    turns: starts.length,
    roles,
    calls: tools.size,
    tokens: tokens || null,
    input,
    cached,
    output,
  }
}
try {
  process.chdir(cwd)
  const suites = [test, check]
  const initial = suites.map((s) => gradeFiles(files, s))
  assert.ok(
    initial.every((s) => !s.ok),
    'Expected both suites to expose the original bug',
  )
  git('init', '--quiet', '--template=', '-b', 'main')
  for (const [path, text] of Object.entries(files)) writeFileSync(path, text)
  writeFileSync(visible, test)
  git('add', '--', ...Object.keys(files), visible)
  git('-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', 'commit', '-qm', 'Baseline')
  const head = git('rev-parse', 'HEAD')
  await client.connect()
  assert.ok(client.signedIn && client.accountDefault)
  db.save(
    Object.assign(makeProject('Code trial', cwd, 'main'), { model: client.accountDefault, effort: 'low' }),
  )
  relay = new Coordinator(db, client)
  project = relay.projects[0]
  const act = (type, data) => relay.action({ type, project: project.id, key: id(), ...data })
  const lead = delegated && (await act('worker', { name: 'Lead', role: 'Lead reviewer', lead: true }))
  const engineer = await act('worker', { name: 'Engineer', role: 'Implementation' })
  const goal = await act('task', {
    worker: lead || engineer,
    title: prompt,
    ...(delegated ? { delegation: { mode: 'existing', limit: 1 } } : { files: edit.join(', ') }),
  })
  const parent = project.tasks.find((t) => t.id === goal)
  const deadline = Date.now() + 360000
  while (parent.status !== 'completed' || project.workers.some((w) => w.run)) {
    if (excessStarts) throw new Error('Unexpected follow-up beyond the live coding trial turn limit')
    const issue = project.issues.find((i) => !i.closed)
    if (
      issue ||
      Date.now() > deadline ||
      project.tasks.some((t) => ['failed', 'interrupted'].includes(t.status))
    )
      throw new Error(
        /429|Too Many Requests/i.test(issue?.reason || '')
          ? 'Provider rate limit'
          : 'Trial stopped: ' + (issue?.kind || parent.status),
      )
    await delay(200)
  }
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(readdirSync(cwd).sort(), ['.git', ...Object.keys(files), visible].sort())
  assert.deepEqual(
    git('status', '--porcelain')
      .split('\n')
      .map((s) => s.trim())
      .sort(),
    edit.map((f) => 'M ' + f).sort(),
  )
  assert.equal(cleanSource(visible), test)
  const code = submission()
  for (const path of Object.keys(files)) assert.equal(code[path] !== files[path], edit.includes(path))
  if (delegated) {
    const children = project.tasks.filter((t) => t.parent === goal)
    assert.equal(children.length, 1)
    assert.equal(children[0].worker, engineer)
    assert.equal(children[0].status, 'completed')
    assert.equal(parent.attempts[1]?.delegatedReports?.[0]?.task, children[0].id)
    assert.equal(submitted, solutionHash(code))
  }
  const final = suites.map((s) => gradeFiles(code, s))
  console.log(JSON.stringify({ initial, final, solution: solutionHash(code) }))
  assert.ok(
    final.every((s, i) => s.ok && s.tests === initial[i].tests),
    'Independent verification failed',
  )
  assert.ok(report().complete, 'Incomplete telemetry')
  if (multi) {
    const { roles } = report()
    assert.deepEqual(
      roles.map((r) => r.role),
      delegated ? ['lead', 'engineer', 'review'] : ['engineer'],
    )
    for (const row of roles.filter((r) => r.role !== 'lead')) {
      assert.ok(
        row.tools.some((t) => t.check === 'passed'),
        'Missing successful test command for ' + row.role,
      )
      if (row.role === 'review')
        assert.ok(
          row.tools.some((t) => t.diff),
          'Missing independent diff review',
        )
    }
  }
  verified = true
} finally {
  console.log(JSON.stringify(report()))
  relay?.ci.close()
  await relay?.checks.close()
  client.close()
  db.close()
  process.chdir(tmpdir())
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
}
