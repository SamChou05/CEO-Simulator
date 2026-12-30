import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac keeps reviewed changes separate across projects, layout edits and restarts',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    await restartFixture(
      t,
      'pane-undo',
      (withStore) =>
        withStore(async (launch) => {
          await launch('write')
          await launch('read')
          await launch('recovered')
        }),
      { offscreen: true },
    )
  },
)
