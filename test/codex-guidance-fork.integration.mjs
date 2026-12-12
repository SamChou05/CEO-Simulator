import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'Codex forks before a proposal preserve the shared finding and exclude private tool arguments',
  { timeout: 20000 },
  async (t) => {
    const marker = 'PRIVATE_RULE_842',
      text = 'Payment fixture uses sandbox'
    const { c, root, requests } = await isolated(
      t,
      (_, i) =>
        [
          'First.',
          tool('relay_note', { text, suggestedGuidance: marker }),
          'Saved.',
          tool('relay_team', {}),
          tool('relay_lookup', { query: 'Payment fixture' }),
          'Reviewed.',
        ][i - 1],
    )
    const db = new Store(':memory:')
    t.after(() => db.close())
    const p = makeProject('Test', root, 'main')
    const relay = new Coordinator(db, c)
    relay.projects.push(p)
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const fork = await act('worker', { name: 'Author', role: 'Tester' })
    const assign = async (worker, title) => {
      const task = await act('task', { worker, title })
      await until(() => p.tasks.find((a) => a.id === task)?.status === 'completed', title)
    }
    await assign(fork, 'Before')
    await assign(fork, 'Propose')
    const make = (forkPoint) => act('worker', { name: 'Reader', role: 'Tester', fork, forkPoint })
    const point = (reply) => ({
      item: reply.id,
      digest: createHash('sha256').update(JSON.stringify(reply.text)).digest('hex'),
    })
    const [early, late] = (await c.history(p.workers[0].codex)).map((turn) => point(turn.items.at(-1)))
    await assert.rejects(make(), /private guidance/)
    await assert.rejects(make(late), /private guidance/)
    assert.equal(p.workers.length, 1)
    const reader = await make(early)
    await assign(reader, 'Review')
    assert.equal(requests.length, 6)
    assert.equal(p.notes.length, 1)
    assert.equal(p.notes[0].suggestedGuidance, marker)
    assert.deepEqual(p.issues, [])
    const note = requests[1].tools.find((t) => t.name === 'relay_note')
    assert.match(note.parameters.properties.suggestedGuidance.description, /2000/)
    assert.ok(!JSON.stringify(requests.slice(3)).includes(marker))
    assert.equal(JSON.parse(requests[4].input.at(-1).output).findings[0].text, text)
    assert.equal(JSON.parse(requests[5].input.at(-1).output).matches[0].text, text)
  },
)
