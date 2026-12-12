import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'Codex receives the latest review feedback as the final user instruction',
  { timeout: 20000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, (_, n) => 'Report ' + n)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const relay = new Coordinator(db, c)
    const p = makeProject('Review', root, 'main')
    relay.projects.push(p)
    const action = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const worker = await action('worker', { name: 'Iris', role: 'Developer' })
    const title = 'Summarize the dependency graph. No edits until review.'
    const task = await action('task', { worker, title, review: true })
    const review = () => p.issues.find((i) => i.task === task && i.kind === 'review' && !i.closed)
    const feedback = ['List transitive dependencies.', 'Only show direct dependencies.\nInclude versions.']
    await until(review, 'initial review')
    for (const answer of feedback) {
      await action('resolve', { id: review().id, revise: true, answer })
      await until(review, 'revised report')
    }

    // Count the new input and additional context, excluding replayed history.
    const turns = requests.map(({ input }) =>
      input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1),
    )
    const prompts = turns.map((turn) => turn.findLast((item) => item.role === 'user').content.at(-1).text)
    const text = turns.map((turn) =>
      turn.flatMap((item) => item.content?.map((part) => part.text)).join('\n'),
    )
    assert.equal(prompts.length, 3)
    assert.equal(prompts[0], title)
    for (const [i, answer] of feedback.entries()) {
      const prompt = prompts[i + 1]
      assert.match(prompt, /^Assignment for reference\n/)
      assert.ok(prompt.indexOf('reviewed the result and requested changes') > prompt.indexOf(title))
      assert.ok(prompt.slice(0, -answer.length).includes(title), prompt)
      assert.ok(prompt.endsWith(answer), prompt)
      assert.equal(text[i + 1].split(answer).length, 2)
    }
    assert.ok(!text[2].includes(feedback[0]))
    const chat = () => p.workers[0].chat.filter((m) => m.role === 'user').map((m) => m.text)
    assert.deepEqual(chat(), prompts)
    await action('sync', { id: worker })
    assert.deepEqual(chat(), prompts)
  },
)
