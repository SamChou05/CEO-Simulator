import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Terminals } from '../server/terminal/sessions.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const start = { type: 'start', cols: 90, rows: 32 }

function fixture(t) {
  const cwd = temporaryRepository(t)
  const worker = { id: 'worker' }
  const project = { id: 'project', cwd, workers: [worker] }
  const events = [],
    launches = [],
    inputs = []
  let output
  const service = new Terminals(
    () => [project],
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
  return { cwd, worker, events, launches, inputs, client, emit: (data) => output(data) }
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

test('terminal panel keeps selection and input scoped across reconnects and worker changes', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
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
          constructor() {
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
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent('<main style="height:500px;display:flex"></main>')
  const text = (extension) => outputFiles.find((file) => file.path.endsWith(extension)).text
  await page.addStyleTag({ content: text('.css') })
  await page.addScriptTag({ content: text('.js') })
  await page.getByText('Connected', { exact: true }).waitFor()
  const sent = (type) => page.evaluate((type) => window.sent.filter((p) => p.type === type), type)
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
    window.socket.emit({ type: 'attached', id: 'two', buffer: 'target-session', readOnly: false })
  })
  await rows.filter({ hasText: 'target-session' }).waitFor()
  assert.doesNotMatch(await rows.textContent(), /previous-session/)
  await page.evaluate(() => window.socket.close())
  await page.waitForFunction(() => window.socket.readyState === WebSocket.OPEN)
  await page.getByText('Connected', { exact: true }).waitFor()
  await page.evaluate(() => window.socket.emit({ type: 'sessions', items: [{ id: 'one', title: 'Shell' }] }))
  assert.equal((await sent('attach')).length, 1, 'Never switch to a different terminal on reconnect')
  await page.evaluate(() => window.show(true))
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByLabel('Terminal checkout').inputValue(), 'a')
  const newShell = page.getByRole('button', { name: 'New shell' })
  assert.equal(await newShell.count(), 0)
  await page.getByLabel('Terminal checkout').selectOption('')
  await newShell.waitFor()
  assert.deepEqual(errors, [])
})
