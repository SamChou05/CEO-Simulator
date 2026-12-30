import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'linked workspace changes and drafts survive two simultaneous native Mac windows and relaunch',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { stdout: version } = await run('/usr/bin/sw_vers', ['-productVersion'])
    if (Number.parseInt(version, 10) < 14) return t.skip('Named WebKit stores require macOS 14 or newer.')
    const { stdout: sdk } = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
    if (Number.parseInt(sdk, 10) < 14) return t.skip('Named WebKit stores require the macOS 14 SDK or newer.')

    const relay = relayServer('mac-linked-windows', { built: true })
    const identifier = randomUUID()
    const binary = join(relay.home, 'linked-window-test')
    let origin
    t.after(async () => {
      try {
        if (origin) await run(binary, [origin, identifier, 'cleanup'], { timeout: 20_000 })
      } finally {
        await relay.cleanup()
      }
    })

    await run('/usr/bin/swiftc', ['-parse-as-library', 'test/macos-linked-windows.swift', '-o', binary], {
      timeout: 90_000,
    })
    origin = await relay.start()
    async function launch(phase) {
      const { stdout } = await run(binary, [origin, identifier, phase], { timeout: 75_000 }).catch(
        (error) => {
          if (error.stdout) t.diagnostic(error.stdout.trim())
          throw error
        },
      )
      t.diagnostic(stdout.trim())
    }
    await launch('write')
    await relay.stop()
    assert.equal(await relay.start(), origin)
    await launch('read')
  },
)
