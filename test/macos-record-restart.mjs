import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac recovers the exact final linked record edit at normal quit and abrupt exit after a strict commit',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(t, 'record', async (withStore) => {
      for (const phase of ['write', 'abrupt']) {
        await withStore(async (launch) => {
          const write = await launch(phase)
          const read = await launch('read')
          assert.match(read, /Verified the exact final record draft/)
          assert.match(write, /Final edit blocked immediate quit/)
        })
      }
    }),
)
