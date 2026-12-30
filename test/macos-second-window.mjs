// Exercise the native Window menu in a private copy with an isolated port.
// The packaged app, its preferences, default WebKit store and port are never opened.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'Mac Window menu retains both workspaces and opens independent draft-safe pane windows',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const relay = relayServer('second-window', { built: true })
    t.after(() => relay.cleanup())
    const url = await relay.start()
    await relay.stop()
    const { port } = new URL(url)
    assert.ok(port && port !== '14321')
    const binary = join(relay.home, 'second-window')
    const app = join(relay.home, 'Fixture.app')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const check = await readFile('test/macos-second-window.swift', 'utf8')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    assert.match(runtime, /static let port = 14321\b/)
    assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
    // Use the real menu and window lifecycle, with a test entry point, a shared
    // ephemeral data store, and the same disposable loopback port as above.
    await writeFile(
      source,
      swift
        .replace('@main\n', '')
        .replace('let configuration = WKWebViewConfiguration()', '$&\n    configureTestPage(configuration)') +
        '\n' +
        check,
    )
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))
    await run(process.execPath, ['scripts/package-macos.mjs', '--linked', app], { timeout: 90000 })
    await run('/usr/bin/swiftc', ['-parse-as-library', server, 'desktop/Quit.swift', source, '-o', binary], {
      timeout: 90000,
    })
    const { stdout } = await run(binary, [app], {
      timeout: 45000,
      env: { ...relay.env, CFFIXED_USER_HOME: relay.home },
    })
    assert.match(stdout, /Second window retained/)
    assert.match(stdout, /Pane windows validated routes/)
  },
)
