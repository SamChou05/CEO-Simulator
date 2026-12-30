import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac Relay quits with an edited detached document open and recovers it and both unsent chats after relaunch',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(t, 'pane', async (withStore) => {
      await withStore(async (launch) => {
        const first = await launch('write')
        const route = first.match(/Quitting with detached (#pane\/today\/[\da-f-]{36})/)?.[1]
        assert.ok(route)
        // Only pass the tab's identity across the process boundary, never its edits.
        const second = await launch('read', route)
        assert.match(second, /Verified both unsent chats and the edited document/)
        const third = await launch('recovered', route)
        assert.match(third, /Verified recovered draft and independent popout after another quit/)
      })
    }),
)
