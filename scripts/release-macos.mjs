import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// Official Sparkle-2.11.1.tar.xz. A version change requires reviewing the
// new archive, helper layout, signature requirements and license together.
const sparkleDigest = 'd1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98'

export function releaseSettings(env, rehearse) {
  if (!isAbsolute(env.RELAY_SPARKLE_ARCHIVE ?? ''))
    throw new Error('Set RELAY_SPARKLE_ARCHIVE to the absolute path of Sparkle-2.11.1.tar.xz.')
  const archive = env.RELAY_SPARKLE_ARCHIVE
  // A rehearsal never reads a real channel, signing identity or keychain.
  if (rehearse)
    return {
      archive,
      identity: '-',
      feed: 'https://updates.invalid/' + process.arch + '/appcast.xml',
      build: '1',
      publicKey: Buffer.alloc(32).toString('base64'),
    }

  const {
    RELAY_SIGNING_IDENTITY: identity,
    RELAY_NOTARY_PROFILE: profile,
    RELAY_SPARKLE_ACCOUNT: account,
    RELAY_UPDATE_FEED: feed,
    RELAY_BUILD_NUMBER: build,
    RELAY_UPDATE_PUBLIC_KEY: publicKey,
  } = env
  if (!/^Developer ID Application: [^\r\n]+ \([A-Z0-9]{10}\)$/.test(identity ?? ''))
    throw new Error(
      'Set RELAY_SIGNING_IDENTITY to a Developer ID Application identity including the team ID.',
    )
  for (const [name, value] of Object.entries({
    RELAY_NOTARY_PROFILE: profile,
    RELAY_SPARKLE_ACCOUNT: account,
  }))
    if (!/^[a-zA-Z0-9][\w.-]{0,127}$/.test(value ?? ''))
      throw new Error('Set a valid Keychain label for ' + name)
  if (!/^[1-9]\d{0,8}$/.test(build ?? ''))
    throw new Error('Set RELAY_BUILD_NUMBER to a positive build number.')
  if (
    !/^https:\/\/[a-z0-9.-]+(?:\/[\w-]+)*\/appcast\.xml$/.test(feed ?? '') ||
    !URL.canParse(feed) ||
    new URL(feed).href !== feed ||
    !feed.endsWith('/' + process.arch + '/appcast.xml')
  )
    throw new Error('Set RELAY_UPDATE_FEED to an HTTPS URL ending in /' + process.arch + '/appcast.xml.')
  if (
    !/^[A-Za-z0-9+/]{43}=$/.test(publicKey ?? '') ||
    Buffer.from(publicKey, 'base64').toString('base64') !== publicKey
  )
    throw new Error('Set RELAY_UPDATE_PUBLIC_KEY to the Sparkle Ed25519 public key.')
  return { archive, identity, profile, account, feed, build, publicKey }
}

function notarize(run, profile, submitted, target) {
  const report = JSON.parse(
    run('xcrun', [
      'notarytool',
      'submit',
      submitted,
      '--keychain-profile',
      profile,
      '--wait',
      '--output-format',
      'json',
    ]),
  )
  if (report.status !== 'Accepted') throw new Error('Notarization failed. Check submission ' + report.id)
  run('xcrun', ['stapler', 'staple', target])
  run('xcrun', ['stapler', 'validate', target])
}

