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
  'Mac Coding restores an unsent pair after restart and recovers Git feedback after reload and full quit',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
    const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
    if (parseInt(version, 10) < 14 || parseInt(sdk, 10) < 14)
      return t.skip('Named WebKit stores require macOS 14+ and its SDK.')

    const relay = relayServer('mac-first-assignment', { built: true })
    const identifier = randomUUID()
    const repo = join(relay.home, 'Orchard')
    const app = join(relay.home, 'Fixture.app')
    const binary = join(relay.home, 'first-assignment')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const env = { ...relay.env, CFFIXED_USER_HOME: relay.home }
    let launched = false
    async function launch(phase) {
      const { stdout } = await run(binary, [app, identifier, repo, phase], { env, timeout: 60_000 }).catch(
        (error) => {
          if (error.stdout) t.diagnostic(error.stdout.trim())
          throw error
        },
      )
      if (stdout) t.diagnostic(stdout.trim())
    }
    t.after(async () => {
      try {
        if (launched) await launch('cleanup')
      } finally {
        await relay.cleanup()
      }
    })

    await run('/usr/bin/git', ['init', '-q', '-b', 'main', repo], { env })
    const origin = await relay.start()
    await relay.stop()
    const { port } = new URL(origin)
    assert.ok(port && port !== '14321')
    // As in the second-window test, inject the fixture only in temporary sources.
    // Keep the native workspace loader, server lifecycle and quit bridge intact.
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    const check = await readFile('test/macos-first-assignment.swift', 'utf8')
    assert.match(runtime, /static let port = 14321\b/)
    assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))
    await writeFile(
      source,
      swift
        .replace('@main\n', '')
        .replace(
          'let configuration = WKWebViewConfiguration()',
          '$&\n    configureFirstAssignment(configuration)',
        ) +
        '\n' +
        check,
    )
    await run(process.execPath, ['scripts/package-macos.mjs', '--linked', app], { env, timeout: 90_000 })
    await run('/usr/bin/swiftc', ['-parse-as-library', server, 'desktop/Quit.swift', source, '-o', binary], {
      env,
      timeout: 90_000,
    })
    launched = true
    await launch('write')
    for (const file of ['alpha.js', 'beta.js']) await writeFile(join(repo, file), 'const count = 1\n')
    await launch('read')
    await launch('recover')

    // Reopen the real database after both processes have shut down.
    assert.equal(await relay.start(), origin)
    const snapshot = await relay.state()
    assert.equal(snapshot.online, false)
    const projects = snapshot.projects.filter((project) => project.cwd === repo)
    assert.equal(projects.length, 1)
    assert.deepEqual(projects[0].workers, [])
    assert.deepEqual(projects[0].tasks, [])
  },
)
