import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac Continue working finds the saved report after a missing receipt and delayed history refresh',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(
      t,
      'routine',
      async (withStore) => {
        await withStore(async (launch) => {
          const write = await launch('write')
          assert.match(write, /Verified committed save with receipt and refresh still pending/)
          const read = await launch('read')
          assert.match(read, /Verified exact saved report without another save or recovery warning/)
        })
      },
      { offscreen: true },
    ),
)
