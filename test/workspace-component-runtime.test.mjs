import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { build } from 'vite'

// Load the production worker as a browser would, including its embedded QuickJS
// WASM. No running server, provider, project checkout or dist directory needed.
async function setup(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { output } = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      rollupOptions: { input: 'src/design/runtime/index.ts', preserveEntrySignatures: 'strict' },
    },
  })
  const entry = output.find((o) => o.isEntry).fileName
  const page = await browser.newPage({ offline: true })
  const errors = []
  const origin = 'https://relay.invalid/'
  page.on('pageerror', (error) => errors.push(error.message))
  await page.context().route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    const asset = output.find((o) => url === origin + o.fileName)
    if (!asset) {
      errors.push(url)
      return route.abort()
    }
    return route.fulfill({ contentType: 'text/javascript', body: asset.code ?? asset.source })
  })
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(origin)
  await page.evaluate(async (entry) => {
    const { createComponentRuntime } = await import('./' + entry)
    window.runtime = createComponentRuntime()
  }, entry)
  return page
}

test('a generated component runs in a fresh guest each time and crosses only a JSON boundary', async (t) => {
  const page = await setup(t)
  if (!page) return
  const run = (source, input) => page.evaluate(([s, i]) => window.runtime.run(s, i), [source, input])
  const project = { name: 'Δ "Garden"\n☀️', tasks: [1, 2, 3] }
  const input = { project, state: { total: 0 }, event: null, now: 1234 }
  const counter = `
    const add = (n, values) => values.reduce((sum, v) => sum + v, n)
    function render({ project, state, event, now }) {
      if (globalThis.rendered) throw Error("shared realm")
      globalThis.rendered = true
      if (event?.id === "add") state.total = add(state.total, project.tasks)
      return { state, view: [project.name, now, state.total] }
    }`
  assert.deepEqual(await run(counter, input), { state: { total: 0 }, view: [project.name, 1234, 0] })
  assert.deepEqual(await run(counter, { ...input, event: { id: 'add', value: true } }), {
    state: { total: 6 },
    view: [project.name, 1234, 6],
  })
  assert.equal(await page.evaluate(() => window.runtime.timed), true)
  const api = await run(
    `function render(){
      return {state:{},view:[typeof window,typeof self,typeof fetch,typeof postMessage,
        typeof localStorage,typeof WebSocket,typeof process,typeof require,
        typeof Function('return globalThis')().document]}
    }`,
    input,
  )
  assert.equal(await page.evaluate(() => window.runtime.timed), false)
  assert.deepEqual(api.view, Array(9).fill('undefined'))
  for (const body of [
    'return null',
    'return []',
    'return {state: {}, view: undefined}',
    'return {state: {}, view: NaN}',
    'return {state: {}, view() {}}',
    'return {state: {}, view: "z".repeat(64000)}',
    'const circular = {}; circular.x = circular; return {state: circular, view: []}',
    'throw new Error("private error text")',
    'return render()',
    'return {state: {}, view: "z".repeat(20000000)}',
    'return {state: {}, get view(){ while(true){} }}',
    'while(true){}',
  ]) {
    await assert.rejects(run('function render(){' + body + '}', input), (e) => {
      assert.match(e.message, /Component/)
      assert.doesNotMatch(e.message, /private error text/)
      return true
    })
  }
  await assert.rejects(run('function render(', input), /syntax/)
  await assert.rejects(run(counter, { ...input, project: 'x'.repeat(256001) }), /too large/)
  assert.deepEqual((await run(counter, input)).state, { total: 0 })
  const closed = await page.evaluate(async (input) => {
    const first = window.runtime.run('while (true) {}', input)
    const second = window.runtime.run('while (true) {}', input)
    window.runtime.dispose()
    window.runtime.dispose()
    const last = window.runtime.run('while (true) {}', input)
    return (await Promise.allSettled([first, second, last])).map((result) => result.reason.message)
  }, input)
  assert.deepEqual(closed, ['Component closed.', 'Component is already rendering.', 'Component closed.'])
})

test('the host watchdog terminates a stalled worker and the next render recovers', async (t) => {
  const page = await setup(t)
  if (!page) return
  // Simulate an unresponsive interpreter, independent of the guest CPU interrupt.
  await page.context().route(
    '**/worker-*.js',
    (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'self.onmessage = () => self.postMessage({ready: true})',
      }),
    { times: 1 },
  )
  const render = () =>
    page.evaluate(() =>
      window.runtime.run('function render(){return {state:{}, view:123}}', {
        project: {},
        state: {},
        event: null,
        now: 0,
      }),
    )
  await assert.rejects(render(), /time limit/)
  assert.deepEqual(await render(), { state: {}, view: 123 })
})
