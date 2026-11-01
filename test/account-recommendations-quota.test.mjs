import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { readQuota } from '../server/usage/quota.mjs'

// Bundle the same tab-local store used by Usage and the mission preview.
const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    export * from './src/usage/quotaObservation'
    export {accountAdvice,draftAccountAdvice} from './src/missions/compareAccounts'
  `,
  },
  bundle: true,
  write: false,
  format: 'esm',
  minify: true,
})
const { pruneQuota, observeQuota, observedQuota, accountAdvice, draftAccountAdvice } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

const candidate = (id) => ({
  id,
  name: 'Studio',
  online: true,
  signedIn: true,
  models: [{ id: 'A', efforts: ['medium'] }],
})
const worker = { model: 'A', effort: 'medium', nextSettings: { model: 'A', effort: 'medium' } }
function match(account) {
  return accountAdvice(
    { accountRecommendations: { order: [account] } },
    worker,
    { ...account, accounts: [account] },
    Date.now(),
  ).first?.id
}
const bucket = (usedPercent) => ({ primary: { usedPercent } })
const read = (account, map) =>
  observeQuota(account, () =>
    readQuota({ ...account, rpc: async () => ({ rateLimitsByLimitId: map }) }, {}, { type: 'readQuota' }),
  )

test('failed, blocked and successful checks all require a new observation after disconnect', async () => {
  const a = candidate('original')
  const replacement = candidate('replacement')
  assert.equal(match(a), a.id)
  assert.equal(observedQuota(a, Date.now()).text, 'Quota unchecked')
  for (const load of [
    () => read(a, { codex: bucket(100) }),
    () => observeQuota(a, async () => ({ status: 'failed' })),
    () => read(a, {}),
    () =>
      assert.rejects(
        observeQuota(a, async () => {
          throw Error('offline')
        }),
        /offline/,
      ),
  ]) {
    await load()
    assert.equal(match(a), undefined)
    pruneQuota(undefined)
    pruneQuota([a])
    assert.equal(match(a), undefined)
    assert.match(observedQuota(a, Date.now()).text, /needs a new check/)
    await read(a, { codex: bucket(3) })
    assert.equal(match(a), a.id)
  }
  for (const accounts of [
    [{ ...a, online: false }],
    [{ ...a, signedIn: false }],
    [{ ...a, name: 'Renamed' }],
    [a, a],
    [replacement],
  ]) {
    pruneQuota(accounts)
    pruneQuota([a])
    assert.equal(match(a), undefined)
    assert.doesNotMatch(observedQuota(a, Date.now()).text, /checked at/)
    await read(a, { codex: bucket(2) })
  }
  assert.equal(observedQuota(replacement, Date.now()).text, 'Quota unchecked')
})

test('pending reads cannot outlive connection changes or override newer evidence', async () => {
  const a = candidate('pending')
  for (const reconnect of [true, false]) {
    let resolve
    const pending = observeQuota(a, () => new Promise((done) => (resolve = done)))
    assert.equal(match(a), undefined)
    if (reconnect) {
      pruneQuota([])
      pruneQuota([a])
    } else await read(a, { codex: bucket(100) })
    resolve({
      status: 'ok',
      checkedAt: Date.now(),
      buckets: [{ label: 'Codex', windows: [{ usedPercent: 1 }] }],
    })
    assert.equal((await pending).status, 'unavailable')
    assert.equal(match(a), undefined)
    assert.match(observedQuota(a, Date.now()).text, reconnect ? /needs a new check/ : /100%/)
  }
})

test('additional exhaustion blocks even without a main reading and a reset never restores eligibility', async () => {
  const a = candidate('additional')
  const full = { secondary: { usedPercent: 100 } }
  for (const map of [
    { private: full },
    { codex: bucket(2), private: full },
    { codex: bucket(100), private: full },
  ]) {
    await read(a, map)
    assert.equal(match(a), undefined)
    const { text } = observedQuota(a, Date.now())
    assert.match(text, /Additional limit reported 100%.*applicability unknown/)
    assert.doesNotMatch(text, /private/)
  }
  const reset = Math.floor(Date.now() / 1000) + 60
  await read(a, { codex: bucket(2), other: { primary: { usedPercent: 10, resetsAt: reset } } })
  assert.equal(match(a), a.id)
  const expired = observedQuota(a, reset * 1000)
  assert.equal(expired.skip, true)
  assert.match(expired.text, /expired/)
})

test('role ordering promotes only eligible approved IDs and preserves fallback order across quota changes', async () => {
  const main = { ...candidate('default'), name: 'Default' }
  const second = candidate('second')
  const third = candidate('third')
  const accounts = [main, second, third]
  const order = Object.freeze(accounts.map(({ id, name }) => ({ id, name })))
  const rolePreferences = { lead: second.id, worker: third.id }
  const p = { effortPolicy: 'medium', accountRecommendations: { order, rolePreferences } }
  const snapshot = { ...main, accounts }
  const compare = (choices = accounts, now = Date.now()) =>
    accountAdvice(p, worker, { ...snapshot, accounts: choices }, now)
  const ids = ({ checks }) => checks.map((c) => c.id)
  assert.deepEqual(ids(compare()), ['third', 'default', 'second'])
  assert.deepEqual(ids(accountAdvice(p, { ...worker, lead: true }, snapshot, Date.now())), [
    'second',
    'default',
    'third',
  ])
  assert.deepEqual(
    ids(accountAdvice({ ...p, accountRecommendations: { order } }, worker, snapshot, Date.now())),
    ['default', 'second', 'third'],
  )
  for (const choices of [
    [main, second],
    [main, second, third, third],
    [main, second, { ...third, models: [] }],
    [main, second, { ...third, models: [{ id: 'A', efforts: ['xhigh'] }] }],
    [main, second, { ...third, models: [{ id: 'B', efforts: ['medium'] }] }],
  ]) {
    const advice = compare(choices)
    assert.deepEqual(ids(advice), ['default', 'second', 'third'])
    assert.equal(advice.first.id, 'default')
    assert.ok(!advice.preferred.match)
  }
  await read(third, { codex: bucket(100) })
  assert.equal(compare().first.id, 'default')
  await read(third, { codex: bucket(5) })
  assert.equal(compare().first.id, 'third')
  assert.equal(compare(accounts, Date.now() + 300001).first.id, 'default')
  assert.deepEqual(
    order.map((row) => row.id),
    ['default', 'second', 'third'],
  )
})

test('a replacement provider with the same ID and name never inherits Codex quota', async () => {
  const original = candidate('reused')
  const replacement = { ...original, provider: 'claude' }
  await read(original, { codex: bucket(33) })
  assert.ok(observedQuota(original, Date.now()).until)
  assert.equal(observedQuota(replacement, Date.now()).text, 'Codex quota unavailable')
  pruneQuota([replacement])
  assert.match(observedQuota(original, Date.now()).text, /needs a new check/)
  let calls = 0
  const pool = { forAccount: () => ({ ...replacement, rpc: () => calls++ }) }
  const result = await readQuota(pool, {}, { type: 'readQuota', accountId: original.id })
  assert.deepEqual(result, { status: 'unavailable' })
  assert.equal(calls, 0)
})

test('role draft advice excludes exhausted, expired, changed, incompatible or unapproved profiles', async () => {
  const profile = (id) => ({ ...candidate(id), name: id, provider: 'codex' })
  const primary = profile('default'),
    work = profile('worker'),
    other = profile('unapproved')
  const accounts = [primary, work, other]
  const p = {
    id: 'p',
    workers: [],
    model: 'A',
    effort: 'medium',
    accountRecommendations: {
      order: [primary, work].map(({ id, name }) => ({ id, name })),
      rolePreferences: { worker: work.id },
    },
  }
  const draft = { accountId: 'default' }
  const advice = (now = Date.now()) => draftAccountAdvice(p, draft, { projects: [p], accounts }, now)
  assert.equal(advice().first.id, work.id)
  await read(work, { codex: bucket(100) })
  assert.equal(advice().first.id, 'default')
  await read(work, { codex: bucket(4) })
  assert.equal(advice().first.id, work.id)
  assert.equal(advice(Date.now() + 301000).first.id, 'default')
  work.accountChanged = true
  primary.provider = 'claude'
  assert.equal(advice().first, undefined)
  primary.provider = 'codex'
  work.accountChanged = false
  accounts.push({ ...work })
  assert.equal(advice().first.id, 'default')
  accounts.pop()
  work.models[0].efforts = ['low']
  assert.equal(advice().first.id, 'default')
  work.models[0].efforts = ['medium']
  work.name = 'renamed'
  assert.equal(advice().first.id, 'default')
  assert.deepEqual(draft, { accountId: 'default' })
})
