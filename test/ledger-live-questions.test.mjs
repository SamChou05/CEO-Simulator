import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { heldByStop } from '../server/stop.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

for (const stopping of [true, false]) {
  const state = stopping ? 'pending stop' : 'cancelled'
  for (const outcome of ['resolved', 'restart', 'rejected']) {
    test('question preserves the unrelated task budget (' + state + ', bind ' + outcome + ')', async (t) => {
      const db = new Store(':memory:')
      t.after(() => db.close())
      const seed = makeProject('Questions', '/fixture', 'main')
      seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
      db.save(seed)
      const starts = []
      const interrupts = []
      const boot = () => {
        const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
        client.rpc = async (method, args) => {
          if (method === 'turn/interrupt') interrupts.push(args.threadId)
          if (method !== 'turn/start') return {}
          starts.push(args.threadId)
          return { turn: { id: id() } }
        }
        const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
        c.bind = async () => {}
        client.emit('ready')
        return c
      }
      const c = boot()
      const [p] = c.projects
      const [a, b] = p.workers
      const act = async (type, fields) => {
        const result = await c.action({ type, project: p.id, key: id(), ...fields })
        await flush()
        return result
      }
      await act('usageLimits', { concurrent: stopping ? 2 : 1, turns: 1, peer: 1 })
      const own = await act('task', { worker: 'B', title: 'Independent assignment' })
      await act('interrupt', { id: own, worker: 'B' })
      await c.finish(p, b, { id: b.run.turn, status: 'interrupted' })

      const source = await act('task', { worker: 'A', title: 'Ask B' })
      const { message } = c.agent(p, a, 'relay_send', { kind: 'question', to: 'B', text: 'Ready?' })
      if (!stopping) await c.finish(p, a, { id: a.run.turn, status: 'completed' })
      const root = 'task:' + source
      assert.equal(c.snapshot().projects[0].usage.waits[0].root, root)
      const bind = Promise.withResolvers()
      c.bind = () => bind.promise
      const renew = { root, total: 1, key: id() }
      await act('usageRenew', renew)
      await act('usageRenew', renew)
      assert.equal(b.run.delivery, message)
      assert.ok(b.run.reservingQuestion && !b.run.turn)
      await act('resume', { id: own })
      await act('cancel', { id: source })
      // The interrupt RPC returned successfully, but the provider has not
      // sent a terminal event for A when its stop is pending.
      assert.deepEqual(interrupts, stopping ? ['B', 'A'] : ['B'])
      assert.ok(stopping ? heldByStop(p, p.messages[0]) : p.messages[0].dismissed)

      // All three paths stop before the question can be submitted.
      if (outcome === 'resolved') bind.resolve()
      if (outcome === 'rejected') bind.reject(new Error('Thread unavailable'))
      await flush()
      const recovered = boot()
      await flush()
      const view = structuredClone(recovered.snapshot().projects[0])
      assert.deepEqual(starts, ['B', 'A'])
      assert.equal(view.usage.roots.find((r) => r.root === root).total, 1)
      const resolve = async (issue, answer) => {
        await recovered.action({ type: 'resolve', project: p.id, key: id(), id: issue.id, answer })
        await flush()
      }
      const stop = view.issues.find((i) => i.worker === 'A' && !i.closed && i.stop)
      if (stopping) await resolve(stop, 'Dismiss')
      // Exercising a leftover recipient review must never resurrect a
      // question that the sender's dismissal should have retired.
      const stale = recovered.projects[0].issues.find((i) => !i.closed && i.message === message)
      if (stale) await resolve(stale, 'Resume')
      const [saved] = db.load()
      const question = saved.messages.find((m) => m.id === message)
      assert.deepEqual(
        { starts, state: question.state, total: saved.usage.roots[root].total },
        { starts: ['B', 'A'], state: 'sent', total: 1 },
      )
      assert.ok(question.dismissed)
      if (stopping) assert.deepEqual(stop.stop.questions, [message])
      assert.deepEqual(
        view.usage.waits.map((w) => [w.worker, w.kind, w.task]),
        [['B', 'turns', own]],
      )
      assert.ok(!view.issues.some((i) => !i.closed && i.message === message))
    })
  }
}
