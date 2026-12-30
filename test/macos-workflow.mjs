import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { relayServer } from './helpers/relay-server.mjs'

const run = promisify(execFile)
test(
  'the workflow builder and generated components run in offscreen macOS WebKit',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const relay = relayServer('mac-workflow', { built: true })
    t.after(() => relay.cleanup())
    const binary = join(relay.home, 'workflow-smoke')
    await run('/usr/bin/swiftc', ['-parse-as-library', 'test/macos-workflow.swift', '-o', binary], {
      timeout: 90_000,
    })
    const origin = await relay.start()
    const { stdout } = await run(binary, [origin], { timeout: 75_000 }).catch((error) => {
      if (error.stdout) t.diagnostic(error.stdout)
      throw error
    })
    t.diagnostic(stdout)
  },
)
