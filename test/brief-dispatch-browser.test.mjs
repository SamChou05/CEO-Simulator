import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject, id, Store } from '../server/store.mjs'
import { EventEmitter } from 'node:events'
import { Coordinator } from '../server/coordinator.mjs'
import { setImmediate as flush } from 'node:timers/promises'
import { groupText } from './helpers/context-groups.mjs'

async function fixture() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {Details} from './src/Details'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      const root=createRoot(document.querySelector('.modal'))
      window.render=(p,mode)=>{
        const panel=typeof mode==='object'?mode:mode==='thread'?{kind:'thread',id:'ari'}:{kind:'brief'}
        if(panel.kind==='task') document.querySelector('.shade').className='shade panel-task'
        else document.querySelector('.shade').className='shade drawer panel-'+panel.kind
        const act=async(type,data)=>{
          const {project,id}=await window.request(type,data)
          window.render(project,mode)
          return id
        }
        flushSync(()=>root.render(<Details p={p} panel={panel} act={act} open={next=>window.render(p,next)} close={()=>root.render(null)}/>))
      }
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${code('.css')}</style><div class="shade drawer"><div class="modal"></div></div>
    <script>${code('.js')}</script>`
}

test('brief, pin, finding, bookmark and worker goal at dispatch', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the dispatch trace')
  }
  t.after(() => browser.close())
  const html = await fixture()
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  const [a, b] = await Promise.all([context.newPage(), context.newPage()])
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Probe', '/fixture', 'main')
  seed.paused = true
  seed.brief.goals = 'Original brief'
  seed.notes = Array.from({ length: 11 }, (_, i) => ({
    id: 'd' + i,
    decision: true,
    text: 'Rule ' + i + ' OLD',
    at: i + 1,
  }))
  const reply = {
    id: 'reply',
    role: 'agent',
    text: 'Private reply text here.',
    completedReply: true,
    at: 185,
  }
  const worker = { id: 'ari', name: 'Ari', role: 'Reviewer', chat: [reply], skin: 2, codex: 'codex' }
  seed.workers = [worker]
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params)
      return { turn: { id: id() } }
    }
    return {}
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const current = () => c.snapshot().projects[0]
  const act = async (type, data) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...data })
    await flush()
    return result
  }
  const show = (tab, mode = 'brief') =>
    tab.evaluate(({ p, mode }) => window.render(p, mode), { p: current(), mode })
  const button = (tab, name) => tab.getByRole('button', { name, exact: true })
  const note = (tab) => tab.locator('textarea[name=text]')
  const errors = []
  let gate
  for (const tab of [a, b]) {
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.setDefaultTimeout(3800)
    await tab.exposeFunction('request', async (type, data) => {
      if (gate) await gate.promise
      const value = await act(type, data)
      return { project: current(), id: value }
    })
    await tab.goto('https://probe.invalid/')
    await show(tab, 'thread')
  }
  await a.getByTitle('Save to project brief').click()
  await note(a).fill('Old summary')
  await button(a, 'Save').click()
  await button(a, 'In brief').click()
  const findingId = current().notes[0].id
  assert.equal(current().notes[0].source, 'reply')
  await show(b)
  for (const tab of [a, b]) await tab.getByTitle('Edit note').first().click()
  await note(a).fill('PRIVATE_PREFIX SELECTED 🧪 PRIVATE_SUFFIX')
  await note(b).fill('Do not lose this')
  await button(a, 'Save').click()
  await a.getByText('Finding · v2', { exact: true }).waitFor()
  await show(b)
  assert.ok(await button(b, 'Save').isDisabled())
  assert.equal(await note(b).inputValue(), 'Do not lose this')
  await button(b, 'Cancel').click()
  await show(a, { kind: 'task', worker: 'ari' })
  await a.locator('[name=title]').fill('Check parser')
  await button(a, 'Attach saved finding').click()
  await a.getByRole('combobox', { name: 'Saved finding' }).selectOption(findingId)
  await a.getByLabel('Original finding').evaluate((field) => {
    const start = field.value.indexOf('SELECTED')
    field.setSelectionRange(start, start + 'SELECTED 🧪'.length)
  })
  await button(a, 'Attach selection').click()
  await button(a, 'Open finding').waitFor()
  await a.getByText('Require decisions', { exact: true }).click()
  for (const i of [0, 10]) await a.getByRole('checkbox', { name: 'Rule ' + i + ' OLD v1' }).check()
  await button(a, 'Assign task').click()
  await button(a, 'Assign task').waitFor({ state: 'detached' })
  const task = current().tasks[0]
  assert.equal(task.evidence.text, 'SELECTED 🧪')
  assert.equal(task.evidence.source.revision, 2)
  assert.equal(task.decisionRefs.length, 2)
  await b.getByTitle('Edit note').first().click()
  await note(b).fill('Changed later')
  await button(b, 'Save').click()
  await b.getByText('Finding · v3', { exact: true }).waitFor()
  await show(b, 'thread')
  await button(b, 'Set goal').click()
  await b.getByRole('textbox', { name: 'Agent goal' }).fill('Focus on compatibility')
  await button(b, 'Save goal').click()
  await button(b, 'Edit goal').waitFor()
  await act('pause', { paused: false })
  assert.equal(starts.length, 1)
  await show(a)
  await show(b)
  for (const tab of [a, b]) await button(tab, 'Edit').click()
  await a.locator('[name=goals]').fill('Other tab draft')
  await b.locator('[name=goals]').fill('Revised brief')
  await button(b, 'Save brief').click()
  await button(b, 'Edit').waitFor()
  await show(a)
  assert.equal(await a.locator('[name=goals]').inputValue(), 'Other tab draft')
  assert.ok(await button(a, 'Save brief').isDisabled())
  await button(a, 'Cancel').click()
  await show(b, 'thread')
  await button(b, 'Edit goal').click()
  await b.getByRole('textbox', { name: 'Agent goal' }).fill('Focus on tests')
  await button(b, 'Save goal').click()
  await b.getByText('Current turn uses an earlier goal').waitFor()
  for (const i of [0, 10]) await act('note', { id: 'd' + i, text: 'Rule ' + i + ' NEW', expectedRevision: 1 })
  const p = c.projects[0],
    w = p.workers[0]
  w.run.output = 'Finished'
  await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  await flush()
  const issue = current().issues.find((i) => i.kind === 'review')
  await act('resolve', { id: issue.id, answer: 'Retest', revise: true })
  // Approving one pin changes the assignment version for the next confirmation.
  await show(a, { kind: 'task', id: task.id })
  const confirm = button(a, 'Use v2')
  assert.equal(await confirm.count(), 2)
  await confirm.first().click()
  await confirm.nth(1).waitFor({ state: 'detached' })
  await confirm.click()
  await confirm.waitFor({ state: 'detached' })
  assert.equal(starts.length, 2)
  const saved = db.load()[0].tasks[0]
  for (let i = 0; i < 2; i++) {
    const payload = starts[i].additionalContext
    const body = groupText(payload)
    const evidence = JSON.parse(groupText(payload, 'relayEvidence'))
    const attempt = saved.attempts[i]
    const revision = i + 1
    const brief = JSON.parse(body.split('Shared brief: ')[1].split('\n')[0])
    const pins = JSON.parse(body.split('Required project decisions for this assignment: ')[1].split('\n')[0])
    assert.equal(brief.goals, i ? 'Revised brief' : 'Original brief')
    assert.equal(attempt.brief.revision, revision)
    assert.deepEqual(
      attempt.brief.decisions,
      Array.from({ length: 10 }, (_, j) => ({ id: 'd' + j, revision: j === 0 ? revision : 1 })),
    )
    const active = JSON.parse(payload.relayActive.value)
    assert.equal(active.attempt, attempt.id)
    assert.equal(active.goal.revision, revision)
    assert.deepEqual(
      brief.decisions,
      Array.from({ length: 9 }, (_, j) => 'Rule ' + (j + 1) + ' OLD'),
    )
    assert.equal(pins[0].text, i ? 'Rule 0 NEW' : 'Rule 0 OLD')
    assert.ok(!brief.decisions.some((text) => text.includes('Rule 10')))
    assert.deepEqual(
      pins.map(({ id, revision }) => ({ id, revision })),
      attempt.decisionRefs,
    )
    assert.equal(pins[1].text, i ? 'Rule 10 NEW' : 'Rule 10 OLD')
    assert.equal(attempt.goal.revision, revision)
    assert.equal(attempt.goal.text, i ? 'Focus on tests' : 'Focus on compatibility')
    assert.ok(body.includes(attempt.goal.text))
    assert.doesNotMatch(body, /SELECTED|PRIVATE|Private reply|Changed later/)
    assert.deepEqual(evidence, [{ id: 'E1', kind: 'finding', edited: false, text: 'SELECTED 🧪' }])
    assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|Private reply|Changed later/)
  }
  const openTask = () => show(a, { kind: 'task', id: saved.id })
  await openTask()
  await a
    .getByText(/Finding · Untrusted/)
    .first()
    .click()
  await button(a, 'Open current finding').click()
  await a.locator('.rd-suggest').getByText('Changed later').waitFor()
  await button(a, 'Ari · View source').click()
  await a.locator('.rd-highlight').getByText('Private reply text here.').waitFor()
  await openTask()
  await a.getByText('Run history (2)').click()
  const prior = a.getByText('Project brief at dispatch · v1 · Now v2')
  await prior.click()
  const details = prior.locator('..')
  assert.match(await details.innerText(), /Original brief/)
  assert.doesNotMatch(await details.innerText(), /Revised brief|Rule 0 NEW|Rule 10 OLD/)
  await details.getByRole('button', { name: /Rule 0 OLD/ }).click()
  await a.locator('.rd-suggest').getByText('Rule 0 NEW').waitFor()
  await a.locator('.rd-suggest .dg-history summary').click()
  await a.locator('.rd-suggest .dg-history').getByText('Rule 0 OLD').waitFor()
  assert.deepEqual(errors, [])
  await show(a)
  await button(a, 'Edit').click()
  await a.locator('[name=goals]').fill('Final save')
  gate = Promise.withResolvers()
  await button(a, 'Save brief').click()
  await a.getByText('Saving…').waitFor()
  await show(a, 'thread')
  await show(a)
  gate.resolve()
  await button(a, 'Edit').waitFor()
  assert.equal(await a.getByRole('alert').count(), 0)
  await a.getByTitle('Edit note').first().click()
  await note(a).fill('Draft one')
  gate = Promise.withResolvers()
  await button(a, 'Save').click()
  assert.equal(await note(a).isEditable(), false)
  assert.ok(await button(a, 'Cancel').isDisabled())
  gate.resolve()
  await a.getByText('Draft one', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
