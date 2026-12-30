import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac keyboard paging keeps the selected citation in its own same-named document',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    await restartFixture(t, 'pane-citations', (withStore) => withStore((launch) => launch('write')), {
      offscreen: true,
    })
  },
)
