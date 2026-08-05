import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Terminals } from '../server/terminal/sessions.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const start = { type: 'start', cols: 90, rows: 32 }

function fixture(t, isolated = false) {
  const cwd = temporaryRepository(t)
  const worker = { id: 'worker' }
  if (isolated) {
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=fixture@example.org', ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
      })
    worker.cwd = join(cwd, 'linked')
    git('commit', '--allow-empty', '-qm', 'fixture')
    git('worktree', 'add', '-q', '-b', 'codex/linked', worker.cwd)
  }
  const project = { id: 'project', cwd, workers: [worker] }
  const events = [],
    launches = [],
    inputs = []
  let output
  const service = new Terminals(
    () => [project, { id: 'other', cwd, workers: [] }],
    (_, action) => {
      launches.push(action?.launch)
      return {
        onData(fn) {
          output = fn
        },
        onExit(fn) {
          this.exit = fn
        },
        kill() {
          this.exit({ exitCode: 1 })
        },
        write(data) {
          inputs.push(data)
        },
      }
    },
  )
  t.after(() => service.close())
  const client = service.connect(project.id, worker.id, (event) => events.push(event))
  return { cwd, worker, events, launches, inputs, client, service, project, emit: (data) => output(data) }
}

test('an archived worker loses access through an already attached terminal', async (t) => {
  const { events, worker, inputs, client, emit } = fixture(t)
  await client.handle(start)
  const id = events[0].id
  emit('before')
  worker.archived = true
  emit('after')
  assert.deepEqual(
    events.filter((e) => e.type === 'data').map((e) => e.data),
    ['before'],
  )
  assert.match(events.at(-1).message, /active agent/)
  await assert.rejects(client.handle({ type: 'input', id, data: 'who' }), /active agent/)
  assert.deepEqual(inputs, [])
  await assert.rejects(client.handle({ type: 'attach', id }), /active agent/)
})

test('a terminal cannot follow its worker to a different checkout', async (t) => {
  const { events, worker, inputs, client } = fixture(t)
  await client.handle(start)
  const id = events[0].id
  worker.cwd = temporaryRepository(t)
  await assert.rejects(client.handle({ type: 'input', id, data: 'who' }), /Checkout changed/)
  await assert.rejects(client.handle({ type: 'attach', id }), /Checkout changed/)
  assert.deepEqual(inputs, [])
})

test('a branch switch requires reviewing an unchanged action again', async (t) => {
  const { cwd, events, launches, client } = fixture(t)
  writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { sample: 'echo sample' } }))
  const review = async () => {
    await client.handle({ type: 'refresh' })
    return events.findLast((packet) => packet.type === 'catalog').actions[0].fingerprint
  }
  const fingerprint = await review()
  writeFileSync(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/new-branch\n')
  await assert.rejects(client.handle({ ...start, fingerprint }), /changed/)
  assert.deepEqual(launches, [])
  await client.handle({ ...start, fingerprint: await review() })
  assert.deepEqual(launches, ['echo sample'])
})

test('terminal sessions keep the reviewed launch purpose local to their checkout', async (t) => {
  const { client, events, service, project, worker, emit } = fixture(t, true)
  const shared = []
  service.connect(project.id, '', (event) => shared.push(event))
  const command = 'npm run dev'
  writeFileSync(join(worker.cwd, 'package.json'), JSON.stringify({ scripts: { dev: 'private-command' } }))
  async function review(dev) {
    writeFileSync(join(worker.cwd, 'relay.json'), JSON.stringify({ version: 1, actions: { dev } }))
    await client.handle({ type: 'refresh' })
    const catalog = events.findLast((packet) => packet.type === 'catalog')
    assert.equal(catalog.root, project.cwd)
    assert.equal(catalog.cwd, worker.cwd)
    return catalog.actions
  }

  // Identical names and launch strings. Neither a catalog edit nor a client
  // claiming a different purpose can reclassify an existing session.
  const [development] = await review({ command, purpose: 'dev' })
  await client.handle({ ...start, fingerprint: development.fingerprint, purpose: 'check' })
  emit('private-output')
  const [check] = await review({ command, purpose: 'check' })
  await client.handle({ ...start, fingerprint: check.fingerprint, purpose: 'dev' })
  const [legacy, npm] = await review(command)
  for (const { fingerprint } of [legacy, npm]) await client.handle({ ...start, fingerprint, purpose: 'dev' })
  await client.handle({ ...start, purpose: 'dev' })
  const { items } = events.at(-1)
  assert.ok(items.slice(0, 4).every((s) => s.title === 'dev' && s.action === command))
  assert.deepEqual(
    items.map((s) => s.purpose),
    ['dev', 'check', undefined, undefined, undefined],
  )

  const overview = shared.at(-1)
  assert.deepEqual(overview.items, [])
  assert.equal(overview.running.length, items.length)
  for (const shell of overview.running)
    assert.deepEqual(Object.keys(shell).sort(), ['cwd', 'id', 'openedAt', 'stopping', 'title'])
  assert.doesNotMatch(JSON.stringify(shared), /private-command|private-output|npm run dev/)
})

