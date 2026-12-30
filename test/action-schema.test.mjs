import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { actionCatalog } from '../server/terminal/actions.mjs'
import { Terminals } from '../server/terminal/sessions.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const command = 'printf "fixture" > never-created'
const smoke = { purpose: 'check', command, description: 'Verify local totals.' }
const names = ({ actions }) => actions.map((a) => a.name)

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'relay-actions-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (json, file = 'relay.json') => writeFileSync(join(cwd, file), JSON.stringify(json))
  const review = () => actionCatalog(cwd, { checksOnly: true })
  return { cwd, write, review }
}

test('legacy strings and npm lifecycle steps retain exact review identities', async (t) => {
  const { cwd, write, review } = fixture(t)
  const actions = { smoke: '  printf "legacy"\n', cleanup: 'printf old' }
  const scripts = { smoke: 'printf main', presmoke: 'printf before', postsmoke: 'printf after' }
  write({ actions })
  write({ version: '2.3.4', scripts }, 'package.json')
  const before = await actionCatalog(cwd)
  assert.deepEqual(names(before), ['smoke', 'cleanup', 'smoke', 'presmoke', 'postsmoke'])
  assert.equal(before.actions[0].launch, actions.smoke)
  assert.equal(before.actions[2].launch, 'npm run smoke')
  assert.deepEqual(
    before.actions[2].steps,
    ['presmoke', 'smoke', 'postsmoke'].map((name) => ({ name, command: scripts[name] })),
  )
  for (const { source, name, steps, launch, fingerprint, ...rest } of before.actions) {
    assert.deepEqual(rest, {})
    assert.equal(
      fingerprint,
      createHash('sha256').update(JSON.stringify({ source, name, steps, launch })).digest('hex'),
    )
  }
  write({ version: 1, actions })
  assert.deepEqual(await review(), before)
  assert.deepEqual(await actionCatalog(cwd), before)
  write({ scripts: { ...scripts, presmoke: 'printf revised' } }, 'package.json')
  assert.notEqual((await review()).actions[2].fingerprint, before.actions[2].fingerprint)
})

test('versioned npm reviews preserve launch bytes and bind nested scripts without parsing shell', async (t) => {
  const { write, review } = fixture(t)
  const simple = { ...smoke, command: ' \tnpm run verify &&\n npm test  ' }
  const compound = { ...smoke, command: 'npm run verify -- --flag && printf done' }
  const plain = smoke
  write({ version: 1, actions: { simple, compound, plain } })
  const scripts = { verify: 'npm run unit', unit: 'printf one', test: 'printf test' }
  write({ scripts }, 'package.json')
  const before = (await review()).actions
  assert.equal(before[0].launch, simple.command)
  assert.deepEqual(
    before[0].steps.map((s) => s.name),
    ['verify', 'test'],
  )
  assert.deepEqual(before[1].steps, [{ name: 'compound', command: compound.command }])
  write({ scripts: { ...scripts, unit: 'printf two' } }, 'package.json')
  const after = (await review()).actions
  assert.notEqual(before[0].fingerprint, after[0].fingerprint)
  assert.notEqual(before[1].fingerprint, after[1].fingerprint)
  assert.equal(before[2].fingerprint, after[2].fingerprint)
})

test('legacy npm commands preview literal scripts and expire when nested hooks change', async (t) => {
  const { cwd, write, review } = fixture(t)
  write({ actions: { verify: 'npm test', compound: 'npm test -- --watch=false', local: 'node lint.mjs' } })
  const scripts = { pretest: 'npm run compile', test: 'node test.mjs', compile: 'node build.mjs' }
  write({ scripts }, 'package.json')
  const before = (await review()).actions
  assert.deepEqual(
    before[0].steps.map((step) => step.command),
    [scripts.pretest, scripts.test],
  )
  assert.equal(before[1].steps[0].command, 'npm test -- --watch=false')
  assert.deepEqual(before, (await actionCatalog(cwd)).actions)
  write({ scripts: { ...scripts, compile: 'node build-2.mjs' } }, 'package.json')
  const after = (await review()).actions
  for (const index of [0, 1, 3, 4]) assert.notEqual(before[index].fingerprint, after[index].fingerprint)
  assert.equal(before[2].fingerprint, after[2].fingerprint)
  write({ scripts: { ...scripts, pretest: 'x'.repeat(8001) } }, 'package.json')
  assert.ok(!names(await review()).includes('verify'))
})

