import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { build } from 'esbuild'

// Bundle the browser implementation, including its normal Web Crypto path.
// Each sandbox can lose or delay crypto without changing any test globals.
const { outputFiles } = await build({
  stdin: {
    contents: `
      export {resolveScheduleSource} from './src/missions/scheduleSource'
      export {instantiate} from './src/missions/plan'
    `,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: 'api',
})
const script = new Script(outputFiles[0].text + '\napi')
function browser(crypto) {
  const api = script.runInNewContext({ crypto, TextEncoder })
  return {
    resolve: async (...args) => structuredClone(await api.resolveScheduleSource(...args)),
    instantiate: (template) => structuredClone(api.instantiate(template)),
  }
}

const { resolve, instantiate } = browser(webcrypto)
const project = 'garden'
const id = '11111111-2222-4333-8444-555555555555'
const other = 'aaaaaaaa-bbbb-4ccc-9ddd-eeeeeeeeeeee'
function step(id, worker, deps = []) {
  return {
    id,
    title: 'Check ' + id,
    worker,
    context: 'Private 🔎\r\n',
    expected: 'All green',
    files: 'src/' + id,
    review: id === 'ship',
    deps,
    codeDeps: [...deps],
  }
}
const template = {
  id,
  name: 'Release café',
  goal: '  Ship carefully  ',
  steps: [step('web', 'owner-a'), step('api', 'owner-b'), step('ship', '', ['web', 'api'])],
}
const raw = JSON.stringify([template])
// A fixed v1 vector catches accidental changes that would break existing reminders.
const pin = 'c8a70b253b366de76067c50c22fb33c4e6e4edbde8e79421d14e69198105b186'
const ref = { templateId: id, fingerprint: pin }

test('v1 identity survives reordering JSON keys and unrelated template edits, and strips run data', async () => {
  const saved = structuredClone(template)
  Object.assign(saved, {
    missionId: 'private',
    turnLimit: 4,
    source: { github: 'private' },
    proposal: 'private',
  })
  Object.assign(saved.steps[0], { handoff: 'private', evidence: { text: 'private' }, extra: 'private' })
  const reverse = (row) => Object.fromEntries(Object.entries(row).reverse())
  const text = JSON.stringify(
    [{ ...template, id: other }, null, reverse({ ...saved, steps: saved.steps.map(reverse) })],
    null,
    3,
  )
  const linked = await resolve(project, raw, id)
  assert.deepEqual(linked, { status: 'ready', template, ref })
  const checked = await resolve(project, text, id, pin)
  assert.deepEqual(checked, linked)
  const plan = instantiate(checked.template)
  assert.notEqual(plan.steps[0].id, 'web')
  assert.deepEqual(
    plan.steps[2].deps,
    plan.steps.slice(0, 2).map((s) => s.id),
  )
  assert.deepEqual(plan.steps[2].codeDeps, plan.steps[2].deps)
  assert.equal(plan.steps[2].worker, '')
  assert.equal(plan.steps[2].review, true)
})

test('JSON encoding distinguishes a lone surrogate from a literal replacement character', async () => {
  const source = (goal) => JSON.stringify([{ ...template, goal }])
  const linked = await resolve(project, source('\ud800'), id)
  assert.equal(linked.status, 'ready')
  assert.deepEqual(await resolve(project, source('\ufffd'), id, linked.ref.fingerprint), {
    status: 'changed',
  })
})

test('project, UUID, exact displayed name, goal, stage order and all stage fields are pinned', async () => {
  assert.deepEqual(await resolve('other', raw, id, pin), { status: 'changed' })
  assert.deepEqual(await resolve(project, JSON.stringify([{ ...template, id: other }]), other, pin), {
    status: 'changed',
  })
  for (const [key, update] of Object.entries({
    name: (t) => (t.name = 'Release cafe\u0301'),
    goal: (t) => (t.goal = t.goal.trim()),
    order: (t) => t.steps.reverse(),
    id: (t) => (t.steps[2].id = 'deploy'),
    title: (t) => (t.steps[0].title += ' '),
    worker: (t) => (t.steps[0].worker = 'owner-b'),
    context: (t) => (t.steps[1].context = 'Private 🔎\n'),
    expected: (t) => (t.steps[0].expected = ''),
    files: (t) => (t.steps[2].files = 'docs'),
    review: (t) => (t.steps[2].review = false),
    deps: (t) => t.steps[2].deps.reverse(),
    codeDeps: (t) => t.steps[2].codeDeps.pop(),
  })) {
    const next = structuredClone(template)
    update(next)
    const changed = JSON.stringify([next])
    assert.deepEqual(await resolve(project, changed, id, pin), { status: 'changed' }, key)
    assert.equal((await resolve(project, changed, id)).status, 'ready', key)
  }
})

test('same names are never substitutes and corrupt matches cannot disappear during filtering', async () => {
  const sameName = { ...template, id: other }
  for (const text of ['', '[]', JSON.stringify([sameName])])
    assert.deepEqual(await resolve(project, text, id, pin), { status: 'missing' })
  for (const duplicate of [template, { id, name: 'private' }, { ...template, steps: [] }])
    assert.deepEqual(await resolve(project, JSON.stringify([duplicate, template]), id, pin), {
      status: 'duplicate',
    })
  for (const text of ['{"private":"', '{}', 'null', JSON.stringify([{ ...template, name: ' ' }])])
    assert.deepEqual(await resolve(project, text, id, pin), { status: 'invalid' })
  for (const patch of [
    { deps: ['ship'] },
    { deps: ['missing'] },
    { deps: ['api', 'api'] },
    { codeDeps: ['missing'] },
    { id: 'api' },
    { review: 1 },
    { worker: null },
  ]) {
    const broken = structuredClone(template)
    Object.assign(broken.steps[0], patch)
    assert.deepEqual(await resolve(project, JSON.stringify([broken]), id, pin), { status: 'invalid' })
  }
  for (const expected of ['', null, {}, 'private', pin.toUpperCase(), pin + '\n'])
    assert.deepEqual(await resolve(project, raw, id, expected), { status: 'invalid' })
  for (const bad of ['legacy-id', id.replace('-4', '-3'), id.replace('-8', '-0'), id + '\n'])
    assert.deepEqual(await resolve(project, raw, bad), { status: 'invalid' })
  assert.deepEqual(await resolve('', raw, id), { status: 'invalid' })
})

test('Web Crypto absence, failure and malformed hash output do not produce a usable source or diagnostics', async () => {
  for (const crypto of [
    undefined,
    {},
    {
      subtle: {
        digest: async () => {
          throw Error(raw)
        },
      },
    },
    { subtle: { digest: async () => new ArrayBuffer(31) } },
  ]) {
    const api = browser(crypto)
    assert.deepEqual(await api.resolve(project, raw, id), { status: 'unavailable' })
    assert.deepEqual(await api.resolve(project, raw, id, pin), { status: 'unavailable' })
  }
})

test('out-of-order checks of the same UUID retain separate snapshots', async () => {
  const queue = []
  const api = browser({
    subtle: {
      digest: (algorithm, data) =>
        new Promise((resolve) => queue.push(() => resolve(webcrypto.subtle.digest(algorithm, data)))),
    },
  })
  const before = api.resolve(project, raw, id, pin)
  const after = api.resolve(project, JSON.stringify([{ ...template, goal: 'new private goal' }]), id, pin)
  queue[1]()
  assert.deepEqual(await after, { status: 'changed' })
  queue[0]()
  assert.deepEqual(await before, { status: 'ready', template, ref })
})
