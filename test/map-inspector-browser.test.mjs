import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const project = {
  id: 'calendar',
  cwd: '/fixture',
  branch: 'main',
  name: 'Calendar',
  workers: ['Leo', 'Ada', 'Mira'].map((name, skin) => ({ id: name, name, role: 'Engineer', skin, chat: [] })),
  tasks: [
    { id: 'api', title: 'Publish date API', worker: 'Leo', status: 'blocked', deps: [] },
    { id: 'form', title: 'Build the calendar form', worker: 'Ada', status: 'waiting', deps: ['api'] },
    { id: 'test', title: 'Test daylight saving time', worker: 'Ada', status: 'waiting', deps: ['api'] },
    { id: 'docs', title: 'Publish the docs', worker: 'Mira', status: 'waiting', deps: ['api'] },
  ],
  issues: [{ id: 'review', title: 'Check the timezone', task: 'api', worker: 'Leo', kind: 'review' }],
  events: [],
  messages: [],
  notes: [],
}

async function inspector(t, data) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the map inspector test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {useState} from 'react'
        import {Details} from './src/Details'
        import {MapInspector} from './src/office/MapInspector'
        import {connections} from './src/office/connections'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        window.actions=[]
        window.opened=[]
        function App({p}) {
          const [worker,focus]=useState()
          const [pair,inspect]=useState()
          const [panel,open]=useState()
          const pairs=connections(p)
          if (panel) return <Details p={p} panel={panel} close={()=>open()} act={async(...args)=>window.actions.push(args)}/>
          return <MapInspector p={p} workers={p.workers} pairs={pairs} open={panel=>{window.opened.push(panel);open(panel)}}
            worker={p.workers.find(w=>w.id===worker)} pair={pairs.find(row=>row.key===pair)}
            focus={id=>{focus(id);inspect()}} inspect={key=>{inspect(key);focus()}} />
        }
        window.show=p=>createRoot(document.querySelector('#root')).render(<App p={p}/>)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent('<div id="root" style="width:260px;height:500px"></div>')
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.evaluate((p) => window.show(p), data)
  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('Map inspector links a shared review and drafts to the selected agent without sending', async (t) => {
  const page = await inspector(t, project)
  if (!page) return
  const button = (name) => page.getByRole('button', { name, exact: true })
  const draft = async (name, recipient) => {
    await button(name).press('Enter')
    assert.equal(await page.getByRole('combobox', { name: 'From' }).inputValue(), '')
    assert.equal(await page.getByRole('combobox', { name: 'To', exact: true }).inputValue(), recipient)
    const field = page.locator('textarea[name=text]')
    assert.equal(await field.inputValue(), '')
    await field.fill('Draft only')
    await button('Cancel').click()
  }
  assert.equal(await page.getByRole('button', { name: /Same request/ }).count(), 1)
  await page.getByRole('button', { name: /Ada is waiting on Leo/ }).click()
  assert.equal(await page.getByRole('button', { name: /Same request/ }).count(), 1)
  assert.equal(await page.getByRole('button', { name: /Ada is waiting on Leo/ }).count(), 2)
  assert.ok(await page.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await draft('Message Ada', 'Ada')
  await draft('Message Leo', 'Leo')
  await button('Focus participant Ada').click()
  await draft('Message', 'Ada')
  assert.deepEqual(await page.evaluate(() => window.actions), [])
})

test('phone map attributes only the developer’s direction and opens the exact receipt', async (t) => {
  const ask = {
    id: 'ask',
    from: 'Ada',
    to: 'Leo',
    at: 1,
    kind: 'question',
    text: 'Which route?',
    state: 'acted',
    result: 'Use v2',
    actedByUser: true,
  }
  const reply = {
    id: 'reply',
    from: 'Leo',
    to: 'Ada',
    at: 2,
    kind: 'message',
    text: ask.result,
    state: 'received',
    createdByUser: true,
    replyTo: ask.id,
  }
  const follow = {
    id: 'follow',
    from: 'Ada',
    to: 'Leo',
    at: 3,
    kind: 'question',
    text: 'Confirm scope',
    state: 'sent',
    createdByUser: true,
  }
  const page = await inspector(t, {
    ...project,
    workers: [...project.workers, { ...project.workers[2], archived: true }],
    tasks: [],
    issues: [],
    messages: [
      follow,
      reply,
      ask,
      { ...follow, id: 'ambiguous', from: 'Mira', text: 'Ambiguous sender' },
      { ...follow, id: 'peer', kind: 'message', peerSent: true, text: 'Conflicting marker' },
      { ...follow, id: 'message', kind: 'message', text: 'Version note' },
      { ...follow, id: 'handoff', kind: 'handoff', text: 'Finish tests' },
      { ...follow, id: 'direct', from: undefined, text: 'Private question' },
      { ...follow, id: 'unknown', kind: 'message', text: 'Legacy sender', createdByUser: 'true' },
      { ...follow, id: 'agent', kind: 'message', text: 'Agent delivery', createdByUser: false },
      { ...ask, id: 'conflict', text: 'Old question', actedByUser: false, result: 'Different author' },
      { ...reply, id: 'bad', replyTo: 'conflict', text: 'Different author' },
    ],
  })
  if (!page) return
  const row = (text) => page.locator('.mi-row').filter({ hasText: text })
  const heading = async (text) => row(text).locator('strong').innerText()
  assert.equal(await heading(follow.text), 'You for Ada → Leo')
  assert.doesNotMatch(await heading('Ambiguous sender'), /You for/)
  await row(follow.text).press('Enter')
  assert.equal(await heading(ask.text), 'Ada → Leo')
  assert.equal(await heading(reply.text), 'You for Leo → Ada')
  for (const text of ['Version note', 'Finish tests']) assert.equal(await heading(text), 'You for Ada → Leo')
  for (const text of ['Legacy sender', 'Agent delivery', 'Different author', 'Conflicting marker'])
    assert.doesNotMatch(await heading(text), /You for/)
  assert.equal(await row('Private question').count(), 0)
  assert.ok(await page.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.getByRole('button', { name: 'Focus participant Leo' }).click()
  assert.equal(await heading(follow.text), 'You for Ada → Leo')
  await row(follow.text).click()
  for (const m of [reply, follow]) {
    await row(m.text).press('Enter')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
  }
  assert.deepEqual(
    await page.evaluate(() => window.opened),
    [reply, follow].map((m) => ({ kind: 'message', id: m.id })),
  )
  assert.deepEqual(await page.evaluate(() => window.actions), [])
})
