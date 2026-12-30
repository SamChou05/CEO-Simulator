// Exercise the shipping window delegate and built app against a private Relay
// server. No app preferences, named WebKit store or installed Relay port.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'Mac Today preserves an unsent chat and syncs document and bookmark edits from detached panes',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const relay = relayServer('mac-panes', { built: true })
    t.after(() => relay.cleanup())
    const { port } = new URL(await relay.start())
    await relay.stop()
    assert.ok(port && port !== '14321')
    const app = join(relay.home, 'Fixture.app')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const binary = join(relay.home, 'panes')
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    const fixture = await readFile('test/macos-panes.swift', 'utf8')
    assert.match(runtime, /static let port = 14321\b/)
    assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))
    await writeFile(
      source,
      swift
        .replace('@main\n', '')
        .replace(
          'let configuration = WKWebViewConfiguration()',
          '$&\n    configuration.websiteDataStore = paneTestStore',
        ) +
        '\n' +
        fixture,
    )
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
    assert.match(stdout, /Verified the document and unfinished chat after reloading Today/)
    assert.match(stdout, /Verified Copy link without Open in browser in the Mac popout/)
    assert.match(stdout, /Verified the new bookmark in Today and a fresh popout after closing the editor/)
    assert.match(stdout, /Verified the unfinished chat after competing renames/)
  },
)
