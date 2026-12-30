// Same isolated native app and page driver as macos-panes. Only the chat
// response is simulated. Both WKWebViews use the production pane stores.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'Mac keeps a held pane chat request and follow-up in one project across a popout and project switch',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const relay = relayServer('mac-pane-chat', { built: true })
    t.after(() => relay.cleanup())
    const { port } = new URL(await relay.start())
    await relay.stop()
    assert.ok(port && port !== '14321')
    const app = join(relay.home, 'Fixture.app')
    const binary = join(relay.home, 'chat')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const panes = await readFile('test/macos-panes.swift', 'utf8')
    const chat = await readFile('test/macos-pane-chat.swift', 'utf8')
    const start = panes.indexOf('    let today = PanePage(view: browsers[0])')
    const end = panes.indexOf('\n  }\n}\n\n@main', start)
    assert.ok(start > 0 && end > start)
    assert.match(runtime, /static let port = 14321\b/)
    assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))
    const delegate = swift
      .replace('@main\n', '')
      .replace('let configuration = WKWebViewConfiguration()', '$&\n    configurePaneChat(configuration)')
    const driver =
      panes.slice(0, start) + '    try await exerciseChat(PanePage(view: browsers[0]))' + panes.slice(end)
    await writeFile(source, [delegate, driver, chat].join('\n'))
    await run(process.execPath, ['scripts/package-macos.mjs', '--linked', app], { timeout: 90_000 })
    await run('/usr/bin/swiftc', ['-parse-as-library', server, 'desktop/Quit.swift', source, '-o', binary], {
      timeout: 90_000,
    })
    const { stdout } = await run(binary, [app], {
      timeout: 75_000,
      env: { ...relay.env, CFFIXED_USER_HOME: relay.home },
    }).catch((error) => {
      if (error.stdout) t.diagnostic(error.stdout.trim())
      throw error
    })
    t.diagnostic(stdout.trim())
    assert.match(stdout, /Verified one simulated request across both windows/)
    assert.match(stdout, /Verified the other project kept only its own draft/)
  },
)
