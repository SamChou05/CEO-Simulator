import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'

const inspect = (p, environment) =>
  missionStalls(p, p.missions[0], [], { offline: () => false, ...environment })

test('a steered question with no answer remains one existing action through restart and clears on reply', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Release', '/fixture', 'main')
  project.workers = ['Build', 'QA', 'Deploy'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  let c, p
  async function restart() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      rpc: async (method, args) => {
        if (method !== 'turn/start') return {}
        starts.push(args.threadId)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  const act = async (type, args) => {
    await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
  }
  const read = () => inspect(c.snapshot().projects[0])
  await restart()
  await act('launchMission', {
    missionId: 'ship',
    goal: 'Ship',
    steps: [
      { id: 'build', title: 'Build release', worker: 'Build', deps: [] },
      { id: 'test', title: 'Test release', worker: 'QA', deps: [] },
      { id: 'deploy', title: 'Ship release', worker: 'Deploy', deps: ['build', 'test'] },
    ],
  })
  const [asker, peer] = p.workers
  c.agent(p, asker, 'relay_send', { kind: 'question', to: 'QA', text: 'Which version?' })
  await flush()
  assert.equal(p.messages[0].state, 'received')
  await c.finish(p, asker, { id: asker.run.turn, status: 'completed' })
  await flush()
  assert.equal(read().stalled, undefined)
  await c.finish(p, peer, { id: peer.run.turn, status: 'completed' })
  await flush()
  const issue = p.issues.find((i) => i.peerQuestion)
  assert.ok(issue)
  const history = db.history(p)
  for (let i = 0; i < 3; i++) {
    if (i) await restart()
    assert.deepEqual(starts, ['Build', 'QA'])
    const summary = read()
    assert.equal(summary.breakdown, 'Stalled handoff')
    assert.equal(summary.items.length, 1)
    assert.deepEqual(summary.items[0].panel, { kind: 'issue', id: issue.id })
    assert.deepEqual(summary.items[0].stages, [1, 3])
    assert.equal(summary.stalled.get(issue.id).id, issue.message)
    assert.deepEqual(read().items, summary.items)
    assert.deepEqual(db.history(p), history)
    assert.equal(p.issues.filter((i) => !i.closed).length, 1)
  }
  await act('resolve', { id: issue.id, answer: 'Use version two.' })
  assert.equal(read().stalled, undefined)
  assert.deepEqual(read().items, [])
  assert.deepEqual(starts, ['Build', 'QA', 'Build'])
})

function fixture() {
  const tasks = ['build', 'unit', 'lint', 'ship'].map((id, i) => ({
    id,
    worker: id,
    title: id,
    status: 'waiting',
    deps: i === 0 ? [] : i === 3 ? ['unit', 'lint'] : ['build'],
    peer: i === 0,
    at: 1,
  }))
  const workers = [...tasks.map((t) => t.worker), 'QA'].map((id) => ({ id, name: id, chat: [] }))
  const question = {
    id: 'ask',
    kind: 'question',
    task: 'build',
    from: 'build',
    to: 'QA',
    state: 'received',
    attempt: 'receipt',
    text: 'Which version?',
    at: 2,
  }
  const issue = {
    id: 'answer',
    kind: 'question',
    message: 'ask',
    worker: 'build',
    task: 'build',
    peerQuestion: true,
    title: question.text,
    at: 3,
  }
  return {
    id: 'p',
    name: 'Release',
    workers,
    tasks,
    messages: [question],
    issues: [issue],
    missions: [
      { id: 'run', goal: 'Ship release', at: 1, steps: tasks.map((t) => ({ id: t.id, task: t.id })) },
    ],
  }
}

test('one action per question through a diamond, even when the asker is a delegated prerequisite', () => {
  const p = fixture()
  const read = () => inspect(p)
  const before = structuredClone(p)
  assert.equal(read().breakdown, 'Stalled handoff')
  assert.deepEqual(
    read().items.map((i) => i.stages),
    [[1, 2, 3, 4]],
  )
  assert.deepEqual(p, before)
  assert.equal(
    missionStalls(p, p.missions[0]).stalled,
    undefined,
    'historical comparisons have no queue snapshot',
  )
  p.workers[0].name = 'QA'
  assert.equal(read().items[0].owner, 'QA (build)')
  assert.match(read().items[0].title, /Received by QA \(QA\)/)
  const child = { ...p.tasks[0], id: 'child', parent: 'build' }
  p.tasks.push(child)
  p.tasks[0].peer = false
  p.messages[0].task = p.issues[0].task = child.id
  assert.equal(read().stalled.size, 1)
  p.messages.push({ ...p.messages[0], id: 'second' })
  assert.equal(read().stalled, undefined, 'another question has no completed delivery yet')
  p.issues.push({ ...p.issues[0], id: 'another', message: 'second' })
  assert.deepEqual(
    read().items.map((i) => i.panel.id),
    ['another', 'answer'],
  )
  assert.equal(read().stalled.size, 2)
})

test('normal queueing, running work, approvals, checks, effort and limits are not stalled handoffs', () => {
  const cases = {
    demo: (p) => (p.demo = true),
    pause: (p) => (p.paused = true),
    stale: (p) => (p.activityStale = true),
    storage: (p) => (p.storageHold = { id: 'hold' }),
    'recipient pause': (p) => (p.workers.at(-1).queuePaused = true),
    'owner pause': (p) => (p.workers[0].queuePaused = true),
    'recipient working': (p) => (p.workers.at(-1).run = { key: 'receipt' }),
    verifying: (p) => (p.workers[0].run = { checking: true, task: 'build' }),
    'other runnable stage': (p) => (p.tasks[2].status = 'queued'),
    'independent wait': (p) => (p.tasks[2].deps = []),
    'active delegate': (p) =>
      p.tasks.push({ ...p.tasks[0], id: 'child', parent: 'build', status: 'working' }),
    'external runnable': (p) => {
      p.tasks.push({ ...p.tasks[0], id: 'external', status: 'queued' })
      p.tasks[1].deps.push('external')
    },
    effort: (p) => (p.workers[0].effortHold = 'Unsupported'),
    check: (p) => (p.tasks[0].requireCheck = true),
    'check running': (p) => (p.tasks[0].checkRuns = [{ status: 'running' }]),
    'project full': (p) => (p.usage = { limits: { concurrent: 1 }, workers: [{ active: true }] }),
    capacity: (p) => (p.usage = { waits: [{ kind: 'capacity', worker: 'QA' }] }),
    budget: (p) => (p.usage = { waits: [{ kind: 'mission', worker: 'QA', message: 'ask' }] }),
    review: (p) => p.issues.push({ id: 'review', worker: 'QA', kind: 'review' }),
    permission: (p) =>
      p.issues.push({ id: 'approval', worker: 'QA', kind: 'permission', deliveries: ['ask'] }),
    'duplicate receipt': (p) => p.messages.push({ ...p.messages[0] }),
    'duplicate request': (p) => p.issues.push({ ...p.issues[0], id: 'extra' }),
    'missing receipt': (p) => delete p.messages[0].attempt,
    'wrong sender': (p) => (p.messages[0].from = 'ship'),
    'not waiting on peer': (p) => (p.tasks[0].peer = false),
    failed: (p) => (p.messages[0].failed = true),
    retry: (p) => (p.messages[0].state = 'sent'),
    dismissed: (p) => (p.messages[0].dismissed = true),
    answered: (p) => (p.messages[0].state = 'acted'),
    'reply in snapshot': (p) => p.messages.push({ id: 'reply', replyTo: 'ask' }),
    'already closed': (p) => (p.issues[0].closed = 'Answered'),
    'developer question': (p) => {
      delete p.messages[0].from
      p.messages[0].missionQuestion = 'run'
    },
    handoff: (p) => (p.messages[0].kind = 'handoff'),
  }
  for (const [label, change] of Object.entries(cases)) {
    const p = fixture()
    change(p)
    assert.equal(inspect(p).stalled, undefined, label)
  }
  assert.equal(inspect(fixture(), { capacity: { limit: 2, occupied: 2 } }).stalled, undefined)
  assert.equal(inspect(fixture(), { offline: (w) => w.id === 'QA' }).stalled, undefined)
  const p = fixture()
  p.issues = [{ id: 'approval', worker: 'QA', kind: 'permission', deliveries: ['ask'] }]
  assert.deepEqual(
    inspect(p).items.map((i) => i.panel),
    [{ kind: 'issue', id: 'approval' }],
  )
})

test('mobile mission progress reuses one Inbox route and drops it as soon as the reply arrives', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission progress checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('.modal'))
      window.events=[]
      const log = event => window.events.push(event)
      window.render=([p,snapshot])=>flushSync(()=>root.render(
        <Missions p={p} panel={{kind:'missions'}} snapshot={{projects:[p],online:true,signedIn:true,...snapshot}}
          act={log} open={log} close={()=>log('close')}/>
      ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const p = fixture()
  const refresh = (snapshot = {}) => page.evaluate((args) => window.render(args), [p, snapshot])
  const toggle = page.getByRole('button', { name: 'Review blockers (1)' })
  const region = page.getByRole('region', { name: 'Mission blockers' })
  await refresh({ workspaceCapacity: { limit: 1, occupied: 1 } })
  assert.doesNotMatch(await toggle.innerText(), /Stalled handoff/)
  await refresh()
  await refresh()
  assert.match(await toggle.innerText(), /Stalled handoff/)
  await toggle.press('Enter')
  await refresh()
  assert.equal(await region.getByRole('button').count(), 1)
  assert.equal(await page.getByRole('button', { name: 'Review question' }).count(), 0)
  const review = region.getByRole('button', { name: /Review unanswered question/ })
  assert.match(await review.innerText(), /QA.*No linked reply/)
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await review.press('Enter')
  p.messages[0].state = 'acted'
  p.issues[0].closed = 'Use v2'
  await refresh()
  assert.equal(await toggle.count(), 0)
  assert.equal(await review.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'issue', id: 'answer' }])
  assert.deepEqual(errors, [])
})
