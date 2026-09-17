import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../../server/coordinator.mjs'
import { makeProject, Store, id } from '../../server/store.mjs'
import { temporaryRepository } from '../temporary-repository.mjs'
import { workspaceBundle } from './workspace-bundle.mjs'

// Same reviewer name, issue ID, assignment ID and worker IDs in each repo.
// The newest review is the only one with downstream work.
function project(t, name, result, age) {
  const p = makeProject(name, temporaryRepository(t), 'main')
  p.id = name.toLowerCase()
  const at = Date.now() - age
  const api = name === 'API'
  const workers = api ? ['Ari', 'Mira', 'Jules', 'Kit'] : ['Ari', 'Mira', 'Jules']
  p.workers = workers.map((name, skin) => ({
    id: ['owner', 'builder', 'tester', 'docs'][skin],
    name,
    skin,
    chat: [],
    role: p.name + ' ' + ['reviewer', 'developer', 'tester', 'writer'][skin],
  }))
  const task = (id, worker, title, deps = []) => ({
    id,
    worker,
    title,
    deps,
    at,
    context: '',
    expected: 'Report findings',
    status: deps.length ? 'waiting' : 'queued',
  })
  const title = ['Review', name, 'session contract'].join(' ')
  const attempt = {
    id: p.id + '-submission',
    worker: 'owner',
    status: 'completed',
    cwd: p.cwd,
    startedAt: at - 5000,
    endedAt: at,
    turn: id(),
  }
  p.tasks.push({
    ...task('contract', 'owner', title),
    review: true,
    status: 'blocked',
    result,
    attempts: [attempt],
  })
  p.issues.push({
    id: 'gate',
    kind: 'review',
    worker: 'owner',
    task: 'contract',
    title,
    at,
    result,
    turn: attempt.turn,
  })
  if (api)
    p.tasks.push(
      task('implement', 'builder', 'Implement expiry checks', ['contract']),
      task('verify', 'tester', 'Test expired sessions', ['implement']),
      task('publish', 'docs', 'Document expiry policy', ['implement']),
    )
  for (const w of p.workers.slice(api ? 2 : 1))
    p.tasks.push(task('active-' + w.id, w.id, name + ' · Audit ' + w.role + ' handoffs'))
  return p
}

export async function workspace(t, page, period) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(project(t, 'Web', 'Client session states documented.', 90000))
  db.save(project(t, 'QA', 'Regression matrix ready.', 60000))
  db.save(project(t, 'API', 'Expire sessions after fifteen minutes of inactivity.', 30000))
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const relay = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  client.emit('ready')
  await flush()
  const projects = relay.projects
  const agents = Object.fromEntries(projects.map((p) => [p.name, p.workers.length]))
  assert.deepEqual(agents, { API: 4, Web: 3, QA: 3 })
  const streams = projects.flatMap((p) => p.workers.filter((w) => w.run?.turn))
  assert.equal(streams.length, 6)
  assert.equal(starts.length, streams.length)
  const api = projects.find((p) => p.id === 'api')
  const actions = []
  const errors = []
  const bundle = await workspaceBundle({ fonts: true, production: true })
  let sequence = 0
  const cursor = () => 'baseline:' + ++sequence
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === 'https://relay.invalid') {
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="root"></div>',
        })
      if (url.pathname === '/relay.svg') return route.fulfill({ status: 204 })
      if (url.pathname === '/api/state')
        return route.fulfill({ json: relay.snapshot(), headers: { 'X-Relay-Snapshot': cursor() } })
      if (url.pathname === '/api/action') {
        const a = request.postDataJSON()
        actions.push(a)
        if (
          a.type === 'history' ||
          (a.type === 'resolve' &&
            a.project === api.id &&
            a.id === 'gate' &&
            a.answer === 'Accept result' &&
            !a.revise)
        ) {
          try {
            const result = await relay.action(a)
            return route.fulfill({ json: { result } })
          } catch (e) {
            errors.push(e.message)
            return route.fulfill({ status: 409, json: { error: e.message } })
          }
        }
        errors.push('Unexpected action ' + a.type + ' for ' + a.project)
      }
    }
    errors.push(request.url())
    await route.abort()
  })
  // Real, changing coordinator snapshots. Bound the stream to one in flight
  // and measure delivery cadence instead of assuming the requested rate.
  await page.exposeFunction('nextFrameData', () => {
    const w = streams[sequence % streams.length]
    client.emit('event', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: w.codex,
        turnId: w.run.turn,
        itemId: 'reply-' + w.run.turn,
        delta: 'Checking step ' + sequence + '. ',
      },
    })
    return { lastEventId: cursor(), data: JSON.stringify(relay.snapshot()) }
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((period) => {
    localStorage.setItem('relay:project', 'web')
    window.framesReceived = 0
    window.EventSource = class {
      set onmessage(handler) {
        let pending = false
        const send = async () => {
          if (pending) return
          pending = true
          const event = await window.nextFrameData()
          handler(event)
          window.framesReceived++
          pending = false
        }
        this.timer = setInterval(send, period)
        send()
      }
      close() {
        clearInterval(this.timer)
      }
    }
  }, period)
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  await page.getByRole('heading', { name: 'Web', exact: true, level: 1 }).waitFor()
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  return { api, agents, streams, starts, projects, actions, errors }
}