export function prepareRelease({ stage, run, rehearse, env = process.env }) {
  const config = releaseSettings(env, rehearse)
  const archive = readFileSync(config.archive)
  if (createHash('sha256').update(archive).digest('hex') !== sparkleDigest)
    throw new Error('Sparkle archive checksum mismatch. Use the official Sparkle-2.11.1.tar.xz.')
  const tools = join(stage, 'sparkle')
  mkdirSync(tools)
  run('tar', ['-xJf', '-', '-C', tools], archive)
  const bin = (name) => join(tools, 'bin', name)
  if (!rehearse) {
    const key = run(bin('generate_keys'), ['--account', config.account, '-p']).toString().trim()
    if (key !== config.publicKey) throw new Error('The Sparkle account does not match the update public key.')
    const identities = run('security', ['find-identity', '-v', '-p', 'codesigning']).toString()
    if (!identities.includes('"' + config.identity + '"'))
      throw new Error('Developer ID Application identity unavailable.')
  }
  const bundle = join(stage, 'Relay.app')
  const contents = join(bundle, 'Contents')
  const frameworks = join(contents, 'Frameworks')
  const framework = join(frameworks, 'Sparkle.framework')
  mkdirSync(frameworks)
  run('ditto', [join(tools, 'Sparkle.framework'), framework])
  copyFileSync(join(tools, 'LICENSE'), join(contents, 'Resources/Sparkle-LICENSE.txt'))
  return {
    info: {
      CFBundleVersion: config.build,
      SUFeedURL: config.feed,
      SUPublicEDKey: config.publicKey,
      SUEnableAutomaticChecks: false,
      SUAutomaticallyUpdate: false,
      SURequireSignedFeed: true,
      SURequireFeedBundleIdentifier: true,
      SUSignedFeedFailureExpirationInterval: 0,
      SUVerifyUpdateBeforeExtraction: true,
      SUAllowsKeyRotationBeforeExtraction: false,
      SUAllowsPackageUpdates: false,
    },
    swiftFlags: [
      '-D',
      'RELAY_SPARKLE',
      '-F',
      frameworks,
      '-Xlinker',
      '-rpath',
      '-Xlinker',
      '@executable_path/../Frameworks',
    ],
    sign() {
      const dependencies = run('otool', ['-L', join(contents, 'MacOS/Relay')]).toString()
      if (!dependencies.includes('@rpath/Sparkle.framework/Versions/B/Sparkle'))
        throw new Error('Missing the Sparkle runtime dependency.')
      const sign = (path, extra = []) =>
        run('codesign', [
          '--force',
          '--sign',
          config.identity,
          rehearse ? '--timestamp=none' : '--timestamp',
          '--options',
          'runtime',
          ...extra,
          path,
        ])
      const native = join(
        contents,
        'Resources/workspace/node_modules/node-pty/prebuilds/darwin-' + process.arch,
      )
      sign(join(native, 'pty.node'))
      sign(join(native, 'spawn-helper'))
      const entitlements = join(stage, 'node.plist')
      run(
        'plutil',
        ['-convert', 'xml1', '-o', entitlements, '-'],
        JSON.stringify({
          'com.apple.security.cs.allow-jit': true,
        }),
      )
      sign(join(contents, 'Helpers/node'), ['--entitlements', entitlements])
      for (const file of [
        'XPCServices/Downloader.xpc',
        'XPCServices/Installer.xpc',
        'Autoupdate',
        'Updater.app',
      ])
        sign(join(framework, 'Versions/B', file))
      sign(framework)
      sign(bundle)
    },
    finish(output, diskImage) {
      if (rehearse) throw new Error('Rehearsals cannot create releases.')
      finishRelease({ stage, output, diskImage, run, config })
    },
  }
}

// Only this phase submits to Apple. Publication to the feed host is always separate.
export function finishRelease({ stage, output, diskImage, run, config }) {
  const { account, identity, profile, feed, build } = config
  const bundle = join(stage, 'Relay.app')
  const zip = join(stage, 'Relay.zip')
  run('ditto', ['-c', '-k', '--keepParent', bundle, zip])
  notarize(run, profile, zip, bundle)
  run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle])
  const files = join(stage, 'channel')
  mkdirSync(files)
  const name = 'Relay-' + process.arch + '-' + build + '.dmg'
  const dmg = join(files, name)
  diskImage(bundle, dmg)
  run('codesign', ['--sign', identity, '--timestamp', '--identifier', 'local.relay.workspace.dmg', dmg])
  notarize(run, profile, dmg, dmg)
  run('codesign', ['--verify', '--strict', dmg])
  run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg])
  const bin = (name) => join(stage, 'sparkle/bin', name)
  const prefix = new URL('.', feed).href
  run(bin('generate_appcast'), ['--account', account, '--download-url-prefix', prefix, files])
  const xml = join(files, 'appcast.xml')
  const verify = (path, ...args) => run(bin('sign_update'), ['--account', account, '--verify', path, ...args])
  verify(xml)
  const text = readFileSync(xml, 'utf8')
  const entries = text.match(/<enclosure\b[^>]*>/g) ?? []
  const signature = entries[0]?.match(/\bsparkle:edSignature="([^"]+)"/)?.[1]
  if (
    entries.length !== 1 ||
    !signature ||
    !entries[0].includes('url="' + prefix + name + '"') ||
    !text.includes('<sparkle:version>' + build + '</sparkle:version>') ||
    !text.includes('<sparkle:bundleIdentifier>local.relay.workspace</sparkle:bundleIdentifier>')
  )
    throw new Error('Unexpected update feed contents.')
  verify(dmg, signature)
  mkdirSync(output)
  renameSync(files, output)
}
