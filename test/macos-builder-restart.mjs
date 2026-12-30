import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac Close builder receives a center click over a long editor and a resumed local preview',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(
      t,
      'builder',
      async (withStore) => {
        await withStore(async (launch) => {
          await launch('write')
          await launch('read')
        })
      },
      { offscreen: true },
    ),
)
