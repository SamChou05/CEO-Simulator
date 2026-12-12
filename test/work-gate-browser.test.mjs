import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const task = (id, title, status, deps = []) => ({ id, title, worker: id, status, deps, at: 1 })
const issue = (kind, task, title) => ({ id: kind + '-' + task, task, worker: task, kind, title, at: 1 })
function project(id, tasks, issues, waits = []) {
  const workers = tasks.map(({ worker }) => ({
    id: worker,
    name: worker,
    role: 'Engineer',
    skin: 1,
    chat: [],
  }))
  const mission = { id, goal: id, at: 1, steps: tasks.map((t) => ({ id: t.id, task: t.id })) }
  return {
    id,
    name: id,
    workers,
    tasks,
    issues,
    usage: { waits },
    messages: [],
    notes: [],
    events: [],
    missions: [mission],
  }
}

async function harness(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import {Details} from './src/Details'
        import Progress from './src/missions/Progress'
        import './src/missions/missions.css'
        const root = createRoot(document.querySelector('main'))
        window.show = ({p,id}) => {
          window.routes = []
          const open = panel => window.routes.push(panel)
          const act = () => {throw Error('Inspection should never dispatch work')}
          flushSync(() => root.render(id
            ? <Details p={p} panel={{kind:'task',id}} open={open} close={()=>{}} act={act}/>
            : <div className="missions"><Progress p={p} open={open} missions={p.missions}
                 display={{view:'list',change:()=>{}}} show={()=>{}} plan={()=>{}}/></div>
          ))
        }
      `,
    },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('https://relay.invalid/')
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (p, id) => page.evaluate((data) => window.show(data), { p, id })
  const row = (title) =>
    page.locator('.ms-update').filter({ has: page.locator('.ms-title').filter({ hasText: title }) })
  async function review(owner, label, panel) {
    const button = owner.getByRole('button', { name: new RegExp('^' + label) })
    assert.equal(await button.count(), 1)
    await button.click()
    assert.deepEqual(await page.evaluate(() => window.routes.pop()), panel)
  }
  return { page, errors, show, row, review }
}

test('mission stage and task detail share the live request across three projects', async (t) => {
  let ui
  try {
    ui = await harness(t)
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for shared blocker checks')
  }
  const { page, errors, show, row, review } = ui
  const api = project(
    'Atlas',
    [
      task('lead', 'Define contract', 'blocked'),
      task('build', 'Implement endpoint', 'waiting', ['lead']),
      task('ops', 'Verify expiry', 'blocked'),
      task('qa', 'Run suite', 'waiting', ['build', 'ops']),
    ],
    [
      issue('review', 'lead', 'Accept contract?'),
      issue('permission', 'ops', 'Run test?'),
      issue('input', 'ops', 'Choose test suite'),
    ],
  )
  const client = project(
    'Harbor',
    [
      task('build', 'Build sign-in', 'working'),
      task('partner', 'Update deep links', 'blocked'),
      task('qa', 'Run suite', 'waiting', ['build', 'partner']),
    ],
    [issue('question', 'partner', 'How long is a link valid?')],
  )
  const root = 'mission:identity-release'
  const hold = {
    ...issue('budget', 'build', 'Review turn limit'),
    id: 'budget:' + root,
    reason: 'Mission turn limit reached.',
  }
  const rollout = project(
    'Beacon',
    [
      task('build', 'Rehearse rotation', 'queued'),
      task('ops', 'Rehearse rollback', 'queued'),
      task('qa', 'Run suite', 'waiting', ['build', 'ops']),
    ],
    [hold],
    ['build', 'ops'].map((task) => ({ kind: 'mission', root, task, worker: task, reason: hold.reason })),
  )
  for (const [p, owner, label, target] of [
    [api, 'ops', 'Review permission', { kind: 'issue', id: 'permission-ops' }],
    [client, 'partner', 'Review question', { kind: 'issue', id: 'question-partner' }],
    [rollout, 'build', 'Review budget', { kind: 'usage', id: hold.id }],
  ]) {
    await show(p)
    assert.equal(await page.locator('.ms-update[data-alert=true]').count(), p === client ? 1 : 2)
    const qa = row('Run suite')
    const title = p.tasks.find((t) => t.id === owner).title
    assert.ok((await qa.innerText()).includes(title))
    assert.equal(await qa.getAttribute('data-alert'), 'false')
    await review(qa, label, target)
    await review(qa, 'Open prerequisite', { kind: 'task', id: owner })
    if (p === api) await review(row('Verify expiry'), 'Choose test suite', { kind: 'issue', id: 'input-ops' })
    await show(p, 'qa')
    assert.equal(await page.locator('.rd-pill').first().getAttribute('data-status'), 'waiting')
    assert.ok((await page.locator('.rd-callout').innerText()).includes(title))
    await review(page, label, target)
  }
  for (const task of rollout.tasks.slice(0, 2)) {
    const target = { kind: 'usage', id: hold.id }
    await show(rollout)
    await review(row(task.title), 'Review budget', target)
    await show(rollout, task.id)
    assert.equal(await page.locator('.rd-pill').first().getAttribute('data-status'), 'queued')
    assert.equal(await page.getByText(/Queue position/).count(), 0)
    await review(page, 'Review budget', target)
  }
  // An expired representative alert cannot claim either task once the
  // underlying denials clear. The queue and ordinary prerequisites return.
  rollout.usage.waits = []
  await show(rollout)
  assert.equal(await page.getByRole('button', { name: 'Review budget' }).count(), 0)
  assert.equal(await page.locator('.ms-update[data-alert=true]').count(), 0)
  await show(rollout, 'ops')
  assert.equal(await page.getByText('Queue position 1 of 1').count(), 1)
  assert.equal(await page.locator('.rd-callout').count(), 0)
  // A standalone permission stops its owner's next start only. Other
  // assignments in the same queue retain their proper position.
  rollout.tasks[1].worker = 'build'
  rollout.issues.push({ id: 'grant', kind: 'permission', worker: 'build', title: 'Allow command' })
  await show(rollout)
  await review(row('Rehearse rotation'), 'Allow command', { kind: 'issue', id: 'grant' })
  assert.equal(await row('Rehearse rollback').getAttribute('data-alert'), 'false')
  assert.equal(await row('Run suite').getAttribute('data-alert'), 'false')

  client.issues = [{ id: 'pair', kind: 'exchange', worker: 'build', deliveries: ['ask'] }]
  client.tasks[1].status = 'waiting'
  client.messages = [
    { id: 'ask', task: 'partner', from: 'partner', to: 'build', kind: 'question', state: 'sent' },
  ]
  await show(client, 'partner')
  await review(page, 'Review exchange', { kind: 'issue', id: 'pair' })
  await review(page, 'Waiting for build', { kind: 'message', id: 'ask' })
  assert.deepEqual(errors, [])
})