test('hidden or oversized npm hooks cannot supply a misleading preview', async (t) => {
  const { write, review } = fixture(t)
  write({ version: 1, actions: { simple: { ...smoke, command: 'npm test' }, plain: smoke } })
  for (const pretest of ['x'.repeat(8001), 'printf bad\u202Etext']) {
    write({ scripts: { pretest, test: 'printf test' } }, 'package.json')
    const data = await review()
    assert.deepEqual(names(data), ['plain'])
    assert.match(data.warnings.join(' '), /hooks/)
    assert.doesNotMatch(JSON.stringify(data), /bad|xxxx/)
  }
})

test('only declared checks and unlabeled choices reach task review, with no execution', async (t) => {
  const { cwd, write, review } = fixture(t)
  const actions = {
    test: { purpose: 'dev', command },
    old: command,
    init: { purpose: 'setup', command },
    smoke,
    reset: { purpose: 'cleanup', command },
    tiny: { purpose: 'check', command: '\tprintf ok\n' },
  }
  write({ version: 1, actions })
  write({ scripts: { verify: 'printf npm' } }, 'package.json')
  const terminal = await actionCatalog(cwd)
  assert.deepEqual(names(terminal), [...Object.keys(actions), 'verify'])
  const checks = await review()
  assert.deepEqual(names(checks), ['smoke', 'tiny', 'old', 'verify'])
  const [first, second] = checks.actions
  assert.deepEqual(first, terminal.actions[3])
  assert.equal(first.purpose, 'check')
  assert.equal(first.description, smoke.description)
  assert.equal(first.launch, command)
  assert.deepEqual(first.steps, [{ name: 'smoke', command }])
  assert.equal(second.launch, actions.tiny.command)
  assert.ok(!Object.hasOwn(second, 'description'))
  assert.ok(!existsSync(join(cwd, 'never-created')))
})

test('unknown versions and root settings fail closed without hiding npm scripts', async (t) => {
  const { write, review } = fixture(t)
  write({ scripts: { safe: 'printf npm', unsupported: smoke } }, 'package.json')
  for (const config of [
    { version: 2 },
    { version: '1' },
    { version: null },
    { version: 1, env: { TOKEN: 'private' } },
    { version: 1, actions: [] },
    { version: 1, autoRun: true },
  ]) {
    write({ actions: { run: command }, ...config })
    const result = await review()
    assert.deepEqual(names(result), ['safe'])
    assert.equal(result.warnings.length, 1)
    assert.doesNotMatch(result.warnings[0], /private|never-created/)
  }
  write({ actions: { legacy: command, unversioned: smoke } })
  assert.deepEqual(names(await review()), ['legacy', 'safe'])
})

test('invalid descriptors consume no slots, leak no values and never become legacy commands', async (t) => {
  const { cwd, write, review } = fixture(t)
  const invalid = [
    null,
    [],
    {},
    true,
    { command },
    { ...smoke, purpose: 'build' },
    { ...smoke, purpose: ['check'] },
    ...['env', 'cwd', 'shell', 'args', 'auto', 'approval'].map((k) => ({ ...smoke, [k]: 'private' })),
    ...[1, [], {}, null, '  ', 'x'.repeat(8001), 'bad\0text', 'bad\u202Etext', 'bad\ud800'].map(
      (command) => ({ ...smoke, command }),
    ),
    ...[false, null, [], '', '  ', 'x'.repeat(161), 'bad\ntext', 'bad\u2067text', 'bad\u2028text'].map(
      (description) => ({ ...smoke, description }),
    ),
  ]
  const actions = Object.fromEntries(invalid.map((v, i) => ['invalid' + i, v]))
  actions['-private'] = smoke
  actions.good = { ...smoke, command: 'x'.repeat(8000), description: 'a'.repeat(160) }
  write({ version: 1, actions })
  for (const data of [await actionCatalog(cwd), await review()]) {
    assert.deepEqual(names(data), ['good'])
    assert.equal(data.warnings.length, 1)
    assert.doesNotMatch(JSON.stringify(data), /private|never-created/)
  }
})

