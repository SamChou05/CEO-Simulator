// Use the app's actual launch, quit checks and child-process lifetime twice.
// Neither process uses the installed app's origin, preferences or WebKit data.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { relayServer } from './relay-server.mjs'

const run = promisify(execFile)

async function freePort(port = 0) {
  const socket = createServer().listen(port, '127.0.0.1')
  await once(socket, 'listening')
  const number = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return number
}

// Use a new home, port, bundle identifier and named WebKit store per test.
export async function restartFixture(t, scenario, check, { offscreen = false } = {}) {
  const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
  const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
  if ([version, sdk].some((v) => Number.parseInt(v, 10) < 14))
    return t.skip('Named WebKit stores require macOS 14 and its SDK or newer.')

  const relay = relayServer('mac-' + scenario + '-restart', { built: true })
  let id = randomUUID()
  const app = join(relay.home, 'Fixture.app')
  const binary = join(app, 'Contents/MacOS/Relay')
  const source = join(relay.home, 'Relay.swift')
  const server = join(relay.home, 'Server.swift')
  let launched = false
  const launch = async (phase, route = '') => {
    const { stdout } = await run(binary, [id, phase, route], {
      timeout: phase === 'cleanup' ? 20_000 : 75_000,
      env: { ...relay.env, CFFIXED_USER_HOME: relay.home },
    }).catch((error) => {
      if (error.stdout) t.diagnostic(error.stdout.trim())
      throw error
    })
    if (phase !== 'cleanup') {
      t.diagnostic(stdout.trim())
      if (phase === 'abrupt') assert.match(stdout, /Exited immediately after strict record commit/)
      else assert.match(stdout, /Relay server exited during normal quit/)
      await freePort(port)
    }
    return stdout
  }
  t.after(async () => {
    try {
      if (launched) await launch('cleanup')
    } finally {
      await relay.cleanup()
    }
  })

  const port = await freePort()
  assert.notEqual(port, 14321)
  const runtime = await readFile('desktop/Server.swift', 'utf8')
  assert.match(runtime, /static let port = 14321\b/)
  await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))

  // Reuse the native pane smoke test's DOM driver and popout checks.
  const panes = await readFile('test/macos-panes.swift', 'utf8')
  const helpers = panes.slice(
    panes.indexOf('private let composer ='),
    panes.indexOf('  private func closeDocument('),
  )
  assert.match(helpers, /private func popDocument\(/)
  let swift = await readFile('desktop/Relay.swift', 'utf8')
  if (offscreen) {
    assert.match(swift, /window\.makeKeyAndOrderFront\(nil\)/)
    swift = swift
      .replace('app.setActivationPolicy(.regular)', 'app.setActivationPolicy(.prohibited)')
      .replace(
        'window.makeKeyAndOrderFront(nil)',
        'window.alphaValue = 0\n    window.ignoresMouseEvents = true\n    window.setContentSize(Self.minimumContentSize)\n    $&',
      )
    assert.match(swift, /app\.setActivationPolicy\(\.prohibited\)/)
  }
  const common = await readFile('test/helpers/mac-restart.swift', 'utf8')
  const fixture = await readFile('test/macos-' + scenario + '-restart.swift', 'utf8')
  assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
  assert.match(swift, /func applicationDidFinishLaunching\(_ notification: Notification\) \{/)
  await writeFile(
    source,
    swift
      .replace('app.setActivationPolicy(.regular)', 'app.setActivationPolicy(.accessory)')
      .replace('NSApp.activate(ignoringOtherApps: true)', '')
      .replace(
        'func applicationDidFinishLaunching(_ notification: Notification) {',
        '$&\n    if startProbe() { return }',
      )
      .replace('let configuration = WKWebViewConfiguration()', '$&\n    configureProbe(configuration)')
      .replace('let choice = alert.runModal()', 'let choice = probeAlert(alert)')
      .replace('alert.runModal()\n    NSApp.terminate(nil)', '_ = probeAlert(alert)') +
      '\n' +
      helpers +
      '}\n' +
      common +
      '\n' +
      fixture,
  )
  await run(process.execPath, ['scripts/package-macos.mjs', '--linked', app], { timeout: 90_000 })
  await run('/usr/bin/plutil', [
    '-replace',
    'CFBundleIdentifier',
    '-string',
    'local.relay.test.' + id,
    join(app, 'Contents/Info.plist'),
  ])
  await run('/usr/bin/swiftc', ['-parse-as-library', server, 'desktop/Quit.swift', source, '-o', binary], {
    timeout: 90_000,
    env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '14.0' },
  })
  await run('/usr/bin/codesign', ['--force', '--sign', '-', app])
  await check(async (run) => {
    launched = true
    await run(launch)
    await launch('cleanup')
    launched = false
    id = randomUUID()
  })
}
