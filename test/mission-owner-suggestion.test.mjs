import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export {ownerSuggestion} from './src/missions/ownerSuggestion'
      export {accountPinKey} from './src/missions/useDraftAccountPins'
      export {accountAdvice} from './src/missions/compareAccounts'
      export {agentAvailability} from './src/missions/agentAvailability'
      export {observeQuota} from './src/usage/quotaObservation'
    `,
  },
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { ownerSuggestion, accountPinKey, accountAdvice, agentAvailability, observeQuota } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

const now = 100000
function fixture() {
  const order = [
    { id: 'work', name: 'Studio' },
    { id: 'default', name: 'Default' },
  ]
  const catalog = {
    online: true,
    signedIn: true,
    defaultModel: 'A',
    models: [{ id: 'A', efforts: ['medium', 'high'] }],
  }
  const workers = ['ben', 'ada', 'cam'].map((id) => ({
    id,
    name: id === 'ben' ? 'Ben' : 'Pat',
    role: 'Engineer',
    missionVersion: 'v1',
    nextSettings: { model: 'A', effort: 'medium' },
  }))
  const [ben, ada, cam] = workers
  Object.assign(ben, { accountId: 'work', queuePaused: true })
  cam.cwd = '/separate'
  const p = {
    id: 'project',
    cwd: '/checkout',
    branch: 'main',
    workers,
    tasks: [],
    issues: [],
    messages: [],
    effortPolicy: 'medium',
    accountRecommendations: { revision: 1, order },
    usage: {
      limits: { concurrent: 2 },
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      waits: [],
    },
  }
  const snapshot = { ...catalog, projects: [p], accounts: order.map((a) => ({ ...a, ...catalog })) }
  const steps = ['docs', 'api', 'qa'].map((id) => ({
    id,
    title: id,
    worker: 'ben',
    files: id + '.ts',
    context: 'Inspect',
    expected: 'Report',
    review: false,
    deps: [],
    codeDeps: [],
  }))
  const stages = [1, 2, 3]
  const pinned = [accountPinKey(p.id, steps[1].id, ben)]
  const pick = (time = now, comparison) =>
    ownerSuggestion(p, snapshot, ben, steps, stages, pinned, time, comparison)
  return { p, snapshot, ben, ada, cam, steps, stages, pinned, pick }
}

test('review and fresh lookup agree by ID and only include unpinned stages of this owner', () => {
  const { p, snapshot, ben, cam, steps, stages, pinned, pick } = fixture()
  steps[0].worker = 'ada'
  stages.shift()
  steps[2].files = 'api.ts'
  const before = structuredClone({ p, steps, pinned })
  const { checks } = accountAdvice(p, ben, snapshot, now)
  const availability = agentAvailability(p, snapshot, ben, checks, undefined, { steps, stages: [3] })
  assert.deepEqual(availability.alternative, { agent: 'Pat', account: 'Default' })
  const review = pick(now, { checks, availability })
  assert.equal(review.from, ben)
  assert.equal(review.to, cam) // Ada has the same name, but shares the pinned API checkout.
  assert.deepEqual([review.fromAccount, review.toAccount], ['Studio', 'Default'])
  assert.deepEqual(review.stages, [3])
  assert.deepEqual(pick(now + 1000), review)
  assert.deepEqual({ p, steps, pinned }, before)
  steps[2].deps = ['api']
  assert.equal(pick().to.id, 'ada')
  pinned.push(accountPinKey(p.id, steps[2].id, ben))
  assert.equal(pick(), undefined)
})

test('keeps an idle primary and follows role preference, order and same-account alternatives', () => {
  const { p, ben, ada, cam, pick } = fixture()
  ben.queuePaused = false
  assert.equal(pick(), undefined)
  p.accountRecommendations.rolePreferences = { worker: 'default' }
  assert.equal(pick().to, ada)
  delete p.accountRecommendations.rolePreferences
  ben.queuePaused = true
  cam.accountId = 'work'
  assert.equal(pick().to, cam)
  cam.queuePaused = true
  assert.equal(pick().to, ada)
  p.accountRecommendations.order.pop()
  assert.equal(pick(), undefined)
})

test('new waits, checkout conflicts, incompatible profiles and missing versions invalidate the review', () => {
  for (const change of [
    (f) => (f.ada.queuePaused = true),
    (f) => f.p.messages.push({ to: 'ada', kind: 'message', state: 'sent' }),
    (f) => f.p.tasks.push({ worker: 'ben', files: 'qa.ts', status: 'working' }),
    (f) =>
      f.snapshot.projects.push({
        id: 'other',
        tasks: [{ checkRuns: [{ status: 'running', cwd: f.p.cwd }] }],
      }),
    (f) => (f.ada.lead = true),
    (f) => (f.ada.effort = 'high'),
    (f) => (f.ada.nextSettings.model = 'B'),
    (f) => (f.snapshot.accounts[1].signedIn = false),
    (f) => f.snapshot.accounts.push({ ...f.snapshot.accounts[1] }),
    (f) => (f.ada.missionVersion = undefined),
    (f) => (f.ben.missionVersion = ''),
    (f) => (f.ada.archived = true),
  ]) {
    const f = fixture()
    f.cam.queuePaused = true
    assert.equal(f.pick().to, f.ada)
    change(f)
    assert.equal(f.pick(), undefined, String(change))
  }
})

test('rejects stale, ambiguous and partial comparisons', () => {
  for (const change of [
    (f) => (f.p.demo = true),
    (f) => (f.p.activityStale = true),
    (f) => (f.p.storageHold = { id: 'hold' }),
    (f) => f.snapshot.projects.push(f.p),
    (f) => (f.snapshot.projects = [structuredClone(f.p)]),
    (f) => (f.p.accountRecommendations.order = []),
    (f) => f.p.accountRecommendations.order.push(f.p.accountRecommendations.order[0]),
    (f) => f.p.workers.push({ ...f.ben }),
    (f) => (f.p.workers[0] = { ...f.ben, missionVersion: 'v2' }),
    (f) => (f.steps[0].id = 'bad id'),
    (f) => (f.steps[1].id = 'replacement'),
    (f) => (f.ada.missionVersion = 2),
    (f) => (f.ben.accountId = 'default'),
    (f) => (f.snapshot.projects = [{ ...f.p, activityStale: true }]),
    (f) => (f.steps[1].id = f.steps[2].id),
    (f) => (f.steps[2].worker = 'cam'),
    (f) => f.stages.pop(),
    (f) => (f.stages[1] = 3),
  ]) {
    const f = fixture()
    change(f)
    assert.equal(f.pick(), undefined, String(change))
  }
})

test('stamp follows reviewed settings, stages and pins but excludes time and chat', () => {
  for (const change of [
    (f) => (f.ada.missionVersion = 'v2'),
    (f) => (f.ben.missionVersion = 'v2'),
    (f) => (f.ada.cwd = '/elsewhere'),
    (f) => (f.ada.branch = 'feature'),
    (f) => (f.p.branch = 'next'),
    (f) => f.p.accountRecommendations.revision++,
    (f) => (f.p.accountRecommendations.rolePreferences = { worker: 'default' }),
    (f) => (f.steps[1].title = 'New title'),
    (f) => (f.steps[0].context = 'More detail'),
    (f) => (f.steps[0].expected = 'Other result'),
    (f) => (f.steps[2].files = 'lib'),
    (f) => (f.steps[2].review = true),
    (f) => (f.steps[2].codeDeps = ['docs']),
    (f) => (f.pinned.length = 0),
    (f) => (f.snapshot.accounts[0].name = 'Renamed'),
  ]) {
    const f = fixture()
    f.steps[2].deps = ['docs']
    const { stamp } = f.pick()
    f.ada.chat = [{ text: 'unrelated' }]
    assert.equal(f.pick(now + 200).stamp, stamp)
    change(f)
    assert.notEqual(f.pick().stamp, stamp, String(change))
  }
})

test('confirmation rechecks tab quota at the exact expiry boundary', async () => {
  const { snapshot, pick } = fixture()
  await observeQuota(snapshot.accounts[1], async () => ({
    status: 'ok',
    checkedAt: now,
    buckets: [{ label: 'Codex', windows: [{ usedPercent: 13, resetsAt: now + 5000 }] }],
  }))
  assert.equal(pick(now + 4999).stamp, pick(now).stamp)
  assert.equal(pick(now + 5000), undefined)
})
