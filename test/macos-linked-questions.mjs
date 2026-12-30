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
  'Mac keeps two linked questions separate through quit and restores only text on request',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
    const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
    if (parseInt(version, 10) < 14 || parseInt(sdk, 10) < 14)
      return t.skip('Named WebKit stores require macOS 14+ and its SDK.')

    const relay = relayServer('mac-linked-questions', { built: true })
    let identifier = randomUUID()
    const app = join(relay.home, 'Fixture.app')
    const binary = join(relay.home, 'linked-questions')
    const source = join(relay.home, 'Relay.swift')
    const server = join(relay.home, 'Server.swift')
    const env = { ...relay.env, CFFIXED_USER_HOME: relay.home }
    let launched = false
    async function launch(phase) {
      const { stdout } = await run(binary, [app, identifier, phase], { env, timeout: 75_000 }).catch(
        (error) => {
          if (error.stdout) t.diagnostic(error.stdout.trim())
          throw error
        },
      )
      if (stdout) t.diagnostic(stdout.trim())
      if (phase === 'abrupt') assert.match(stdout, /Stopped immediately after strict commit/)
      else if (phase !== 'cleanup') assert.match(stdout, /Native quit stopped the server/)
    }
    t.after(async () => {
      try {
        if (launched) await launch('cleanup')
      } finally {
        await relay.cleanup()
      }
    })

    const origin = await relay.start()
    assert.equal((await relay.state()).online, false)
    await relay.stop()
    const { port } = new URL(origin)
    assert.ok(port && port !== '14321')
    // Add the test entry point and isolated WebKit store only to temporary
    // sources. Keep the shipping native window menu, server and quit handling.
    const swift = await readFile('desktop/Relay.swift', 'utf8')
    const runtime = await readFile('desktop/Server.swift', 'utf8')
    const check = await readFile('test/macos-linked-questions.swift', 'utf8')
    assert.match(runtime, /static let port = 14321\b/)
    assert.match(swift, /let configuration = WKWebViewConfiguration\(\)/)
    await writeFile(server, runtime.replace('static let port = 14321', 'static let port = ' + port))
    await writeFile(
      source,
      swift
        .replace('@main\n', '')
        .replace(
          'let configuration = WKWebViewConfiguration()',
          '$&\n    configureQuestions(configuration)',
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
    await launch('read')
    await launch('cleanup')
    identifier = randomUUID()
    await launch('abrupt')
    await launch('read')
    assert.equal(await relay.start(), origin)
    assert.equal((await relay.state()).online, false)
  },
)