test('project shells expose only metadata and require a confirmed, still-detached stop', async (t) => {
  const { client, events, service, project, worker, inputs, emit } = fixture(t, true)
  const sharedEvents = [],
    otherEvents = []
  const shared = service.connect(project.id, '', (event) => sharedEvents.push(event))
  const other = service.connect('other', '', (event) => otherEvents.push(event))
  writeFileSync(
    join(worker.cwd, 'relay.json'),
    JSON.stringify({ actions: { build: 'echo private-command' } }),
  )
  await client.handle({ type: 'refresh' })
  await client.handle({ ...start, fingerprint: events[0].actions[0].fingerprint })
  emit('private-output')
  const id = events.find((e) => e.type === 'attached').id
  const list = sharedEvents.at(-1)
  assert.deepEqual(list.items, [])
  assert.deepEqual(list.running, [
    { id, title: 'build', cwd: worker.cwd, openedAt: service.sessions.get(id).openedAt, stopping: false },
  ])
  assert.doesNotMatch(JSON.stringify(sharedEvents), /private-/)
  assert.deepEqual(otherEvents, [])
  await other.handle({ type: 'refresh' })
  assert.deepEqual(otherEvents.at(-1).running, [])
  const stop = { type: 'stopDetached', id, confirmed: true }
  await assert.rejects(shared.handle(stop), /active/)
  worker.archived = true
  await assert.rejects(other.handle(stop), /not found/)
  await assert.rejects(shared.handle({ type: 'stopDetached', id }), /Confirm/)
  await assert.rejects(shared.handle({ type: 'stop', id }), /not found/)
  await assert.rejects(shared.handle({ type: 'attach', id }), /not found/)
  await assert.rejects(shared.handle({ type: 'input', id, data: 'who' }), /No live/)
  await assert.rejects(client.handle({ type: 'input', id, data: 'who' }), /active agent/)
  assert.deepEqual(inputs, [])
  // A fork can still be using the same checkout after its owner archives.
  project.workers.push({ id: 'fork', cwd: worker.cwd })
  await assert.rejects(shared.handle(stop), /active/)
  project.workers.pop()
  assert.equal(service.sessions.get(id).exit, null)
  await shared.handle(stop)
  assert.equal(service.sessions.get(id).exit.exitCode, 1)
  assert.deepEqual(sharedEvents.at(-1).running, [])
  await assert.rejects(shared.handle(stop), /not found/)
})

async function terminalPage(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for this browser test')
    return
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import TerminalPanel from './src/terminal/TerminalPanel'
        const root=createRoot(document.querySelector('main'))
        window.sent=[]
        window.WebSocket=class {
          static OPEN=1
          readyState=1
          constructor(url) {
            this.url=url
            window.socket=this
            queueMicrotask(()=>this.onopen?.())
          }
          send(data){ window.sent.push(JSON.parse(data)) }
          emit(packet){ this.onmessage({data:JSON.stringify(packet)}) }
          close(){ this.readyState=3;this.onclose?.({code:1006}) }
        }
        window.show=(archived=false)=>{
          const agent={id:'a',name:'Agent',cwd:'/isolated',branch:'test',archived}
          const p={id:'p',name:'Project',cwd:'/root',workers:[agent]}
          root.render(<TerminalPanel p={p} panel={{worker:'a'}}/>)
        }
        window.show()
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const context = await browser.newContext({ offline: true })
  context.setDefaultTimeout(4000)
  const errors = []
  const text = (extension) => outputFiles.find((file) => file.path.endsWith(extension)).text
  // A synthetic origin gives each tab real sessionStorage across reloads.
  const url = 'http://terminal.test/'
  const body = `<!doctype html><style>${text('.css')}</style>
    <main style="height:500px;display:flex"></main><script>${text('.js')}</script>`
  await context.route(url, (route) => route.fulfill({ contentType: 'text/html', body }))
  async function openTab() {
    const tab = await context.newPage()
    tab.on('pageerror', (error) => errors.push(error.message))
    await tab.goto(url)
    await tab.getByText('Connected', { exact: true }).waitFor()
    return tab
  }
  const page = await openTab()
  const sent = (type, tab = page) => tab.evaluate((type) => window.sent.filter((p) => p.type === type), type)
  return { page, sent, errors, openTab }
}

