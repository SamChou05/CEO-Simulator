import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

export async function missionFixture(t, turnLimit = 0) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Release', temporaryRepository(t), 'main')
  seed.workers = ['captain', 'web', 'api'].map((id, skin) => ({
    id,
    name: skin ? 'QA' : 'Captain',
    role: 'Engineer',
    skin,
    chat: [],
    lead: !skin,
  }))
  db.save(seed)
  const starts = [],
    steers = [],
    answers = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer(key, result) {
      answers.push({ key, result })
    },
    async rpc(method, params) {
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
      if (method === 'turn/start') {
        starts.push(params)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') {
        steers.push(params)
        return { turnId: params.expectedTurnId }
      }
      return {}
    },
  })
  const boot = () =>
    new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
  const c = boot()
  const [p] = c.projects
  const view = () => c.snapshot().projects[0]
  async function act(type, fields) {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  async function finish(worker, text) {
    const { codex, run } = p.workers.find((w) => w.id === worker)
    client.emit('event', {
      method: 'item/completed',
      params: {
        threadId: codex,
        turnId: run.turn,
        item: { type: 'agentMessage', id: id(), phase: 'final_answer', text },
      },
    })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: codex, turn: { id: run.turn, status: 'completed' } },
    })
    await flush()
  }
  await act('launchMission', {
    missionId: 'ship',
    goal: 'Release',
    turnLimit,
    steps: [{ id: 'plan', worker: 'captain', title: 'Inspect private release plan', deps: [] }],
  })
  await finish('captain', 'Private stage result')
  const stage = p.missions[0].steps[0].task
  function ask(to = 'api') {
    return {
      key: id(),
      kind: 'missionQuestion',
      mission: 'ship',
      stage,
      to,
      expectedOwner: view().workers.find((w) => w.id === to)?.missionVersion,
      text: 'Are the tests passing?',
    }
  }
  return { c, p, view, act, finish, starts, steers, ask, boot, answers }
}
