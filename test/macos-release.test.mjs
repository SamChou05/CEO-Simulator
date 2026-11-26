import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { finishRelease, prepareRelease, releaseSettings } from '../scripts/release-macos.mjs'

const env = {
  RELAY_SIGNING_IDENTITY: 'Developer ID Application: Example (ABCDEFGHIJ)',
  RELAY_UPDATE_PUBLIC_KEY: Buffer.alloc(32, 7).toString('base64'),
  RELAY_BUILD_NUMBER: '32',
  RELAY_SPARKLE_ARCHIVE: '/fixture/Sparkle.tar.xz',
  RELAY_NOTARY_PROFILE: 'fixture',
  RELAY_SPARKLE_ACCOUNT: 'fixture',
  RELAY_UPDATE_FEED: 'https://relay.example.test/releases/' + process.arch + '/appcast.xml',
}

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'relay-release-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('distribution requires explicit signing, keychain labels, build and architecture-specific HTTPS feed', () => {
  for (const key of Object.keys(env))
    assert.throws(() => releaseSettings({ ...env, [key]: undefined }, false))
  for (const [key, value] of [
    ['RELAY_SIGNING_IDENTITY', '-'],
    ['RELAY_SPARKLE_ACCOUNT', '-x'],
    ['RELAY_UPDATE_PUBLIC_KEY', 'bogus'],
    ['RELAY_BUILD_NUMBER', '0'],
    ['RELAY_BUILD_NUMBER', '3.1'],
    ...['http://relay.test/', 'https://user:pass@relay.test/', 'https://relay.test/../'].map((base) => [
      'RELAY_UPDATE_FEED',
      base + process.arch + '/appcast.xml',
    ]),
    ['RELAY_UPDATE_FEED', 'https://relay.test/other/appcast.xml'],
    ['RELAY_UPDATE_FEED', env.RELAY_UPDATE_FEED + '?token=example'],
  ])
    assert.throws(() => releaseSettings({ ...env, [key]: value }, false))
  const rehearsal = releaseSettings(env, true)
  assert.equal(rehearsal.identity, '-')
  assert.equal(rehearsal.profile, undefined)
  assert.equal(rehearsal.account, undefined)
  assert.equal(new URL(rehearsal.feed).hostname, 'updates.invalid')
})

test('a modified Sparkle archive stops before extraction or keychain access', (t) => {
  const stage = temporary(t)
  const archive = join(stage, 'bad.tar.xz')
  writeFileSync(archive, 'bad')
  const run = () => assert.fail('no commands allowed')
  for (const rehearse of [false, true])
    assert.throws(
      () => prepareRelease({ stage, run, rehearse, env: { ...env, RELAY_SPARKLE_ARCHIVE: archive } }),
      /checksum mismatch/,
    )
})

// Fake every external process. No signing, submission, network or installation.
for (const scenario of [
  'accepted',
  'app rejected',
  'image rejected',
  'bad feed',
  'wrong version',
  'bad archive',
]) {
  test('simulated macOS distribution verification, ' + scenario, (t) => {
    const stage = temporary(t)
    const output = join(stage, 'release')
    const config = releaseSettings(env, false)
    const calls = []
    const name = 'Relay-' + process.arch + '-32.dmg'
    const diskImage = (app, dmg) => {
      assert.equal(basename(app), 'Relay.app')
      assert.equal(basename(dmg), name)
      assert.ok(calls.some(([, first, second]) => first === 'stapler' && second === 'validate'))
      writeFileSync(dmg, 'fixture')
    }
    function run(tool, args) {
      const command = basename(tool)
      calls.push([command, ...args])
      assert.ok(!existsSync(output))
      if (args[0] === 'notarytool') {
        assert.deepEqual(args.slice(3), [
          '--keychain-profile',
          'fixture',
          '--wait',
          '--output-format',
          'json',
        ])
        const reject = scenario === (args[2].endsWith('.zip') ? 'app rejected' : 'image rejected')
        return JSON.stringify({ status: reject ? 'Invalid' : 'Accepted', id: 'fixture' })
      }
      if (command === 'generate_appcast') {
        const prefix = new URL('.', config.feed).href
        assert.equal(args[3], prefix)
        writeFileSync(
          join(args.at(-1), 'appcast.xml'),
          `<rss><channel><sparkle:bundleIdentifier>local.relay.workspace</sparkle:bundleIdentifier>
          <item><sparkle:version>${scenario === 'wrong version' ? '31' : '32'}</sparkle:version>
          <enclosure url="${prefix}${name}" sparkle:edSignature="signature" /></item></channel></rss>`,
        )
      }
      if (command === 'sign_update') {
        assert.deepEqual(args.slice(0, 3), ['--account', 'fixture', '--verify'])
        if (args[3].endsWith('.xml') && scenario === 'bad feed') throw new Error('bad feed')
        if (args[3].endsWith('.dmg')) {
          assert.equal(args[4], 'signature')
          if (scenario === 'bad archive') throw new Error('bad archive')
        }
      }
    }
    const finish = () => finishRelease({ stage, output, diskImage, config, run })
    if (scenario !== 'accepted') {
      assert.throws(finish, /Notarization failed|bad feed|bad archive|Unexpected update feed/)
      assert.ok(!existsSync(output))
      return
    }
    finish()
    assert.deepEqual(readdirSync(output).sort(), [name, 'appcast.xml'].sort())
    assert.equal(readFileSync(join(output, name), 'utf8'), 'fixture')
    assert.equal(calls.filter(([, op]) => op === 'notarytool').length, 2)
    assert.equal(calls.filter(([, op, arg]) => op === 'stapler' && arg === 'validate').length, 2)
    assert.equal(calls.filter(([cmd]) => cmd === 'sign_update').length, 2)
    assert.equal(calls.filter(([cmd]) => cmd === 'spctl').length, 2)
  })
}

test('optional real Sparkle compile and ad hoc verification in a disposable bundle', (t) => {
  if (process.platform !== 'darwin' || !process.env.RELAY_SPARKLE_ARCHIVE)
    return t.skip('Requires macOS and the pinned archive')
  const temp = temporary(t)
  const result = execFileSync(process.execPath, ['scripts/package-macos.mjs', '--rehearse-release'], {
    env: {
      HOME: temp,
      TMPDIR: temp,
      PATH: '/usr/bin:/bin',
      RELAY_SPARKLE_ARCHIVE: process.env.RELAY_SPARKLE_ARCHIVE,
    },
    stdio: 'pipe',
  })
  assert.match(String(result), /Verified temporary ad hoc Relay.app with Sparkle/)
  assert.ok(!readdirSync(temp).some((name) => name.startsWith('.relay-build-')))
})