test('Terminal shows the launch, declared hooks and checkout on a phone before Run', async (t) => {
  const context = await terminalPage(t)
  if (!context) return
  const { page, sent } = context
  await page.setViewportSize({ width: 320, height: 568 })
  const name = 'a'.repeat(80)
  const launch = "  printf '%s' '" + 'x'.repeat(7000) + "'\n\tprintf ok  "
  const action = {
    name,
    source: 'relay.json',
    purpose: 'check',
    launch,
    steps: [{ name, command: launch }],
    fingerprint: 'one',
  }
  const npm = {
    name: 'test',
    source: 'package.json',
    launch: 'npm run test',
    fingerprint: 'two',
    steps: ['pretest', 'test', 'posttest'].map((name) => ({ name, command: 'printf ' + name })),
  }
  await page.evaluate(
    (actions) =>
      window.socket.emit({
        type: 'catalog',
        branch: 'checkout/release',
        cwd: '/isolated',
        warnings: [],
        actions,
      }),
    [action, npm],
  )
  const pick = page.getByLabel('Project action')
  const panel = page.locator('.term-review')
  await pick.selectOption('one')
  await panel.waitFor()
  assert.match(await panel.innerText(), /checkout\/release/)
  assert.deepEqual(await panel.locator('code').allTextContents(), [launch])
  await panel.getByRole('button', { name: 'Run ' + name }).scrollIntoViewIfNeeded()
  assert.ok(await panel.evaluate((el) => el.clientWidth >= el.scrollWidth - 1 && el.scrollTop > 0))
  await pick.selectOption('two')
  await panel.getByText('npm run test', { exact: true }).waitFor()
  assert.equal(await panel.evaluate((el) => el.scrollTop), 0)
  assert.deepEqual(await panel.locator('code').allTextContents(), [
    npm.launch,
    ...npm.steps.map((s) => s.command),
  ])
  await panel.getByRole('button', { name: 'Cancel' }).click()
  assert.deepEqual(await sent('start'), [])
})

test('terminal panel keeps selection and input scoped across reconnects and worker changes', async (t) => {
  const context = await terminalPage(t)
  if (!context) return
  const { page, sent, errors } = context
  await page.evaluate(() => {
    const list = { type: 'sessions', items: [{ id: 'one', title: 'Shell' }] }
    window.socket.emit(list)
    window.socket.emit(list)
  })
  assert.deepEqual(await sent('attach'), [{ type: 'attach', id: 'one' }])
  await page.evaluate(() => {
    window.socket.emit({ type: 'attached', id: 'one', buffer: '\x1b[6noriginal', readOnly: false })
    window.socket.emit({ type: 'sessions', items: [{ id: 'one', title: 'Shell', stopping: false }] })
  })
  const rows = page.locator('.xterm-rows')
  await rows.filter({ hasText: 'original' }).waitFor()
  assert.deepEqual(await sent('input'), [], 'Replaying scrollback must not answer old terminal queries')
  await page.keyboard.type('a')
  assert.deepEqual(await sent('input'), [{ type: 'input', id: 'one', data: 'a' }])
  await page.evaluate(() => {
    window.socket.emit({ type: 'data', id: 'one', data: 'a' })
    window.socket.emit({ type: 'data', id: 'one', data: 'previous-session' })
    window.socket.emit({
      type: 'sessions',
      items: [
        { id: 'one', title: 'Shell' },
        { id: 'two', title: 'Target', action: 'check' },
      ],
    })
  })
  await page.getByRole('button', { name: 'Target' }).click()
  await page.evaluate(() => {
    window.socket.emit({ type: 'attached', id: 'two', buffer: 'target-session', readOnly: false })
  })
  await rows.filter({ hasText: 'target-session' }).waitFor()
  assert.doesNotMatch(await rows.textContent(), /previous-session/)
  await page.evaluate(() => window.socket.close())
  await page.waitForFunction(() => window.socket.readyState === WebSocket.OPEN)
  await page.getByText('Connected', { exact: true }).waitFor()
  await page.evaluate(() => window.socket.emit({ type: 'sessions', items: [{ id: 'one', title: 'Shell' }] }))
  assert.deepEqual(
    (await sent('attach')).map((packet) => packet.id),
    ['one', 'two'],
  )
  await page.evaluate(() => window.show(true))
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByLabel('Terminal checkout').inputValue(), 'a')
  const newShell = page.getByRole('button', { name: 'New shell' })
  assert.equal(await newShell.count(), 0)
  await page.getByLabel('Terminal checkout').selectOption('')
  await newShell.waitFor()
  assert.deepEqual(errors, [])
})