test('checks have priority before the cap, including when legacy choices fill the list', async (t) => {
  const { cwd, write, review } = fixture(t)
  const many = (entry) => Object.fromEntries(Array.from({ length: 102 }, (_, i) => ['row' + i, entry]))
  for (const entry of [command, { purpose: 'setup', command }, smoke]) {
    write({ version: 1, actions: { bad: { ...smoke, env: {} }, ...many(entry), smoke } })
    const terminal = await actionCatalog(cwd)
    assert.equal(terminal.actions.length, 100)
    assert.ok(!names(terminal).includes('smoke'))
    const checks = await review()
    const setupOnly = entry.purpose === 'setup'
    assert.equal(checks.actions.length, setupOnly ? 1 : 100)
    assert.equal(names(checks)[0], entry === smoke ? 'row0' : 'smoke')
    assert.equal(checks.warnings.length, setupOnly ? 1 : 2)
    if (!setupOnly) assert.match(checks.warnings.at(-1), /100/)
  }
})

test('structured fingerprints bind reviewed purpose, description and command, independent of key order', async (t) => {
  const { cwd, write } = fixture(t)
  async function id(value) {
    write({ version: 1, actions: { smoke: value } })
    return (await actionCatalog(cwd)).actions[0].fingerprint
  }
  const original = await id(smoke)
  assert.equal(await id({ description: smoke.description, command, purpose: 'check' }), original)
  for (const value of [
    command,
    { ...smoke, purpose: 'setup' },
    { ...smoke, description: 'Different' },
    { ...smoke, command: command + ' ' },
  ])
    assert.notEqual(await id(value), original)
})

test('invalid bytes, large files and symlinks never expose commands', async (t) => {
  const { cwd, review } = fixture(t)
  const manifest = join(cwd, 'relay.json')
  writeFileSync(
    manifest,
    Buffer.concat([Buffer.from('{"actions":{"a":"'), Buffer.from([255]), Buffer.from('"}}')]),
  )
  assert.equal((await review()).actions.length, 0)
  const valid = JSON.stringify({ version: 1, actions: { smoke } })
  writeFileSync(manifest, valid.padEnd(512 * 1024))
  assert.deepEqual(names(await review()), ['smoke'])
  writeFileSync(manifest, valid.padEnd(512 * 1024 + 1))
  assert.equal((await review()).actions.length, 0)
  rmSync(manifest)
  writeFileSync(join(cwd, 'real'), valid)
  symlinkSync('real', manifest)
  assert.equal((await review()).actions.length, 0)
})

test('Terminal requires an offered action, unchanged metadata and the original checkout', async (t) => {
  const cwd = temporaryRepository(t)
  const write = (description) =>
    writeFileSync(
      join(cwd, 'relay.json'),
      JSON.stringify({ version: 1, actions: { smoke: { ...smoke, description } } }),
    )
  write('Initial')
  const sessions = new Terminals(
    () => [{ id: 'project', cwd, workers: [] }],
    () => assert.fail('Unexpected launch'),
  )
  t.after(() => sessions.close())
  const events = []
  const client = sessions.connect('project', '', (event) => events.push(event))
  await client.handle({ type: 'refresh' })
  const [entry] = events.find((event) => event.type === 'catalog').actions
  assert.equal(entry.description, 'Initial')
  write('Updated')
  const [newEntry] = (await actionCatalog(cwd)).actions
  await assert.rejects(
    client.handle({ type: 'start', cols: 90, rows: 30, fingerprint: newEntry.fingerprint }),
    /changed/,
  )
  await assert.rejects(
    client.handle({ type: 'start', cols: 90, rows: 30, fingerprint: entry.fingerprint }),
    /changed/,
  )

  // Same path, branch and reviewed action in a different repository.
  const replacement = temporaryRepository(t)
  const saved = join(replacement, 'original')
  renameSync(join(cwd, '.git'), saved)
  renameSync(join(replacement, '.git'), join(cwd, '.git'))
  write('Initial')
  await assert.rejects(
    client.handle({ type: 'start', cols: 90, rows: 30, fingerprint: entry.fingerprint }),
    /checkout.*changed/,
  )
  assert.ok(!existsSync(join(cwd, 'never-created')))
})
