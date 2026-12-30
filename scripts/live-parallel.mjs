// Live Codex wall time, concurrency and usage for the same feature in three modes.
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
import { gradeFiles } from './coding-cases.mjs'

const [, , flag, name, mode] = process.argv
const paced = mode === 'lead' && process.argv[5] === '--pace-review'
if (
  flag !== '--live' ||
  process.argv.length !== (paced ? 6 : 5) ||
  !['inbox', 'search'].includes(name) ||
  !['solo', 'parallel', 'lead'].includes(mode)
) {
  console.log(
    'Use --live inbox|search solo|parallel|lead for one disposable project on the signed-in account (1, 2 or 4 planned turns, up to two additional turns). Optional --pace-review delays a lead review by 90 seconds.',
  )
  process.exit(0)
}

const { trial } = await import('./parallel/' + name + '.mjs')
const { files, parts, check } = trial
const solo = mode === 'solo'
const delegated = mode === 'lead'
const edit = parts.flatMap((p) => p.edit)
const suites = [...parts.map((p) => p.test), check]
const visible = Object.fromEntries(parts.map((p) => [p.name + '.test.mjs', p.test]))
assert.equal(parts.length, 2)
assert.equal(new Set(edit).size, edit.length)
assert.ok(edit.every((f) => Object.hasOwn(files, f)))
const limit = (solo ? 1 : delegated ? 4 : 2) + 2
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-parallel-')))
const env = {
  HOME: cwd,
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}
const git = (...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  }).trim()
const digest = (value) => createHash('sha256').update(value).digest('hex')
const cleanSource = (file) => {
  const path = join(cwd, file)
  const stat = lstatSync(path)
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 65536)
  return readFileSync(path, 'utf8')
}
const submission = () => Object.fromEntries(Object.keys(files).map((f) => [f, cleanSource(f)]))

const solutionHash = () => digest(JSON.stringify(submission()))
const workload = digest(JSON.stringify(trial))
const brief = (part) =>
  part.name +
  ' owns only ' +
  part.edit.join(', ') +
  '. ' +
  part.title +
  ' Run node --test ' +
  part.name +
  '.test.mjs.'
const tests = 'node --test ' + Object.keys(visible).join(' ')
const instructions = [
  solo
    ? 'Implement both parts yourself. The ownership labels identify the parts.'
    : 'Delegate both parts in parallel to the two named existing engineers. Include the exact requirements, files and test for each. When both return, independently inspect git diff and run ' +
      tests +
      '. Do not implement changes yourself.',
  ...parts.map(brief),
  'Summarize changes, checks and remaining issues briefly.',
].join('\n')
const direct = (part) =>
  brief(part) +
  ' Another engineer owns the other part. Implement your part independently and summarize changes, checks and remaining issues briefly.'
const fixture = digest(
  JSON.stringify([workload, mode, mode === 'parallel' ? parts.map(direct) : instructions]),
)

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

let clock, endMs, verifiedMs, initial, final, solution, failure
const now = () => Math.round(performance.now() - clock)
const times = new Map()
let reviewWaitMs = 0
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

    const role = marker.lead
      ? marker.delegate
        ? 'lead'
        : 'review'
      : project.workers.find((w) => w.id === marker.worker).name
    if (role === 'review') {
      submitted = solutionHash()
      if (paced && !reviewWaitMs) {
        const waiting = now()
        await delay(90000)
        reviewWaitMs = now() - waiting
      }
    }
    starts.push({ thread: params.threadId, attempt: marker.attempt, role })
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
  if (method === 'turn/started' || method === 'turn/completed') {
    const key = JSON.stringify([q.threadId, q.turn.id])
    const time = times.get(key) ?? {}
    if (method === 'turn/started') time.startMs ??= now()
    else time.endMs ??= now()
    times.set(key, time)
  }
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
    if (cmd.includes('--test')) row.check = i.exitCode === 0 ? 'passed' : 'attempted'
    if (/\bgit\s+diff\b/.test(cmd)) row.diff = true
  }
  tools.set(JSON.stringify([q.threadId, q.turnId, 'native', i.id]), row)
})