test('terminal selection survives reload per tab and never redirects input after removal', async (t) => {
  const context = await terminalPage(t)
  if (!context) return
  const { page, openTab, sent, errors } = context
  const [backend, frontend] = ['backend', 'frontend'].map((id) => ({
    id,
    title: id,
    action: 'private command',
    exit: null,
    stopping: false,
  }))
  const list = async (tab, items) => {
    await tab.getByText('Connected', { exact: true }).waitFor()
    await tab.evaluate((items) => window.socket.emit({ type: 'sessions', items }), items)
  }
  const detached = async (tab) => {
    await tab.getByText('Select a terminal tab to reconnect').waitFor()
    await tab.locator('.xterm-helper-textarea').focus()
    await tab.keyboard.type('x')
    assert.deepEqual(await sent('attach', tab), [])
    assert.deepEqual(await sent('input', tab), [])
  }
  const confirm = async (tab, id) => {
    assert.deepEqual(await sent('attach', tab), [{ type: 'attach', id }])
    await tab.evaluate(
      (id) => window.socket.emit({ type: 'attached', id, buffer: 'private output', readOnly: false }),
      id,
    )
    await tab.getByRole('button', { name: id, pressed: true }).waitFor()
  }
  await list(page, [backend, frontend])
  await detached(page)
  await page.reload()
  await list(page, [backend])
  await detached(page)
  await page.getByRole('button', { name: 'backend' }).click()
  await confirm(page, 'backend')
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /private/)

  const other = await openTab()
  await list(other, [backend, frontend])
  await detached(other)
  await other.getByRole('button', { name: 'frontend' }).click()
  await confirm(other, 'frontend')
  await page.reload()
  await list(page, [backend, frontend])
  await confirm(page, 'backend')
  await other.reload()
  await list(other, [backend])
  await detached(other)
  await other.reload()
  await list(other, [frontend])
  await detached(other)

  await page.evaluate(() => {
    window.sent = []
    window.socket.emit({ type: 'removed', id: 'backend' })
    window.socket.close()
  })
  await page.waitForFunction(() => window.socket.readyState === WebSocket.OPEN)
  await list(page, [frontend])
  await detached(page)
  await page.reload()
  await list(page, [frontend])
  await detached(page)
  await page.getByRole('button', { name: 'frontend' }).click()
  await confirm(page, 'frontend')
  await page.keyboard.type('a')
  assert.deepEqual(await sent('input'), [{ type: 'input', id: 'frontend', data: 'a' }])
  assert.deepEqual(errors, [])
})

