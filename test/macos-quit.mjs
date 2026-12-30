import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)

test(
  'AppKit waits for Relay draft saves in its quit loop and reports failed saves',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const relay = relayServer('mac-quit', { built: true })
    t.after(() => relay.cleanup())
    const binary = join(relay.home, 'quit-smoke')
    await run(
      '/usr/bin/swiftc',
      ['-parse-as-library', 'desktop/Quit.swift', 'test/macos-quit.swift', '-o', binary],
      {
        timeout: 90_000,
      },
    )
    const origin = await relay.start()
    const { stdout } = await run(binary, [origin], { timeout: 50_000 }).catch((error) => {
      if (error.stdout) t.diagnostic(error.stdout.trim())
      throw error
    })
    t.diagnostic(stdout.trim())
  },
)
