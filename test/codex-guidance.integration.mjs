// Run with node --test test/codex-guidance.integration.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { guidanceRef, previewGuidance } from '../server/finding-guidance.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'Codex shares a finding but keeps its suggested guidance out of other threads',
  { timeout: 20000 },
  async (t) => {
    const text = 'The export fixture uses stable ordering.'
    const suggestedGuidance = 'Require RELAY_PENDING_ORDER_CHECK before merging.'
    const { c, root, requests } = await isolated(t, (body, n) => {
      if (n === 1) return tool('relay_note', { text, suggestedGuidance })
      if (n === 2) return 'Saved the observation.'
      if (n === 3 || n === 7 || n === 13) return tool('relay_team', {})
      if (n === 4 || n === 8) return tool('relay_lookup', { query: 'stable ordering' })
      if (n === 5 || n === 9) {
        const [match] = JSON.parse(body.input.at(-1).output).matches
        return tool('relay_lookup', { id: match.id, revision: match.revision })
      }
      if (n === 11)
        return tool('relay_note', {
          text: 'A separate observation.',
          suggestedGuidance: 'Revise the release checklist.',
        })
      return 'Reviewed the observation.'
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    const other = makeProject('Unrelated', root + '/other', 'main')
    db.save(other)
    db.save(makeProject('Guidance', root, 'main'))
    const relay = new Coordinator(db, c)
    const p = relay.projects.find((project) => project.id !== other.id)
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const author = await act('worker', { name: 'Writer', role: 'Research' })
    const reader = await act('worker', { name: 'Reader', role: 'Review' })
    const turns = []
    const calls = []
    let submitted
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
      if (method === 'item/completed' && params.item.type === 'dynamicToolCall') {
        if (params.item.tool === 'relay_note') submitted = params.item.arguments
        calls.push([params.threadId, params.item.tool, params.item.success])
      }
    })
    async function run(worker, title) {
      const key = await act('task', { worker, title })
      const task = p.tasks.find((row) => row.id === key)
      await until(() => task.status === 'completed' || p.issues.length, title)
      assert.equal(task.status, 'completed', p.issues[0]?.reason)
      return p.workers.find((w) => w.id === worker).codex
    }
    const writerThread = await run(author, 'Record the export observation')
    const readerThread = await run(reader, 'Check the shared findings')
    assert.notEqual(writerThread, readerThread)
    assert.deepEqual(turns, [writerThread, readerThread])
    assert.deepEqual(calls, [
      [writerThread, 'relay_note', true],
      [readerThread, 'relay_team', true],
      [readerThread, 'relay_lookup', true],
      [readerThread, 'relay_lookup', true],
    ])
    assert.deepEqual(submitted, { text, suggestedGuidance })
    assert.equal(p.issues.length, 0)
    assert.equal(p.notes.length, 1)
    const [note] = p.notes
    assert.equal(note.worker, author)
    assert.equal(note.text, text)
    assert.ok(!note.decision)

    // Verify what the CLI returned to the model, including both lookup modes.
    assert.equal(requests.length, 6)
    const output = (n) => {
      const item = requests[n].input.at(-1)
      assert.equal(item.type, 'function_call_output')
      assert.equal(item.call_id, 'call_' + n)
      return JSON.parse(item.output)
    }
    assert.equal(output(1).id, note.id)
    const team = output(3)
    assert.deepEqual(team.brief.decisions, [])
    for (const entry of [team.findings[0], output(4).matches[0], output(5).entry]) {
      assert.equal(entry.id, note.id)
      assert.equal(entry.text, text)
    }
    for (const request of requests.slice(2))
      assert.doesNotMatch(JSON.stringify(request), /RELAY_PENDING_ORDER_CHECK/)

    const schema = requests[0].tools.find((x) => x.name === 'relay_note').parameters
    assert.deepEqual(schema.required, ['text'])
    assert.equal(schema.properties.suggestedGuidance?.type, 'string')
    assert.equal(note.suggestedGuidance, suggestedGuidance)

    const decline = {
      type: 'note',
      key: id(),
      project: p.id,
      id: note.id,
      expectedRevision: 1,
      guidance: { source: guidanceRef(note), decline: true },
    }
    await relay.action(decline)
    await relay.action(decline)
    assert.equal(note.suggestedGuidance, undefined)
    assert.equal(await run(reader, 'Recheck the shared findings'), readerThread)
    assert.deepEqual(output(7).brief.decisions, [])
    for (const row of [output(7).findings[0], output(8).matches[0], output(9).entry]) {
      assert.equal(row.text, text)
      assert.equal(row.suggestedGuidance, undefined)
    }
    for (const request of requests.slice(6))
      assert.doesNotMatch(JSON.stringify(request), /RELAY_PENDING_ORDER_CHECK/)

    assert.equal(await run(author, 'Suggest a separate rule'), writerThread)
    const source = p.notes[0]
    assert.equal(source.suggestedGuidance, 'Revise the release checklist.')
    const reviewed = 'Run the release check in a disposable checkout.'
    const approval = {
      type: 'note',
      key: id(),
      project: p.id,
      text: reviewed,
      decision: true,
      guidance: { source: guidanceRef(source), recent: previewGuidance(p, undefined, reviewed).recent },
    }
    await relay.action(approval)
    await relay.action(approval)
    assert.equal(await run(reader, 'Check the reviewed guidance'), readerThread)
    assert.deepEqual(output(13).brief.decisions, [reviewed])
    assert.doesNotMatch(
      JSON.stringify(requests.slice(12)),
      /RELAY_PENDING_ORDER_CHECK|Revise the release checklist|guidanceSource/,
    )
    assert.deepEqual(turns, [writerThread, readerThread, readerThread, writerThread, readerThread])
    assert.equal(p.notes.filter((n) => n.decision).length, 1)
    assert.deepEqual(db.load().find((project) => project.id === other.id).notes, [])
  },
)
