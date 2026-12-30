import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
const linked = args[0] === '--linked'
const update = args[0] === '--update'
const release = args[0] === '--release'
const rehearse = args[0] === '--rehearse-release'
if (linked || update || release || rehearse) args.shift()
const output = resolve(args[0] ?? join(root, '.relay', 'Relay.app'))
const image = output.endsWith('.dmg')
const run = (tool, args, input) =>
  execFileSync(tool.startsWith('/') ? tool : '/usr/bin/' + tool, args, { input })
const macOS = '14.0'

// Copy only code and built assets. Never stage the checkout, credentials,
// database, dev server, package manager, local CLI or other user settings.
function copyFiles(source, destination, accept) {
  mkdirSync(destination, { recursive: true })
  for (const row of readdirSync(source, { withFileTypes: true })) {
    if (row.name.startsWith('.')) continue
    const from = join(source, row.name)
    const to = join(destination, row.name)
    if (row.isDirectory()) copyFiles(from, to, accept)
    else if (row.isFile() && accept(row.name)) copyFileSync(from, to)
  }
}

function portableRuntime(contents, node) {
  const helpers = join(contents, 'Helpers')
  const workspace = join(contents, 'Resources/workspace')
  const modules = join(workspace, 'node_modules')
  const dependencies = run('otool', ['-L', node]).toString().trimEnd().split('\n').slice(1)
  const license = join(dirname(node), '../LICENSE')
  if (!existsSync(license) || dependencies.some((line) => !/^\s+\/(usr\/lib|System\/Library)\//.test(line)))
    throw new Error(
      'Use an official standalone Node distribution with its license and no external libraries, or --linked.',
    )
  mkdirSync(helpers)
  copyFileSync(node, join(helpers, 'node'))
  copyFileSync(license, join(contents, 'Resources/Node-LICENSE.txt'))
  copyFiles(join(root, 'server'), join(workspace, 'server'), (name) =>
    /^(?:[\w.-]+\.mjs|NOTICE\.md|LICENSE)$/.test(name),
  )
  for (const asset of ['index.html', 'phone.js', 'phone.css'])
    copyFileSync(join(root, 'server/phone', asset), join(workspace, 'server/phone', asset))
  const dist = join(workspace, 'dist')
  mkdirSync(dist)
  for (const name of ['index.html', 'relay.svg']) {
    const asset = join(root, 'dist', name)
    if (!lstatSync(asset).isFile()) throw new Error('Rebuild the distribution before packaging.')
    copyFileSync(asset, join(dist, name))
  }
  copyFiles(join(root, 'dist/assets'), join(dist, 'assets'), (name) =>
    /^[\w.-]+\.(js|css|woff2|png|svg|webp)$/.test(name),
  )
  for (const name of ['node-pty', 'ws']) {
    const source = join(root, 'node_modules', name)
    const target = join(modules, name)
    copyFiles(
      join(source, 'lib'),
      join(target, 'lib'),
      (file) => file.endsWith('.js') && !file.endsWith('.test.js'),
    )
    const files = name === 'ws' ? ['index.js', 'wrapper.mjs'] : []
    for (const file of ['package.json', 'LICENSE', ...files])
      copyFileSync(join(source, file), join(target, file))
  }
  // The generated API worker loads the single-file ESM interpreter directly
  // from Node. The separately bundled browser worker cannot serve this role.
  for (const name of [
    'quickjs-emscripten-core',
    '@jitl/quickjs-ffi-types',
    '@jitl/quickjs-singlefile-browser-release-sync',
  ]) {
    const source = join(root, 'node_modules', name)
    const target = join(modules, name)
    copyFiles(join(source, 'dist'), join(target, 'dist'), (file) => file.endsWith('.mjs'))
    for (const file of ['package.json', 'LICENSE']) copyFileSync(join(source, file), join(target, file))
  }
  const prebuilt = 'node-pty/prebuilds/darwin-' + process.arch
  const native = join(modules, prebuilt)
  mkdirSync(native, { recursive: true })
  for (const file of ['pty.node', 'spawn-helper']) {
    copyFileSync(join(root, 'node_modules', prebuilt, file), join(native, file))
    if (file === 'spawn-helper') chmodSync(join(native, file), 0o755)
  }
  const licenses = []
  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  for (const [key, metadata] of Object.entries(packages)) {
    if (!key || metadata.dev || !key.startsWith('node_modules/') || key.includes('..')) continue
    const dir = join(root, key)
    if (metadata.optional && !existsSync(dir)) continue
    const license = readdirSync(dir).find((file) => /^license([.-](txt|md|mit))?$/i.test(file))
    if (!license) throw new Error('Missing license for ' + key)
    licenses.push(key.slice(13) + ' ' + metadata.version, readFileSync(join(dir, license), 'utf8'))
  }
  writeFileSync(join(contents, 'Resources/ThirdPartyLicenses.txt'), licenses.join('\n\n'))
}

function verify(app) {
  run('codesign', ['--verify', '--deep', '--strict', app])
}

function checkUpdate(app) {
  if (!lstatSync(app).isDirectory()) throw new Error('Choose the existing Relay.app itself.')
  const plist = join(app, 'Contents/Info.plist')
  const info = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', plist]))
  if (info.CFBundleIdentifier !== 'local.relay.workspace' || info.CFBundleExecutable !== 'Relay')
    throw new Error('This app is not a Relay desktop build.')
  if (info.SUFeedURL || info.SUPublicEDKey)
    throw new Error('Use Check for Updates in the Relay menu for a signed distribution.')
  verify(app)
  const binaries = [join(app, 'Contents/MacOS/Relay')]
  if (info.RelayBundled) binaries.push(join(app, 'Contents/Helpers/node'))
  const open = spawnSync('/usr/sbin/lsof', ['-nP', '-t', ...binaries])
  // macOS lsof can return 1 while still printing a PID when just one of
  // the requested files is open, e.g. a child still finishing shutdown.
  if (open.status !== 1 || open.stdout.length || open.stderr.length)
    throw new Error('Quit Relay before updating the app.')
}

function installBuild(bundle) {
  let backup
  if (update) {
    // Check again after compilation and keep the original out of the staging
    // tree so even a failed replacement leaves a usable previous build.
    checkUpdate(output)
    backup = join(mkdtempSync(join(dirname(output), 'Relay previous ')), basename(output))
    renameSync(output, backup)
  }
  try {
    mkdirSync(output)
    renameSync(bundle, output)
  } catch (error) {
    if (backup) throw new Error(error.message + '\nPrevious app preserved at ' + backup)
    throw error
  }
  if (backup) console.log('Previous app preserved at ' + backup)
}

function icon(stage, resources) {
  const mark = readFileSync(join(root, 'public/relay.svg'), 'utf8')
  const source = join(stage, 'Relay.svg')
  const set = join(stage, 'Relay.iconset')
  mkdirSync(set)
  writeFileSync(
    source,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
       <rect x="96" y="96" width="832" height="832" rx="188" fill="#6554ed"/>
       ${mark.replace('<svg ', '<svg x="242" y="230" width="540" height="540" ').replace('#6554ed', 'white')}
     </svg>`,
  )
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale)
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`
      run('sips', ['-s', 'format', 'png', '-z', pixels, pixels, source, '--out', join(set, name)])
    }
  }
  run('iconutil', ['-c', 'icns', set, '-o', join(resources, 'Relay.icns')])
}

function diskImage(bundle, output) {
  const source = join(dirname(bundle), 'Installer')
  mkdirSync(source)
  renameSync(bundle, join(source, 'Relay.app'))
  symlinkSync('/Applications', join(source, 'Applications'))
  run('hdiutil', ['create', '-srcfolder', source, '-volname', 'Relay', '-format', 'UDZO', output])
}

async function packageApp() {
  if (process.platform !== 'darwin') throw new Error('Build Relay.app on a Mac with Swift installed.')
  if (
    release
      ? args.length !== 1 || args[0].startsWith('-') || image || output.endsWith('.app')
      : rehearse
        ? args.length !== 0
        : args.length > 1 ||
          (update && !args.length) ||
          !(output.endsWith('.app') || (image && !update && !linked))
  )
    throw new Error(
      'Usage: node scripts/package-macos.mjs [--linked | --update] [path/to/Relay.app] or [path/to/Relay.dmg] or --release new-directory or --rehearse-release',
    )
  if (update) checkUpdate(output)
  else if (!rehearse && existsSync(output))
    throw new Error(`Choose a new output path. ${output} already exists.`)
  if (!existsSync(join(root, 'dist/index.html'))) throw new Error('Run npm run build first.')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('Use Node 22.13 or newer.')
  const node = realpathSync(process.execPath)
  if (dirname(node).includes(':')) throw new Error('Use a Node installation with no colon in its path.')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const parent = rehearse ? tmpdir() : dirname(output)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.relay-build-'))
  try {
    const bundle = join(stage, 'Relay.app')
    const contents = join(bundle, 'Contents')
    const resources = join(contents, 'Resources')
    const bin = join(contents, 'MacOS')
    mkdirSync(resources, { recursive: true })
    mkdirSync(bin)
    const distribution =
      release || rehearse
        ? (await import('./release-macos.mjs')).prepareRelease({ stage, run, rehearse })
        : null
    const info = {
      CFBundleExecutable: 'Relay',
      CFBundleIconFile: 'Relay.icns',
      CFBundleIdentifier: 'local.relay.workspace',
      CFBundleName: 'Relay',
      CFBundlePackageType: 'APPL',
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      ...distribution?.info,
      LSMinimumSystemVersion: macOS,
      NSHighResolutionCapable: true,
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      ...(linked ? { RelayNode: node, RelayRoot: root } : { RelayBundled: true }),
    }
    run('plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '-'], JSON.stringify(info))
    icon(stage, resources)
    copyFileSync(join(root, 'desktop/watch-parent.mjs'), join(resources, 'watch-parent.mjs'))
    if (!linked) portableRuntime(contents, node)
    const arch = process.arch === 'x64' ? 'x86_64' : process.arch
    run('xcrun', [
      'swiftc',
      '-target',
      `${arch}-apple-macosx${macOS}`,
      '-parse-as-library',
      '-O',
      ...(distribution?.swiftFlags ?? []),
      join(root, 'desktop/Server.swift'),
      join(root, 'desktop/Quit.swift'),
      join(root, 'desktop/Relay.swift'),
      '-o',
      join(bin, 'Relay'),
    ])
    if (distribution) distribution.sign()
    else run('codesign', ['--sign', '-', bundle])
    verify(bundle)
    if (distribution) {
      // Exercise Node with the production JIT entitlement. Developer ID
      // builds must also load the same-team native PTY under library validation.
      execFileSync(
        join(contents, 'Helpers/node'),
        [
          '--no-warnings',
          '-e',
          "new (require('node:sqlite').DatabaseSync)(':memory:').close();" +
            (release ? "require('node-pty')" : ''),
        ],
        {
          cwd: join(resources, 'workspace'),
          env: { HOME: stage, PATH: '/usr/bin:/bin' },
          timeout: 10000,
        },
      )
    }
    if (rehearse) {
      console.log(
        'Verified temporary ad hoc Relay.app with Sparkle. No signing identity, submission or publication used.',
      )
      return
    }
    if (release) {
      distribution.finish(output, diskImage)
      console.log('Verified signed disk image and appcast in ' + output + '. Nothing published.')
      return
    }
    if (image) diskImage(bundle, output)
    else installBuild(bundle)
    console.log(
      'Built ' +
        output +
        '\n' +
        (linked
          ? 'Keep this checkout and Node installation in place. '
          : image
            ? 'Open the disk image and drag Relay to Applications. '
            : 'The Relay server and Node runtime are included. ') +
        'Quit any other Relay server before opening the app.',
    )
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

try {
  await packageApp()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