test('terminal switching stays detached after a lost reply even without browser storage', async (t) => {
  const context = await terminalPage(t)
  if (!context) return
  const { page, sent, errors } = context
  const first = { id: 'first', title: 'First', action: 'one' }
  const second = { id: 'second', title: 'Second', action: 'two' }
  const list = (items) => page.evaluate((items) => window.socket.emit({ type: 'sessions', items }), items)
  const reconnect = async () => {
    await page.evaluate(() => {
      window.sent = []
      window.socket.close()
    })
    await page.waitForFunction(() => window.socket.readyState === WebSocket.OPEN)
  }
  const attachFirst = () =>
    page.evaluate(() => window.socket.emit({ type: 'attached', id: 'first', buffer: '', readOnly: false }))
  await page.evaluate(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new Error('Storage unavailable')
      },
    })
  })
  await list([first, second])
  await page.getByRole('button', { name: 'First' }).click()
  await attachFirst()
  await page.getByRole('button', { name: 'First', pressed: true }).waitFor()
  await reconnect()
  await list([first, second])
  assert.deepEqual(await sent('attach'), [{ type: 'attach', id: 'first' }])

  // The first reply arrives after a newer request. The second reply never arrives.
  await page.getByRole('button', { name: 'Second' }).click()
  await attachFirst()
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('x')
  assert.deepEqual(await sent('input'), [])
  await reconnect()
  await list([first])
  await page.getByText('Select a terminal tab to reconnect').waitFor()
  assert.deepEqual(await sent('attach'), [])

  // A launch can overtake a switch. Its new ID arrives before the updated tab list.
  await page.evaluate(() => window.socket.emit({ type: 'catalog', actions: [], warnings: [] }))
  await page.getByRole('button', { name: 'First' }).click()
  await page.getByRole('button', { name: 'New shell' }).click()
  await attachFirst()
  await page.evaluate(() => window.socket.emit({ type: 'attached', id: 'new', buffer: '', readOnly: false }))
  await list([first, { id: 'new', title: 'Shell' }])
  await page.getByRole('button', { name: 'Shell 2', pressed: true }).waitFor()
  await page.keyboard.type('z')
  assert.deepEqual(await sent('input'), [{ type: 'input', id: 'new', data: 'z' }])
  assert.deepEqual(errors, [])
})

test('shell overview confirms archived stops and opens the exact session in an active checkout', async (t) => {
  const context = await terminalPage(t)
  if (!context) return
  const { page, sent, errors } = context
  const active = { id: 'shared', title: 'Shell 1', cwd: '/root', openedAt: 1, stopping: false }
  const isolated = { ...active, id: 'isolated', cwd: '/isolated', title: 'checks' }
  const session = (id) => ({ id, title: 'Shell', exit: null, stopping: false })
  const list = (items, running) =>
    page.evaluate((packet) => window.socket.emit(packet), { type: 'sessions', items, running })
  await page.evaluate(() => window.show(true))
  await page.getByRole('button', { name: 'View project shells' }).click()
  await page.waitForFunction(() => window.socket.url.endsWith('worker='))
  await list([session(active.id)], [active, isolated])
  const overview = page.getByRole('region', { name: 'Running project shells' })
  const button = (name) => overview.getByRole('button', { name, exact: true })
  await overview.getByText('checks · Agent · Archived').waitFor()
  assert.deepEqual(await sent('attach'), [])
  await button('Stop').click()
  await button('Cancel').click()
  await button('Stop').click()
  await page.evaluate(() => window.show(false))
  await overview.getByText('checks · Agent', { exact: true }).waitFor()
  assert.equal(await button('Confirm stop').count(), 0)
  assert.deepEqual(await sent('stopDetached'), [])
  await page.evaluate(() => window.show(true))
  await button('Stop').click()
  await button('Confirm stop').click()
  assert.deepEqual(await sent('stopDetached'), [{ type: 'stopDetached', id: 'isolated', confirmed: true }])
  await list([session(active.id)], [active])
  await overview.getByText(/Archived/).waitFor({ state: 'hidden' })
  await page.evaluate(() => window.show(false))
  const first = { ...isolated, id: 'first' }
  await list([session(active.id)], [active, first, { ...isolated, id: 'second', title: 'build' }])
  await overview.getByRole('group', { name: 'checks · Agent' }).getByRole('button', { name: 'Open' }).click()
  await page.waitForFunction(() => window.socket.url.endsWith('worker=a'))
  await list([session('first'), session('second')], [active, first])
  assert.deepEqual(await sent('attach'), [{ type: 'attach', id: 'first' }])
  assert.equal(await page.getByLabel('Terminal checkout').inputValue(), 'a')
  assert.deepEqual(errors, [])
})
