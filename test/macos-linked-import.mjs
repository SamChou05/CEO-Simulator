import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac keyboard paging keeps long CSV headings and their mappings together through import',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    await restartFixture(t, 'linked-import', (withStore) => withStore((launch) => launch('write')), {
      offscreen: true,
    })
  },
)
