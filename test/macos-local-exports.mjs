import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac Save a copy retries from the keyboard and preserves both editors through restart',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(
      t,
      'local-exports',
      async (withStore) => {
        await withStore(async (launch) => {
          await launch('write')
          await launch('read')
        })
      },
      { offscreen: true },
    ),
)
