import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Project-local IDs, agent names and task titles deliberately collide.
const prefix = 'Private preface 🔎\r\n'
const text = '  **Exact** <button>Assign</button>\r\n[Link](https://outside.invalid) 🚦  '
const result = prefix + text + '\r\nPrivate suffix'
const digest = (s) => createHash('sha256').update(JSON.stringify(s)).digest('hex')
const assignment = { id: 't', worker: 'w', title: 'Check the contract', at: 200, deps: [] }
const attempt = { id: 'a', worker: 'w', turn: 'turn', status: 'completed', startedAt: 10, endedAt: 90 }
const source = {
  project: 'api',
  task: assignment.id,
  worker: assignment.worker,
  attempt: attempt.id,
  version: digest('version').slice(0, 32),
  digest: digest(result),
  start: prefix.length,
  end: prefix.length + text.length,
}
function projects() {
  const project = (id, task) => ({
    id,
    name: id === 'api' ? 'API' : 'Client',
    cwd: '/fixture/' + id,
    branch: 'main',
    messages: [],
    events: [],
    notes: [],
    issues: [],
    workers: [
      { id: 'w', name: 'Ari', codex: 'thread-' + id, role: 'Engineer', skin: 0, chat: [] },
      { id: 'other', name: 'Dev', role: 'Designer', skin: 1, chat: [] },
    ],
    tasks: [{ ...assignment, ...task }],
  })
  const copy = (id, status) =>
    project(id, {
      status,
      evidence: { kind: 'result', edited: false, text },
      handoff: { source: { ...source }, to: 'w', at: assignment.at, intent: id, hash: digest(id) },
    })
  return [
    project('api', {
      status: 'completed',
      result,
      attempts: [{ ...attempt }],
      assignmentVersion: source.version,
    }),
    copy('web', 'queued'),
    copy('ios', 'cancelled'),
    { ...copy('demo', 'queued'), demo: true },
  ]
}