function overlap(roles) {
  const [a, b] = parts.map((p) => roles.filter((r) => r.role === p.name))
  return a.reduce(
    (total, x) =>
      total +
      b.reduce((n, y) => n + Math.max(0, Math.min(x.endMs, y.endMs) - Math.max(x.startMs, y.startMs)), 0),
    0,
  )
}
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
      ...times.get(JSON.stringify([thread, run?.turn])),
      tokens: run?.meter?.tokens ?? null,
      tools: actions
        .filter((x) => x.thread === thread && x.turn === run?.turn)
        .map(({ thread, turn, ...x }) => x),
    }
  })
  const complete =
    excessStarts === 0 &&
    starts.length > 0 &&
    sum((w) => w.turns) === starts.length &&
    attempts.length === starts.length &&
    roles.every((r) => r.tokens > 0 && r.startMs >= 0 && r.endMs > r.startMs) &&
    workers.every((w) => !w.partial && w.tokens > 0) &&
    attempts.every((a) => a.turn && a.meter?.tokens > 0 && !a.meter.partial) &&
    tokens === input + output &&
    tokens === attempts.reduce((n, a) => n + a.meter.tokens, 0) &&
    tokens === [...samples.values()].reduce((n, t) => n + t, 0) &&
    roles.reduce((n, r) => n + r.tools.length, 0) === tools.size
  return {
    name,
    mode,
    workload,
    initial,
    final,
    solution,
    failure,
    endMs,
    wallMs: verifiedMs ?? (clock != null ? now() : null),
    ...(paced && { reviewWaitMs }),
    overlapMs: solo || !complete ? null : overlap(roles),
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

  initial = suites.map((s) => gradeFiles(files, s))
  assert.ok(
    initial.every((s) => !s.ok),
    'Expected every suite to expose missing behavior',
  )
  git('init', '--quiet', '--template=', '-b', 'main')
  for (const [file, text] of Object.entries({ ...files, ...visible })) writeFileSync(file, text)
  git('add', '--', ...Object.keys(files), ...Object.keys(visible))
  git('-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', 'commit', '-qm', 'Baseline')
  const head = git('rev-parse', 'HEAD')
  await client.connect()
  assert.ok(client.signedIn && client.accountDefault)
  db.save(
    Object.assign(makeProject('Live workload', cwd, 'main'), {
      model: client.accountDefault,
      effort: 'low',
    }),
  )
  relay = new Coordinator(db, client)
  project = relay.projects[0]
  const act = (type, data) => relay.action({ type, project: project.id, key: id(), ...data })
  const lead = delegated && (await act('worker', { name: 'Lead', role: 'Lead reviewer', lead: true }))
  const owners = []
  for (const name of solo ? ['Engineer'] : parts.map((p) => p.name))
    owners.push(await act('worker', { name, role: 'Implementation' }))
  // Start at dispatch. Include any explicitly requested review delay.
  clock = performance.now()
  if (solo || delegated) {
    await act('task', {
      worker: lead || owners[0],
      title: instructions,
      ...(delegated ? { delegation: { mode: 'existing', limit: 2 } } : { files: edit.join(', ') }),
    })
  } else {
    for (const [i, part] of parts.entries())
      await act('task', {
        worker: owners[i],
        title: direct(part),
        files: part.edit.join(', '),
      })
  }
  while (project.tasks.some((t) => t.status !== 'completed') || project.workers.some((w) => w.run)) {
    const issue = project.issues.find((i) => !i.closed)
    if (
      excessStarts ||
      issue ||
      now() > 420000 ||
      project.tasks.some((t) => ['failed', 'interrupted'].includes(t.status))
    ) {
      failure = excessStarts
        ? 'turn limit'
        : /429|Too Many Requests/i.test(issue?.reason || '')
          ? 'rate limit'
          : issue?.kind || 'incomplete'
      throw new Error(failure)
    }
    await delay(50)
  }
  endMs = now()
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(readdirSync(cwd).sort(), ['.git', ...Object.keys(files), ...Object.keys(visible)].sort())
  for (const [file, text] of Object.entries(visible)) assert.equal(cleanSource(file), text)
  const code = submission()
  solution = solutionHash()
  final = suites.map((s) => gradeFiles(code, s))
  verifiedMs = now()
  assert.deepEqual(git('diff', '--name-only', 'HEAD').split('\n').sort(), [...edit].sort())
  for (const path of Object.keys(files)) assert.equal(code[path] !== files[path], edit.includes(path))
  assert.ok(
    final.every((s, i) => s.ok && s.tests === initial[i].tests),
    'Independent tests failed',
  )
  const result = report()
  assert.ok(result.complete, 'Incomplete telemetry')
  assert.ok(
    owners.every((id) => project.tasks.some((t) => t.worker === id)),
    'Missing engineer',
  )
  if (!solo) assert.ok(result.overlapMs > 0, 'Engineer turns did not overlap')
  if (delegated) {
    const parent = project.tasks.find((t) => t.worker === lead)
    const children = project.tasks.filter((t) => t.parent === parent.id)
    assert.equal(children.length, 2)
    assert.ok(
      children.every((c) => parent.attempts.some((a) => a.delegatedReports?.some((r) => r.task === c.id))),
    )
    assert.equal(submitted, solution)
    const review = result.roles.filter((r) => r.role === 'review').flatMap((r) => r.tools)
    assert.ok(
      review.some((t) => t.diff) && review.some((t) => t.check === 'passed'),
      'Missing review evidence',
    )
  }
  verified = true
} catch (e) {
  failure ??= e.message.split('\n')[0].slice(0, 100)
  throw e
} finally {
  console.log(JSON.stringify(report()))
  relay?.ci.close()
  await relay?.checks.close()
  client.close()
  db.close()
  process.chdir(tmpdir())
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
}
