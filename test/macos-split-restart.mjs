import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac keyboard splits keep the next keystroke and the moved chat survives restart and named restore',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(
      t,
      'split',
      (withStore) =>
        withStore(async (launch) => {
          const first = await launch('write')
          const tab = first.match(/Moved tab ([a-f0-9-]{36})/)?.[1]
          assert.ok(tab)
          const second = await launch('read', tab)
          assert.match(second, /Verified neighboring drafts after restoring the arrangement/)
        }),
      { offscreen: true },
    ),
)
