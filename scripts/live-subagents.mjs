// Two real provider turns. No user checkout, chat or project brief.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { configuredGemini } from '../server/providers/antigravity/profiles.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { traceService } from '../server/traces.mjs'

if (process.argv[2] !== '--live' || !process.argv[3]) {
  console.log(
    'Use --live <Google profile> [Codex model] to spend one real Codex turn and one Gemini Low call on synthetic inputs.',
  )
  process.exit(0)
}
const gemini = configuredGemini([]).filter((x) => x.accountId === process.argv[3])
assert.equal(gemini.length, 1, 'Choose a configured Google profile.')
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-live-helper-')))
const db = new Store(':memory:')
const client = new Codex()
let relay
try {
  process.chdir(cwd)
  execFileSync('git', ['init', '-q', '--template=', '-b', 'main'])
  execFileSync('git', [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Fixture',
    '--allow-empty',
  ])
  const seed = makeProject('Synthetic helper test', cwd, 'main')
  seed.workerLimit = 2
  db.save(seed)
  // Recording is confined to this trial's empty in-memory store.
  const traces = traceService(db.db)
  traces.request({ space: 'coding', action: 'settings', enabled: true, days: 30, expected: 0 })
  await client.connect()
  assert(client.signedIn, 'Codex sign-in required.')
  relay = new Coordinator(db, client, () => {}, { subagents: { gemini } })
  await relay.subagents.refresh()
  const [p] = relay.projects
  const routes = relay.subagents
    .snapshot()
    .find((r) => r.provider === 'gemini')
    ?.choices.filter((x) => ['gemini-helium', 'gemini-4-hydrogen'].includes(x.model) && x.effort === 'low')
  assert(routes?.length, 'No eligible Gemini model.')
  const act = (type, data) => relay.action({ key: id(), type, project: p.id, ...data })
  const worker = await act('worker', {
    name: 'Lead',
    role: 'Coordinate the synthetic test',
    lead: true,
    model: process.argv[4] ?? '',
  })
  const target = await act('task', {
    worker,
    title:
      'Test Relay delegation. Invoke relay_delegate once with your choice of the approved Gemini routes, to MathCheck, role Arithmetic reviewer, goal "Reply with just the decimal product of 37 and 19". Do not calculate it yourself. No other tools, file access or external actions. Return just the answer received inline. If delegation fails, report failure.',
    subagentKeys: routes.map((r) => r.key),
    delegation: { mode: 'project', limit: 1 },
    turnCeiling: 2,
    review: true,
  })
  const t = p.tasks.find((t) => t.id === target)
  const until = Date.now() + 150000
  while (Date.now() < until && !t.result && !p.issues.some((i) => !i.closed)) {
    await delay(200)
  }
  const [helper] = t.subagents ?? []
  console.log({
    lead: t.attempts?.at(-1)?.settings?.model ?? client.accountDefault,
    status: t.status,
    model: helper?.model,
    effort: helper?.effort,
    helper: helper?.status,
    turns: p.usage?.roots['task:' + t.id]?.total,
    issues: p.issues.map((i) => i.kind),
  })
  if (process.argv[4]) assert.equal(t.attempts?.at(-1)?.settings?.model, process.argv[4])
  assert.equal(helper?.status, 'completed')
  assert(routes.some((r) => r.key === helper.key))
  assert.ok(helper.result.trim() === '703')
  assert.ok(t.result?.includes('703'))
  assert.equal(p.usage.roots['task:' + t.id].total, 2)
  assert.ok(db.load()[0].tasks[0].subagents[0].result.trim() === '703')
  const { runs } = traces.request({ space: 'coding', action: 'inspect' })
  assert.equal(runs.length, 2)
  const lead = runs.find((run) => run.provider === 'codex')
  const child = runs.find((run) => run.provider === 'gemini')
  assert.equal(lead?.status, 'succeeded')
  assert.equal(lead.coverage, 'events')
  assert.ok(lead.events.some((event) => event.kind === 'tool.succeeded' && event.tool === 'other'))
  assert.equal(child?.status, 'succeeded')
  assert.equal(child.operation, 'subagent')
  assert.equal(child.coverage, 'summary')
  assert.equal(child.model, helper.model)
  assert.equal(child.parent, lead.id)
  assert.ok(lead.task && lead.task === child.task && lead.task !== target)
  const recorded = JSON.stringify(runs)
  for (const value of [cwd, target, worker, p.id, helper.key, 'MathCheck', 'decimal product', '"703"'])
    assert.ok(!recorded.includes(value), 'Private trial data appeared in a trace.')
  console.log('Live delegation passed. Verified both answers, the saved receipt and two linked traces.')
} finally {
  await relay?.subagents.close()
  client.close()
  db.close()
  process.chdir(tmpdir())
  rmSync(cwd, { recursive: true, force: true })
}
