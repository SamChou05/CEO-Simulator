import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac pane recall across restarts shows only approved wording and honors revocation',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    await restartFixture(
      t,
      'pane-memory',
      (withStore) =>
        withStore(async (launch) => {
          assert.match(await launch('write'), /Verified approved personal copy/)
          assert.match(await launch('read'), /Verified only approved wording in the pane preview/)
          assert.match(await launch('recovered'), /Verified revoked copy is unavailable after restart/)
        }),
      { offscreen: true },
    )
  },
)
