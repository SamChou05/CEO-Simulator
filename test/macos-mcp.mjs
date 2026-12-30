import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

// Only run on explicit request. This contacts public Microsoft Learn via
// the real Relay child. No provider or personal workspace is involved.
test(
  'Mac reads public documentation over MCP and requires reconnect after restart',
  { skip: process.platform !== 'darwin' || !process.argv.includes('--live') },
  async (t) => {
    await restartFixture(
      t,
      'mcp',
      (withStore) =>
        withStore(async (launch) => {
          assert.match(await launch('write'), /Verified public search result/)
          assert.match(await launch('read'), /Verified no grants or results after restart/)
        }),
      { offscreen: true },
    )
  },
)
