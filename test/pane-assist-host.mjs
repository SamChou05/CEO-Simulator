import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { isolated } from './helpers/codex-loopback.mjs'
import { paneWalkthrough } from './helpers/pane-walkthrough.mjs'

function payload(request) {
  return JSON.parse(request.input.findLast((row) => row.role === 'user').content[0].text)
}

test('pane review sends only selected documents through the CLI and undoes approved edits and layout', async (t) => {
  const { root, requests, c } = await isolated(t, (request) => {
    const { panes, splits } = payload(request)
    const counts = panes.map(({ text }) => Number(text.match(/\d+/)[0]))
    return JSON.stringify({
      answer: 'There are ' + (counts[0] + counts[1]) + ' crates.',
      citations: panes.map(({ tab, revision, text }) => ({ tab, revision, quote: text })),
      edits: panes.map(({ tab, revision, text }, i) => ({
        tab,
        revision,
        after: text.replace(/\d+/, String(counts[i] + 3)),
      })),
      commands: [{ type: 'resize', split: splits[0].split, ratio: 0.6 }],
    })
  })
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  const preview = await paneWalkthrough({ offlineHome: root })
  assert.equal(requests.length, 2)
  assert.deepEqual(payload(requests[0]), preview)
  assert.deepEqual(
    payload(requests[1]).panes.map((s) => s.text),
    preview.panes.map((s) => s.text),
  )
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
})
