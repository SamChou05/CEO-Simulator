import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Route the real message and thread forms directly to an isolated demo
// coordinator. Re-render the current panel from each accepted snapshot.
async function mount(t, relay, project) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the deferred delivery test')
    return
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('main'))
        let panel, project
        const open = next => {
          panel = next
          root.render(panel && <Details p={project} panel={panel} act={act} open={open} close={() => open(null)}/>)
        }
        async function act(type, data) {
          const response = await window.submitAction(type, data)
          project = response.project
          open(panel)
          return response.result
        }
        window.compose = snapshot => {
          project = snapshot
          open({kind:'message', worker:'Ari', source:'Bea'})
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const snapshot = () => relay.snapshot().projects[0]
  await page.exposeFunction('submitAction', async (type, data) => {
    const result = await relay.action({ type, ...data, project: project.id, key: id() })
    // Even an unrelated scheduling pass must leave the deferred items alone.
    relay.pump(project)
    return { project: snapshot(), result }
  })
  await page.setContent('<main></main>')
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
  const compose = () => page.evaluate((p) => window.compose(p), snapshot())
  return { page, compose, errors }
}

test('deferred messages can be dismissed and handoffs reach chat only with the next assignment', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Calendar', '/fixture', 'main')
  seed.demo = true
  seed.workers = ['Ari', 'Bea'].map((name, skin) => ({ id: name, name, skin, role: 'Developer', chat: [] }))
  db.save(seed)
  const relay = new Coordinator(db, new EventEmitter())
  const [p] = relay.projects
  const ui = await mount(t, relay, p)
  if (!ui) return
  const { page, compose, errors } = ui
  const button = (name) => page.getByRole('button', { name, exact: true })
  const defer = page.getByRole('checkbox', { name: /Deliver with next assignment/i })
  const waiting = page.getByText(/Waiting for the next assignment/i)
  const recipient = p.workers[1]
  function assertWaiting(kind) {
    const [item] = p.messages
    assert.equal(item.kind, kind)
    assert.equal(item.defer, true)
    assert.equal(item.state, 'sent')
    assert.equal(p.tasks.length, 0)
    assert.ok(!recipient.run)
    assert.deepEqual(recipient.chat, [])
    return item
  }

  await compose()
  assert.equal(await defer.isChecked(), false)
  await defer.check()
  await button('Question').click()
  assert.equal(await defer.count(), 0)
  await button('Message').click()
  await defer.check()
  await page.getByLabel('Message', { exact: true }).fill('Superseded finding')
  await button('Send message').click()
  await waiting.waitFor()
  const message = assertWaiting('message')
  await button('Dismiss delivery').click()
  await button('Keep queued').click()
  await button('Dismiss delivery').waitFor()
  await waiting.waitFor()
  assert.ok(!message.dismissed)
  await button('Dismiss delivery').click()
  await button('Confirm dismissal').click()
  await page.getByText('This delivery was dismissed.').waitFor()
  assert.equal(await waiting.count(), 0)
  assert.equal(message.dismissed, true)

  await compose()
  await button('Handoff').click()
  await defer.check()
  await page.getByLabel('Result').fill('Calendar schema ready')
  await page.getByLabel('Relevant files').fill('schema.ts')
  await page.getByLabel('Remaining work').fill('Wire the date parser')
  await button('Send handoff').click()
  await waiting.waitFor()
  const handoff = assertWaiting('handoff')
  await button('Bea').click()
  await page.getByText('Ready for an assignment').waitFor()
  assert.equal(await page.getByText(handoff.text).count(), 0)
  await page.getByLabel('Message Bea').fill('Connect the calendar')
  await button('Send').click()
  const receipt = page.getByRole('button', { name: /Calendar schema ready.*Handoff · Received/ })
  await receipt.waitFor()
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].status, 'working')
  assert.equal(handoff.state, 'received')
  assert.deepEqual(
    recipient.chat.filter((c) => c.role === 'peer').map((c) => c.id),
    [handoff.id],
  )
  assert.equal(await page.getByText(message.text).count(), 0)
  await receipt.click()
  await page.getByText('Bea received this handoff.', { exact: false }).waitFor()
  await page.getByText(handoff.files, { exact: true }).waitFor()
  await page.getByText(handoff.remaining, { exact: true }).waitFor()
  assert.equal(await waiting.count(), 0)
  assert.equal(await button('Dismiss delivery').count(), 0)
  await button('Record action').waitFor()
  assert.deepEqual(errors, [])
})
