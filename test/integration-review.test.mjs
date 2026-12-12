import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { mock } from 'node:test'

// Drive real handoff and physical file checks with an immutable synthetic
// commit graph. Node 22 requires an opt-in flag for ESM module mocks.
test('review compares recorded commits independently across receiving checkouts', async (t) => {
  if (!mock.module) {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const run = spawnSync(process.execPath, ['--experimental-test-module-mocks', import.meta.filename], {
      env,
      encoding: 'utf8',
      timeout: 15000,
    })
    assert.equal(run.status, 0, run.stdout + run.stderr)
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'relay-review-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const qa = join(root, 'qa')
  mkdirSync(qa)
  for (const cwd of [root, qa]) for (const path of ['api', 'web']) writeFileSync(join(cwd, path), 'ok')

  // R forks to A and B, M combines them, S supersedes A, L adds unrelated work.
  const [R, A, B, M, S, L] = [...'1abcde'].map((c) => c.repeat(40))
  const parents = { [R]: [], [A]: [R], [B]: [R], [M]: [A, B], [S]: [A], [L]: [A] }
  const trees = { [R]: '0001', [A]: '1000', [B]: '0101', [M]: '1100', [S]: '2000', [L]: '1010' }
  function ancestors(tip) {
    const all = new Set([tip])
    for (const sha of all) for (const parent of parents[sha]) all.add(parent)
    return all
  }
  const heads = new Map([
    [root, L],
    [qa, R],
  ])
  let dirty = false,
    onCheck,
    hidden = false,
    failed = false
  const branches = new Map([
    [root, 'trunk'],
    [qa, 'feature/qa'],
  ])
  mock.module('../server/git.mjs', {
    namedExports: {
      dispatchBranches: () => branches,
      inspect: async (cwd) => ({ branch: branches.get(cwd), head: heads.get(cwd), rows: new Map() }),
      git: async (cwd, args) => {
        assert.ok(heads.has(cwd))
        if (failed) throw new Error('sensitive Git detail')
        if (args[0] === 'ls-files')
          return args
            .slice(4)
            .filter((path) => path !== 'gone')
            .map((path) => (hidden ? 'h ' : 'H ') + path + '\0')
            .join('')
        if (args[1] === 'merge-base') {
          const [base, tip] = args.slice(-2)
          return [...ancestors(base)].find((k) => ancestors(tip).has(k))
        }
        assert.equal(args[1], 'diff')
        const [from, to] = args.slice(-3)
        return ['api', 'web', 'other', 'gone']
          .map((path, i) => {
            if (trees[from][i] === trees[to][i]) return ''
            const deleted = path === 'gone'
            return (
              ':100644 ' +
              (deleted ? '000000' : '100644') +
              ' ' +
              from +
              ' ' +
              to +
              (deleted ? ' D\0' : ' M\0') +
              path +
              '\0'
            )
          })
          .join('')
      },
    },
  })
  mock.module('../server/checks/checkout.mjs', {
    namedExports: {
      inspectCheckout: async (project, cwd) => {
        assert.equal(project, cwd)
        assert.ok(heads.has(cwd))
        return { cwd, branch: branches.get(cwd), revision: heads.get(cwd), identity: cwd, dirty }
      },
      checkCheckout: async (project, cwd) => {
        assert.equal(project, root)
        assert.ok(heads.has(cwd))
        if (dirty)
          throw new Error(
            'This checkout has staged, unstaged or untracked changes. Review them before checking.',
          )
        onCheck?.(cwd)
        return { cwd, branch: branches.get(cwd), revision: heads.get(cwd), identity: cwd }
      },
    },
  })
  const { reviewIntegration } = await import('../server/integration-review.mjs')
  const { verifyHandoff } = await import('../server/handoffs.mjs')
  const state = (revision) => ({ revision, branch: 'source', dirty: false })
  const producer = (id, revision) => ({
    id,
    title: id,
    worker: id,
    status: 'completed',
    attempts: [
      {
        id: 'run-' + id,
        turn: id,
        worker: id,
        cwd: join(root, 'recorded-only'),
        status: 'completed',
        before: state(R),
        after: state(revision),
      },
    ],
  })
  const needs = (id, worker, ids) => ({ id, worker, status: 'waiting', deps: ids, codeDeps: ids })
  const waiting = needs('both', 'qa', ['api', 'web'])
  const p = {
    id: 'demo-free',
    cwd: root,
    workers: [{ id: 'api' }, { id: 'web' }, { id: 'qa', cwd: qa }, { id: 'fork', cwd: qa }, { id: 'reader' }],
    tasks: [
      producer('api', A),
      producer('web', B),
      waiting,
      needs('again', 'fork', ['api']),
      needs('project', 'reader', ['api']),
      { ...needs('read', 'reader', ['api']), codeDeps: [] },
      { ...needs('done', 'reader', ['api']), status: 'completed' },
    ],
  }
  const request = (task = 'both', view = 'requirements') =>
    reviewIntegration(p, { type: 'reviewIntegration', project: p.id, task, view })
  const items = async () => (await request()).targets[0].items
  const statuses = async () => (await items()).map((x) => x.status)

  const before = structuredClone(p)
  assert.deepEqual(await statuses(), ['missing', 'missing'])
  const targets = await request('api', 'targets')
  assert.equal(targets.partial, false)
  assert.deepEqual(
    targets.targets.map((t) => [t.project, t.workers, t.dependents, t.items[0].status]),
    [
      [true, ['reader'], ['project'], 'present'],
      [false, ['qa', 'fork'], ['both', 'again'], 'missing'],
    ],
  )
  assert.equal(targets.targets[0].revision, L)
  assert.equal(targets.targets[0].items[0].revision, A)
  assert.equal(targets.targets[0].items[0].attempt, 'run-api')
  assert.equal(targets.targets[0].items[0].base, R)
  assert.ok(!JSON.stringify(targets).includes(root))
  const [shared] = (await request('project')).targets
  assert.deepEqual(shared.workers, ['reader'])
  assert.deepEqual(shared.dependents, ['project'])
  assert.equal(shared.project, true)

  heads.set(qa, A)
  assert.deepEqual(await statuses(), ['present', 'missing'])
  assert.match((await verifyHandoff(p, waiting, qa)).reason, /bbbbbbbbbbbb/)
  heads.set(qa, S)
  assert.deepEqual(await statuses(), ['changed', 'missing'])
  heads.set(qa, M)
  assert.deepEqual(await statuses(), ['present', 'present'])
  assert.deepEqual(
    (await verifyHandoff(p, waiting, qa)).verified.map((v) => v.revision),
    [A, B],
  )
  dirty = true
  assert.deepEqual(await statuses(), ['dirty', 'dirty'])
  dirty = false
  hidden = true
  assert.deepEqual(await statuses(), ['unverifiable', 'unverifiable'])
  hidden = false
  failed = true
  const failures = await items()
  assert.ok(failures.every((item) => item.status === 'unverifiable' && item.reason && item.revision))
  assert.doesNotMatch(JSON.stringify(failures), /sensitive Git detail/)
  failed = false
  assert.deepEqual(p, before)

  let reads = 0
  onCheck = () => {
    if (++reads === 2) heads.set(qa, A)
  }
  await assert.rejects(request(), /changed/)
  heads.set(qa, M)
  reads = 0
  onCheck = () => {
    // A deletion can reappear as an ignored file while Git still reports clean.
    if (++reads === 2) writeFileSync(join(qa, 'gone'), 'ignored')
  }
  await assert.rejects(request(), /changed/)
  onCheck = undefined
  assert.deepEqual(await statuses(), ['unverifiable', 'present'])
  rmSync(join(qa, 'gone'))
  p.tasks[0].attempts[0].concurrent = true
  assert.deepEqual(await statuses(), ['unverifiable', 'present'])
  delete p.tasks[0].attempts[0].concurrent
  p.tasks[0].attempts = Array(129).fill(p.tasks[0].attempts[0])
  const partial = await request()
  assert.ok(partial.partial && partial.note)
  assert.deepEqual(
    partial.targets[0].items.map((x) => x.status),
    ['unverifiable', 'present'],
  )
})
