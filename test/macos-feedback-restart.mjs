import assert from 'node:assert/strict'
import test from 'node:test'
import { restartFixture } from './helpers/mac-restart.mjs'

test(
  'Mac quit preserves the last Request changes edit for explicit recovery on the same simulated review and its later receipt',
  { skip: process.platform !== 'darwin' },
  (t) =>
    restartFixture(t, 'feedback', async (withStore) => {
      await withStore(async (launch) => {
        const first = await launch('write')
        assert.match(
          first,
          /Final feedback edit blocked immediate quit.*Native quit cleared after the feedback write/s,
        )
        const second = await launch('read')
        assert.match(second, /Verified one empty editor and one Restore feedback button/)
        assert.match(second, /Verified the exact last edit without sending or approving/)
        // Simulate a second reviewer accepting the result while the Mac was closed.
        const third = await launch('read', 'resolved')
        assert.match(third, /Verified closed review offers a private copy without prefilled feedback/)
        assert.match(third, /Verified exact read-only feedback without an available decision/)
        assert.match(third, /Verified dismissed feedback removed from storage/)
        const processes = (log) => {
          const pids = log.match(/Relay PID (\d+), WebContent PID (\d+)/)
          assert.ok(pids)
          return pids.slice(1)
        }
        const [app, web] = processes(first)
        const [newApp, newWeb] = processes(second)
        assert.notEqual(app, newApp)
        assert.notEqual(web, newWeb)
      })
    }),
)
