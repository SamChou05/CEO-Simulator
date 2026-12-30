import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { geminiOnboarding } from '../server/providers/antigravity/onboarding.mjs'
import { configuredGemini, googleIdentity, googleLogin } from '../server/providers/antigravity/profiles.mjs'

function setup(t) {
  const user = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-google-')))
  const old = process.env.HOME
  t.after(() => {
    if (old === undefined) delete process.env.HOME
    else process.env.HOME = old
    rmSync(user, { recursive: true, force: true })
  })
  process.env.HOME = user
  assert.equal(homedir(), user)
  const bin = join(user, '.local/bin')
  const root = join(user, '.relay')
  const file = join(root, 'gemini-accounts.json')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  const executable = join(bin, 'agy')
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs')
const home = process.env.HOME
if (process.cwd() !== home || process.env.CODEX_HOME || process.argv[2] !== 'login') process.exit(2)
if (process.argv[3] === '--status') {
  if (!fs.existsSync('login')) process.exit(3)
  console.log('Signed in as ' + home.split('/').at(-1) + '@private.invalid (Google OAuth).')
} else {
  console.error('private browser diagnostic')
  if (fs.existsSync('cancel')) process.exit(1)
  if (fs.existsSync('wait')) {
    fs.writeFileSync('started','')
    setTimeout(()=>process.exit(1), 6000)
  } else fs.writeFileSync('login','private OAuth session')
}
`,
    { mode: 0o700 },
  )
  const add = geminiOnboarding([], {})
  const load = () => configuredGemini([], {})
  return { user, root, file, executable, add, load }
}

test('two scripted native logins keep independent private homes and survive cancellation and restart', async (t) => {
  const { user, file, executable, add, load } = setup(t)
  const one = add('personal')
  const two = add('studio')
  assert.equal(one.executable, executable)
  assert.equal(one.home, join(user, '.relay/gemini/personal'))
  assert.notEqual(two.home, one.home)
  assert.equal(lstatSync(file).mode & 0o777, 0o600)
  for (const { home } of [one, two]) {
    assert.equal(lstatSync(home).mode & 0o777, 0o700)
    const path = join(home, '.gemini/antigravity-cli/settings.json')
    assert.equal(lstatSync(path).mode & 0o777, 0o600)
    assert.equal(JSON.parse(readFileSync(path)).permissions.deny.length, 6)
  }
  writeFileSync(join(one.home, 'cancel'), '')
  await assert.rejects(googleLogin(one), /Sign-in did not complete/)
  unlinkSync(join(one.home, 'cancel'))
  assert.deepEqual(load(), [one, two])
  await googleLogin(add('personal'))
  await assert.rejects(googleIdentity(two), /Verify Google sign-in/)
  await googleLogin(two)
  const [a, b] = load()
  assert.equal(await googleIdentity(a), 'personal@private.invalid')
  assert.equal(await googleIdentity(b), 'studio@private.invalid')
  assert.deepEqual(
    JSON.parse(readFileSync(file)),
    [one, two].map(({ home, executable, accountId }) => ({ accountId, home, executable })),
  )
})

test('aborting Google sign-in stops the scripted client and leaves the same profile ready to retry', async (t) => {
  const { add, load } = setup(t)
  const profile = add('office')
  const pending = join(profile.home, 'wait')
  const started = join(profile.home, 'started')
  const controller = new AbortController()
  writeFileSync(pending, '')
  await assert.rejects(googleLogin(profile, AbortSignal.abort()), /cancelled/)
  assert.ok(!existsSync(started))
  const login = googleLogin(profile, controller.signal)
  for (let i = 0; i < 200 && !existsSync(started); i++) await delay(10)
  assert.ok(existsSync(started))
  controller.abort()
  await assert.rejects(login, /Google sign-in cancelled/)
  await assert.rejects(googleIdentity(profile), /Verify Google sign-in/)
  unlinkSync(pending)
  await googleLogin(add('office'))
  assert.deepEqual(load(), [profile])
  assert.equal(await googleIdentity(profile), 'office@private.invalid')
})

test('custom hosts, reserved labels, overlapping profiles and Git directories cannot create Google accounts', (t) => {
  const { user, file, add, root } = setup(t)
  assert.equal(geminiOnboarding([], { RELAY_DB: ':memory:' }), undefined)
  assert.equal(geminiOnboarding([], { RELAY_GEMINI_ACCOUNTS: '[]' }), undefined)
  for (const name of [
    null,
    '',
    'default',
    '../office',
    'a/b',
    'Team',
    'sk-example',
    'ghp_example',
    'z'.repeat(41),
  ]) {
    assert.throws(() => add(name), /Google label/)
  }
  assert.throws(() => add('studio', [{ name: 'Studio' }]), /another account/)
  assert.equal(existsSync(root), false)
  mkdirSync(root, { mode: 0o700 })
  assert.throws(() => add('studio', [{ name: 'Other', home: root }]), /separate Google profile/)
  mkdirSync(join(user, '.git'))
  assert.throws(() => add('studio'), /outside Git/)
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(join(root, 'gemini')), false)
})

test('a second writer waits for retry and reloads the first writer’s account without replacing its registration', (t) => {
  const { file, root, load, add } = setup(t)
  const other = geminiOnboarding([], {})
  mkdirSync(root, { mode: 0o700 })
  const lock = file + '.lock'
  writeFileSync(lock, 'first writer')
  assert.throws(() => other('b'), /being updated/)
  assert.equal(readFileSync(lock, 'utf8'), 'first writer')
  unlinkSync(lock)
  const first = add('a')
  const second = other('b')
  assert.deepEqual(add('a'), first)
  assert.deepEqual(load(), [first, second])
  assert.equal(existsSync(lock), false)
})

test('an unsafe CLI, linked profile or tampered account list cannot replace a saved account', (t) => {
  const { file, user, root, executable, add, load } = setup(t)
  chmodSync(executable, 0o777)
  assert.throws(() => add('bad'), /Antigravity CLI/)
  assert.equal(existsSync(file), false)
  chmodSync(executable, 0o700)
  const first = add('good')
  const raw = readFileSync(file, 'utf8')
  symlinkSync(first.home, join(root, 'gemini/alias'))
  assert.throws(() => add('alias'), /private Google profile/)
  assert.equal(readFileSync(file, 'utf8'), raw)
  writeFileSync(join(first.home, '.gemini/antigravity-cli/hooks.json'), '{}')
  assert.throws(() => add('review'), /deny rules/)
  unlinkSync(join(first.home, '.gemini/antigravity-cli/hooks.json'))
  assert.equal(readFileSync(file, 'utf8'), raw)
  chmodSync(file, 0o644)
  assert.throws(() => add('guest'), /Google account list/)
  assert.throws(load, /private Gemini account file/)
  unlinkSync(file)
  const target = join(user, 'other')
  writeFileSync(target, raw, { mode: 0o600 })
  symlinkSync(target, file)
  assert.throws(() => add('guest'), /Google account list/)
  assert.throws(load, /private Gemini account file/)
  assert.equal(readFileSync(target, 'utf8'), raw)
})

test('the source login command shares in-app registration when model discovery fails', (t) => {
  const { user, load, root, add } = setup(t)
  const first = add('app')
  // The scripted client rejects the ACP discovery step after finishing the login.
  assert.throws(() =>
    execFileSync(process.execPath, ['scripts/gemini-login.mjs', 'shell'], {
      env: { HOME: user, PATH: '/usr/bin:/bin' },
      stdio: 'pipe',
      timeout: 10000,
    }),
  )
  assert.ok(existsSync(join(root, 'gemini/shell/login')))
  const [restored, second] = load()
  assert.deepEqual(restored, first)
  assert.deepEqual(add('shell'), second)
})
