// Use the app's actual launch, quit checks and child-process lifetime twice.
// Neither process uses the installed app's origin, preferences or WebKit data.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

async function freePort(port = 0) {
  const socket = createServer().listen(port, '127.0.0.1')
  await once(socket, 'listening')
  const number = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return number
}

test(
  'Mac Relay quits with an edited detached document open and recovers it and both unsent chats after relaunch',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
    const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
    if ([version, sdk].some((v) => Number.parseInt(v, 10) < 14))
      return t.skip('Named WebKit stores require macOS 14 and its SDK or newer.')

    const relay = relayServer('mac-pane-restart', { built: true })
    const id = randomUUID()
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
        assert.match(stdout, /Relay server exited during normal quit/)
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
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const fixture = await readFile('test/macos-pane-restart.swift', 'utf8')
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
    launched = true
    const first = await launch('write')
    const route = first.match(/Quitting with detached (#pane\/today\/[\da-f-]{36})/)?.[1]
    assert.ok(route)
    // Only pass the tab's identity across the process boundary, never its edits.
    const second = await launch('read', route)
    assert.match(second, /Verified both unsent chats and the edited document/)
  },
)
