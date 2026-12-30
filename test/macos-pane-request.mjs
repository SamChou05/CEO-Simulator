// Reuse the restart probe's production app lifecycle and named WebKit store.
// Keep the window invisible and route Escape only to this fixture's NSWindow.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'Mac restores only the question after a failed save and retry, then again after quitting during citation review',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
    const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
    if ([version, sdk].some((v) => Number.parseInt(v, 10) < 14))
      return t.skip('Named WebKit stores require macOS 14 and its SDK or newer.')

    const relay = relayServer('mac-pane-request', { built: true })
    t.after(() => relay.cleanup())
    const { port } = new URL(await relay.start())
    await relay.stop()
    assert.ok(port && port !== '14321')
    const id = randomUUID()
    const app = join(relay.home, 'Fixture.app')
    const binary = join(app, 'Contents/MacOS/Relay')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    assert.match(runtime, /static let port = 14321\b/)
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))

    const panes = await readFile('test/macos-panes.swift', 'utf8')
    const driver = panes.slice(
      panes.indexOf('private let composer ='),
      panes.indexOf('  private func closeDocument('),
    )
    assert.match(driver, /private func popDocument\(/)
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const common = await readFile('test/helpers/mac-restart.swift', 'utf8')
    const scenario = await readFile('test/macos-pane-request.swift', 'utf8')
    const delegate = swift
      .replace('app.setActivationPolicy(.regular)', 'app.setActivationPolicy(.prohibited)')
      .replace('NSApp.activate(ignoringOtherApps: true)', '')
      .replace('window.makeKeyAndOrderFront(nil)', 'hideProbeWindow()\n    $&')
      .replace(
        'func applicationDidFinishLaunching(_ notification: Notification) {',
        '$&\n    if startProbe() { return }',
      )
      .replace('let configuration = WKWebViewConfiguration()', '$&\n    configureProbe(configuration)')
      .replace('let choice = alert.runModal()', 'let choice = probeAlert(alert)')
      .replace('alert.runModal()\n    NSApp.terminate(nil)', '_ = probeAlert(alert)')
    assert.doesNotMatch(delegate, /NSApp\.activate\(|setActivationPolicy\(\.regular\)/)
    for (const hook of ['hideProbeWindow()', 'startProbe()', 'configureProbe(configuration)'])
      assert.ok(delegate.includes(hook), 'Missing test hook ' + hook)
    await writeFile(source, [delegate, driver, '}', common, scenario].join('\n'))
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

    async function launch(phase, scenario = '') {
      const { stdout } = await run(binary, [id, phase, scenario], {
        timeout: phase === 'cleanup' ? 20_000 : 75_000,
        env: { ...relay.env, CFFIXED_USER_HOME: relay.home },
      }).catch((error) => {
        if (error.stdout) t.diagnostic(error.stdout.trim())
        throw error
      })
      if (phase === 'cleanup') return
      t.diagnostic(stdout.trim())
      assert.match(stdout, /Verified exact unsent request without sharing or approval/)
      if (scenario === 'review') assert.match(stdout, /Verified paused review with one saved question/)
      assert.match(stdout, /Relay server exited during normal quit/)
    }
    try {
      await launch('write')
      await launch('read', 'review')
      await launch('read')
    } finally {
      await launch('cleanup')
    }
  },
)