test('result links require verified origins and navigate exclusively by project and task', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for result links')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.events = []
        const open = panel => window.events.push(panel)
        const jump = (project,id) => window.events.push({project,id})
        const unexpected = () => { throw Error('Unexpected mutation') }
        window.show = ([projects,index,links,panel,accounts]) => {
          const p = projects[index]
          flushSync(() => root.render(
            <Details p={p} panel={panel} snapshot={{projects,accounts}} open={open}
              openProjectTask={links ? jump : undefined} act={unexpected} />
          ))
          return document.querySelectorAll('button[aria-label^="Open original task"]').length
        }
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
  page.on('pageerror', (e) => errors.push(e.message))
  // Local secure origin for crypto.subtle. The fixture never contacts a server.
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="shade panel-task"><div class="modal"></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (data, index = 0, links = true, panel = { kind: 'task', id: 't' }, accounts) =>
    page.evaluate((args) => window.show(args), [data, index, links, panel, accounts])
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name })
  const send = button('Send to another project')
  const original = button(/^Open original task/)
  const outgoing = button(/^Open destination task/)
  const unavailable = page.getByText('Original unavailable or changed', { exact: true })
  const excerpt = page.locator('.rd-results code')
  const fits = async () =>
    assert.equal(
      await page
        .locator('.rd-body, .rd-results, .rd-results button, .rd-results code:visible')
        .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
      true,
    )

  const data = projects()
  const [api, web, ios, demo] = data
  await show([api, demo])
  assert.equal(await send.count(), 0)
  await show(data, 3)
  assert.equal(await page.locator('.rd-results').count(), 0)
  for (const change of [
    { attempts: [] },
    { result: 'Turn completed.' },
    { planOnly: true },
    { status: 'waiting' },
  ]) {
    await show([{ ...api, tasks: [{ ...api.tasks[0], ...change }] }, web])
    assert.equal(await send.count(), 0)
  }
  await show(data)
  await button(/queued.*fixture\/web/).waitFor()
  await button(/cancelled.*fixture\/ios/).waitFor()
  assert.equal(await outgoing.count(), 2)
  await fits()
  assert.deepEqual(await events(), [])
  await send.press('Enter')
  await button(/cancelled.*fixture\/ios/).press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'sendResult', id: 't' },
    { project: 'ios', id: 't' },
  ])
  ios.workers[0].archived = true
  await show(data)
  await button(/Ari · Archived.*cancelled.*fixture\/ios/).waitFor()

  // A binding attempt is not yet an accepted turn. Refreshing the live
  // status shouldn't lose focus or imply the excerpt was read.
  const target = web.tasks[0]
  web.tasks.push({ ...target, id: 'repeat', handoff: { ...target.handoff, intent: 'repeat' } })
  await show(data)
  await button(/#repeat.*queued/).press('Enter')
  assert.deepEqual(await events(), [{ project: 'web', id: 'repeat' }])
  web.tasks.pop()
  await show(data)
  await button(/fixture\/web/).focus()
  target.status = 'working'
  target.attempts = [{ id: 'b', worker: 'w', status: 'working' }]
  await show(data)
  await button(/starting.*fixture\/web/).waitFor()
  target.attempts[0].turn = 'confirmed'
  await show(data)
  await button(/working.*fixture\/web/).waitFor()
  assert.equal(await button(/fixture\/web/).evaluate((e) => e === document.activeElement), true)
  assert.doesNotMatch(await page.locator('.rd-results').innerText(), /read|received|acted on/i)
  ios.tasks[0].handoff.source.attempt = 'other'
  await show(data)
  assert.equal(await outgoing.count(), 1)

  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  web.name = 'Client'.repeat(25)
  target.title = 'X'.repeat(500)
  await show(data)
  await fits()
  await show(data, 1)
  await original.waitFor()
  api.workers[0].archived = true
  await show(data, 1)
  await button(/Open original task · API · Ari · Archived/).waitFor()
  await page.locator('.rd-results summary').press('Enter')
  assert.equal(await excerpt.textContent(), text)
  assert.equal(await page.locator('a, button:has-text("Assign")').count(), 0)
  assert.doesNotMatch(await page.locator('.rd-results').textContent(), /Private/)
  await fits()
  await original.press('Enter')
  assert.deepEqual(await events(), [{ project: 'api', id: 't' }])

  // Exact excerpt still matches, surrounding source changed. Drop the old
  // link synchronously, before its replacement digest has resolved.
  api.tasks[0].result += ' changed'
  assert.equal(await show(data, 1), 0)
  await unavailable.waitFor()
  assert.equal(await excerpt.textContent(), text)
  await show(data)
  assert.equal(await outgoing.count(), 0)
  api.tasks[0].result = result
  await show(data, 1)
  await original.waitFor()
  for (const invalid of [
    [...data, structuredClone(api)],
    [api, web, structuredClone(web)],
    [api, { ...web, workers: [] }],
    [api, { ...web, tasks: [{ ...target, worker: 'other' }] }],
    [{ ...api, tasks: [] }, web],
    [{ ...api, tasks: [{ ...api.tasks[0], assignmentVersion: 'changed' }] }, web],
    [{ ...api, demo: true }, web],
  ]) {
    await show(invalid, 1)
    await unavailable.waitFor()
    assert.equal(await original.count(), 0)
  }
  await show([api, { ...web, tasks: [target, structuredClone(target)] }], 1)
  await page.getByText('Item unavailable').waitFor()
  assert.equal(await original.count(), 0)
  assert.equal(await excerpt.count(), 0)
  target.evidence.text += ' edited'
  await show(data, 1)
  await unavailable.waitFor()
  assert.equal(await excerpt.textContent(), text + ' edited')
  target.evidence.text = text
  await show(data, 1, false)
  await page.getByText('Original task', { exact: true }).waitFor()
  assert.equal(await original.count(), 0)
  target.status = 'queued'
  await show(data, 1)
  assert.equal(await button('Reassign').count(), 0)
  await button(/^Edit$/).click()
  assert.equal(await page.getByRole('combobox', { name: /Assign to/ }).isDisabled(), true)
  const reference = page.getByRole('textbox', { name: 'Reference' })
  assert.equal(await reference.evaluate((el) => el.readOnly), true)
  assert.equal(await button('Remove reference').count(), 0)
  await show(data, 1, true, { kind: 'task', task: 't' })
  assert.equal(await reference.count(), 0)
  delete target.evidence
  await show(data, 1)
  await page.getByText('Result excerpt unavailable').waitFor()
  await unavailable.waitFor()
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])

  await t.test(
    'both links distinguish renamed agents and current profiles without changing addresses',
    async () => {
      const [api, web] = projects()
      const accounts = ['work', 'default'].map((id) => ({
        id,
        name: 'Studio',
        provider: 'codex',
        online: true,
        signedIn: true,
      }))
      const refresh = (index) => show([api, web], index, true, undefined, accounts)
      const owner = web.workers[0]
      owner.accountId = 'work'
      await refresh(0)
      await outgoing.waitFor()
      await outgoing.focus()
      owner.name = 'Dev'
      web.workers[1].name = '  DEV '
      web.workers.reverse()
      await refresh(0)
      assert.match(await outgoing.innerText(), /Client · Dev · w/)
      assert.match(await outgoing.innerText(), /Current profile · Codex · Studio #2/)
      assert.equal(await outgoing.evaluate((el) => el === document.activeElement), true)
      await fits()
      await button(/^Open destination task · Client · Dev · w .*Studio #2/).press('Enter')
      assert.deepEqual(await events(), [{ project: 'web', id: 't' }])

      web.tasks[0].attempts = [{ ...attempt, id: 'destination', turn: 'other-turn' }]
      web.tasks[0].status = 'failed'
      web.tasks[0].attempts[0].status = 'failed'
      await refresh(0)
      assert.match(await outgoing.innerText(), /Last turn used a different profile/)
      web.tasks[0].attempts[0].accountId = 'work'
      await refresh(0)
      assert.doesNotMatch(await outgoing.innerText(), /different profile/)

      api.workers[1].name = 'ari'
      accounts.reverse()
      await refresh(1)
      await original.waitFor()
      assert.match(await original.innerText(), /API · Ari · w/)
      assert.match(await original.innerText(), /Current profile · Codex · Studio #1/)
      assert.doesNotMatch(await original.innerText(), /differs/)
      await button(/^Open original task · API · Ari · w .*Studio #1/).press('Enter')
      assert.deepEqual(await events(), [{ project: 'api', id: 't' }])

      // A profile label is a live roster detail, not attribution of an earlier result.
      api.workers[0].accountId = 'work'
      await refresh(1)
      assert.match(await original.innerText(), /Current profile · Codex · Studio #2/)
      assert.match(await original.innerText(), /Result profile differs/)
      assert.match(await original.getAttribute('aria-label'), /Result profile differs/)
      accounts[1].provider = 'claude'
      accounts[1].name = 'Wrong profile'
      await refresh(1)
      assert.match(await original.innerText(), /Account mismatch/)
      assert.doesNotMatch(await page.locator('.rd-results').innerHTML(), /Private|Wrong profile/)
      await fits()
      web.tasks[0].worker = 'other'
      await refresh(1)
      await unavailable.waitFor()
      assert.equal(await original.count(), 0)
      await refresh(0)
      assert.equal(await outgoing.count(), 0)
      assert.deepEqual(await events(), [])
      assert.deepEqual(errors, [])
    },
  )

  await t.test('only an exact open destination hold labels its task link at 320px', async () => {
    const rows = projects()
    const [, web, ios, demo] = rows
    for (const project of [web, ios]) {
      const [task] = project.tasks
      task.status = 'waiting'
      task.resultBrief = {
        worker: task.worker,
        intent: task.handoff.intent,
        atReview: { revision: 1, decisions: [] },
      }
    }
    const hold = {
      id: 'move-brief:t',
      kind: 'decision change',
      worker: 'w',
      task: 't',
      at: 300,
      title: 'PRIVATE destination title',
      reason: 'PRIVATE destination reason',
    }
    demo.issues = [hold]
    const section = page.getByRole('region', { name: 'Assignments in other projects' })
    const destination = button(/^Open destination task.*fixture\/web/)
    const warning = /Shared guidance changed/
    async function check(labelled) {
      await show(rows)
      await destination.waitFor()
      const status = web.tasks[0].status
      const visible = await destination.innerText()
      assert.match(visible, new RegExp(status, 'i'))
      assert.equal(warning.test(visible), labelled, 'visible guidance label')
      assert.equal(await destination.and(button(new RegExp(status, 'i'))).count(), 1)
      assert.equal(await destination.and(button(warning)).count(), Number(labelled))
      assert.equal(await outgoing.and(button(warning)).count(), Number(labelled))
      assert.equal(await section.getByText(warning).count(), Number(labelled))
      assert.equal(await section.getByRole('button').count(), 3)
      assert.doesNotMatch(await section.innerHTML(), /PRIVATE/)
      await fits()
    }
    for (const wrong of [
      { task: 'another', id: 'move-brief:another' },
      { worker: 'other' },
      { id: 'decision-change:t' },
      { kind: 'review' },
      { closed: 'Resolved' },
    ]) {
      web.issues = [{ ...hold, ...wrong }]
      await check(false)
    }
    web.issues = [hold]
    web.activityStale = true
    await check(false)
    delete web.activityStale
    await check(true)
    await destination.press('Enter')
    assert.deepEqual(await events(), [{ project: 'web', id: 't' }])
    web.tasks[0].status = 'queued'
    await check(true)
    web.issues = []
    await check(false)
    web.tasks[0].status = 'cancelled'
    web.issues = [hold]
    await check(false)
    assert.deepEqual(await events(), [])
    assert.deepEqual(errors, [])
  })
})
