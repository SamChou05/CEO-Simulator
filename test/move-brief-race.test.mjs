import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

for (const stage of ['bind', 'observeCheckout']) {
  test(
    'a shared context change during ' + stage + ' releases the slot until the move is confirmed',
    async (t) => {
      const db = new Store(':memory:')
      t.after(() => db.close())
      db.saveCapacity(id(), 1, 1)
      const p = makeProject('Guide', '/fixture', 'main')
      p.paused = true
      p.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
      const old = {
        id: 'old',
        worker: 'A',
        turn: 'previous',
        cwd: p.cwd,
        status: stage === 'bind' ? 'failed' : 'interrupted',
        startedAt: 1,
        endedAt: 2,
      }
      const moveNote = {
        attempt: old.id,
        worker: 'B',
        atMove: { revision: 1, decisions: [] },
        previewMatched: true,
        holdForBrief: true,
      }
      p.tasks = [
        {
          id: 'guide',
          worker: 'B',
          title: 'Check guide',
          status: 'queued',
          deps: [],
          attempts: [old],
          moveNote,
        },
        { id: 'other', worker: 'C', title: 'Check index', status: 'queued', deps: [], attempts: [] },
      ]
      db.save(p)

      const starts = []
      const client = Object.assign(new EventEmitter(), {
        online: true,
        signedIn: true,
        async rpc(method, params) {
          if (method !== 'turn/start') return {}
          starts.push(params)
          return { turn: { id: id() } }
        },
      })
      const gate = Promise.withResolvers()
      let pending = false
      const pauseOnce = async (step) => {
        if (stage !== step || pending) return
        pending = true
        await gate.promise
      }
      const c = new Coordinator(db, client, undefined, {
        async observeCheckout() {
          await pauseOnce('observeCheckout')
          return { dirty: false, branch: 'main' }
        },
      })
      c.bind = () => pauseOnce('bind')
      const view = () => c.snapshot().projects[0]
      const act = async (type, args) => {
        const result = await c.action({ type, project: p.id, key: id(), ...args })
        await flush()
        return result
      }
      const message = await act('message', { to: 'B', kind: 'message', text: 'Check anchors', defer: true })
      await act('pause', { paused: false })
      assert.ok(pending)
      assert.equal(view().workers[1].run.task, 'guide')
      assert.equal(starts.length, 0)

      const guidance = 'Keep internal links relative'
      if (stage === 'bind')
        await act('brief', { expectedRevision: 1, goals: guidance, constraints: '', conventions: '' })
      else await act('note', { decision: true, text: guidance })
      gate.resolve()
      await flush()
      assert.deepEqual(
        starts.map((s) => s.threadId),
        ['C'],
      )
      const [live] = c.projects
      await c.finish(live, live.workers[2], { id: live.workers[2].run.turn, status: 'completed' })
      await flush()

      const held = view()
      const task = held.tasks[0]
      const worker = held.workers[1]
      const issue = 'move-brief:' + task.id
      assert.equal(task.status, 'waiting')
      assert.ok(!worker.run)
      assert.equal(c.snapshot().workspaceCapacity.occupied, 0)
      assert.equal(held.usage.workers[1].turns, 0)
      assert.ok(!held.usage.roots.some((r) => r.task === task.id))
      assert.equal(held.issues.filter((i) => i.id === issue && !i.closed).length, 1)
      const [saved] = db.load()
      assert.ok(!saved.issues.some((i) => i.id === issue))
      assert.deepEqual(saved.tasks[0].attempts, [old])
      assert.deepEqual(saved.tasks[0].moveNote, moveNote)
      assert.equal(saved.messages[0].state, 'sent')
      assert.equal(saved.messages[0].attempt, undefined)

      const brief = briefReceipt(held)
      assert.notDeepEqual(brief, moveNote.atMove)
      const confirmation = {
        key: id(),
        task: task.id,
        worker: task.worker,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOwner: worker.missionVersion,
        brief,
      }
      await act('confirmMoveBrief', confirmation)
      await act('confirmMoveBrief', confirmation)
      assert.deepEqual(
        starts.map((s) => s.threadId),
        ['C', 'B'],
      )
      assert.ok(JSON.stringify(starts[1]).includes(guidance))
      assert.equal(view().usage.workers[1].turns, 1)
      assert.ok(!view().issues.some((i) => i.id === issue))
      const [released] = db.load()
      const moved = released.tasks[0]
      assert.equal(moved.moveNote, undefined)
      assert.equal(moved.attempts.length, 2)
      const attempt = moved.attempts[1]
      assert.deepEqual(attempt.brief, brief)
      assert.deepEqual(attempt.moveNote, { ...moveNote, confirmedBrief: brief })
      assert.deepEqual(attempt.deferred, [message])
      assert.equal(released.messages[0].state, 'received')
      assert.equal(released.messages[0].attempt, attempt.id)
    },
  )
}
