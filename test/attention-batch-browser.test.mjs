import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const title = 'Keep existing sign-in links valid?'
const answer = 'Keep the original expiry.\nApply the new policy only to new links.'

function project(count, id = 'garden') {
  const workers = Array.from({ length: count }, (_, i) => ({
    id: id + '-worker-' + i,
    name: ['Nova', 'Pip', 'Fern'][i] || 'Agent ' + (i + 1),
    role: 'Engineer',
    skin: i % 5,
    chat: [],
  }))
  const tasks = workers.map((w, i) => ({
    id: id + '-task-' + i,
    worker: w.id,
    title: 'Update the ' + w.name + ' client',
    context: 'Check the redirect for ' + w.name + '.',
    status: 'blocked',
    deps: [],
    at: Date.now() - 60_000 + i,
  }))
  const issues = tasks.map((task, i) => ({
    id: id + '-question-' + i,
    worker: task.worker,
    task: task.id,
    kind: 'question',
    title,
    reason: workers[i].name + ' has pending invites.',
    recommendation: 'Preserve links for ' + workers[i].name + '.',
    at: task.at,
  }))
  return { id, name: id, workers, tasks, issues, events: [], messages: [], notes: [] }
}

function overlappingProjects() {
  // Worker, task and issue IDs, timestamps and question text all collide.
  const shared = project(2, 'shared')
  return [
    { ...structuredClone(shared), id: 'api', name: 'Garden API' },
    { ...structuredClone(shared), id: 'web', name: 'Garden Web' },
    { ...structuredClone(shared), id: 'demo', name: 'Orbit Example', demo: true },
  ]
}

// A controlled promise lets the snapshot change before the action response.
// No Relay process, network access, user preferences or model calls.
async function bundle() {
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Attention from './src/attention/Attention'
        const root = createRoot(document.querySelector('.modal'))
        window.calls = []
        window.jumps = []
        const actFor = id => (type, payload) => new Promise((resolve,reject) => {
          window.calls.push([id,type,payload])
          window.respond = resolve
          window.fail = (message, receiptKey) => reject(Object.assign(new Error(message), { receiptKey }))
        })
        window.render = ({projects, enabled, active}) => flushSync(() => root.render(
          <Attention p={projects[active]} snapshot={{online:true,projects}} panel={{kind:'attention'}}
            act={actFor(projects[active].id)} actFor={enabled ? actFor : undefined} jump={(p,panel) => window.jumps.push([p.id,panel])} close={()=>root.render(null)} />
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (extension) => result.outputFiles.find((file) => file.path.endsWith(extension)).text
  return `<!doctype html><style>${output('.css')}</style>
    <div class="app"><div class="shade panel-attention"><div class="modal" role="dialog"></div></div></div>
    <script>${output('.js')}</script>`
}

test('sharing an answer across plain questions', { timeout: 35_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run attention browser checks')
  }
  t.after(() => browser.close())
  const html = await bundle()
  const origin = 'http://127.0.0.1:49195/'

  async function scenario(name, fixture, verify) {
    await t.test(name, async (child) => {
      const context = await browser.newContext()
      child.after(() => context.close())
      await context.route('**/*', (route) =>
        route.request().url() === origin
          ? route.fulfill({ contentType: 'text/html', body: html })
          : route.abort(),
      )
      const page = await context.newPage()
      page.setDefaultTimeout(3000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(origin)
      // A matching question in the active project must stay separate.
      const projects = Array.isArray(fixture) ? fixture : [project(1, 'elsewhere'), project(fixture)]
      const render = (enabled = true, active = 0) =>
        page.evaluate((data) => window.render(data), { projects, enabled, active })
      const calls = () => page.evaluate(() => window.calls)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const include = (name) => page.getByRole('checkbox', { name: 'Include ' + name, exact: true })
      const textbox = page.getByRole('textbox', { name: 'Shared answer' })
      const start = () => button('Answer together').click()
      const review = button('Review answer')
      const send = button('Send to 2 questions')
      const confirm = async () => {
        await start()
        await textbox.fill(answer)
        await review.click()
      }
      await render()
      await verify({
        page,
        projects,
        target: projects[1],
        render,
        calls,
        button,
        include,
        textbox,
        start,
        review,
        confirm,
        send,
      })
      assert.deepEqual(errors, [])
    })
  }

  await scenario(
    'routes identical questions only to the chosen live project or active demo',
    overlappingProjects(),
    async ({ page, projects, render, calls, button, textbox, start, review, send }) => {
      const dialog = page.getByRole('dialog')
      const rows = page.getByRole('button').filter({ hasText: title })
      const ids = projects[0].issues.map((i) => i.id)
      const expected = []
      for (const [active, chosen] of [
        [0, 1],
        [0, 0],
        [2, 2],
      ]) {
        await render(true, active)
        const target = projects[chosen]
        assert.equal(await rows.count(), target.demo ? 1 : 2)
        const visible = await dialog.innerText()
        for (const p of projects) assert.equal(visible.includes(p.name), !!p.demo === !!target.demo, p.name)
        await rows.filter({ hasText: target.name }).click()
        await start()
        assert.equal(await textbox.inputValue(), '')
        const reply = answer + '\nRoll out in phase ' + (chosen + 1) + '.'
        await textbox.fill(reply)
        await review.click()
        await send.waitFor()
        const summary = await dialog.innerText()
        for (const p of projects) assert.equal(summary.includes(p.name), p.id === target.id, p.name)
        assert.deepEqual(await calls(), expected)
        await send.click()
        expected.push([target.id, 'resolveGroup', { ids, title, answer: reply }])
        assert.deepEqual(await calls(), expected)
        await page.evaluate((resolved) => window.respond({ resolved, remaining: [] }), ids)
        await button('Done').click()
      }
      assert.deepEqual(await calls(), expected)
    },
  )

  await scenario(
    'same-name repositories keep distinct decision and answer labels even when only one has requests',
    overlappingProjects()
      .slice(0, 2)
      .map((p, i) => ({
        ...p,
        id: 'checkout-' + (i ? '22222222' : '11111111'),
        name: 'Garden client application',
        cwd: '/private/checkout/' + i,
      })),
    async ({ page, projects, target, render, calls, button, start, textbox, review, send }) => {
      const label = target.name + ' · 22222222'
      const rows = page.locator('.ac-preview')
      assert.equal(await rows.filter({ hasText: target.name + ' · 11111111' }).count(), 1)
      const chosen = rows.getByText(label, { exact: true })
      assert.ok(await chosen.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await chosen.click()
      await button(label).waitFor()
      assert.doesNotMatch(await page.getByRole('dialog').innerText(), /private\/checkout/)
      await button('Answer question · Nova').click()
      const ids = target.issues.map((i) => i.id)
      assert.deepEqual(await page.evaluate(() => window.jumps), [[target.id, { kind: 'issue', id: ids[0] }]])
      projects[0].issues = []
      await render()
      await chosen.waitFor()
      await start()
      const heading = page.locator('.ac-batch-title small')
      assert.equal(await heading.innerText(), label + ' · Answer together')
      await textbox.fill(answer)
      await review.click()
      assert.equal(await heading.innerText(), label + ' · Review answer')
      // The existing confirmation includes only the selected checkout.
      assert.doesNotMatch(await page.getByRole('dialog').innerText(), /private\/checkout\/0|11111111/)
      assert.equal(await page.getByText(target.cwd, { exact: true }).count(), 1)
      await send.click()
      assert.deepEqual(await calls(), [[target.id, 'resolveGroup', { ids, title, answer }]])
      await page.evaluate((resolved) => window.respond({ resolved, remaining: [] }), ids)
      await button('Done').waitFor()
      assert.equal(await heading.innerText(), label + ' · Shared answer')
    },
  )

  await scenario(
    'switching between live and demo discards an open confirmation without sending',
    overlappingProjects(),
    async ({ page, projects, render, calls, button, start, textbox, review, send }) => {
      const rows = page.getByRole('button').filter({ hasText: title })
      for (const [chosen, next] of [
        [1, 2],
        [2, 0],
      ]) {
        await rows.filter({ hasText: projects[chosen].name }).click()
        await start()
        assert.equal(await textbox.inputValue(), '')
        await textbox.fill(answer)
        await review.click()
        assert.ok(await send.isEnabled())
        await render(true, next)
        await button('Answer together').waitFor()
        assert.equal(await send.count(), 0)
        assert.equal(await page.getByText(answer, { exact: true }).count(), 0)
        assert.ok(!(await page.getByRole('dialog').innerText()).includes(projects[chosen].name))
        assert.deepEqual(await calls(), [])
      }
    },
  )

  await scenario(
    'confirms the exact subset and answer before a single project-scoped dispatch',
    3,
    async ({ page, target, calls, button, include, textbox, start, review, send }) => {
      await start()
      assert.equal(await page.getByRole('checkbox').count(), 3)
      for (const [i, w] of target.workers.entries()) {
        assert.ok(await include(w.name).isChecked())
        for (const text of [target.issues[i].reason, target.issues[i].recommendation, target.tasks[i].title])
          await page.getByText(text).first().waitFor()
      }
      await page.getByText('Task context').first().click()
      await page.getByText(target.tasks[0].context).waitFor()
      await textbox.fill('    ')
      assert.ok(await review.isDisabled())
      await textbox.fill(answer)
      await include('Pip').uncheck()
      await include('Fern').uncheck()
      assert.ok(await review.isDisabled())
      await include('Fern').check()
      await include('Nova').uncheck()
      await include('Nova').check()
      // A rapid second click on Review must not land on the send control.
      await review.dblclick()
      await send.waitFor()
      assert.deepEqual(await calls(), [])
      const summary = await page.getByRole('dialog').innerText()
      assert.match(summary, /Nova/)
      assert.match(summary, /Fern/)
      assert.doesNotMatch(summary, /Pip/)
      assert.equal(await page.getByText(answer, { exact: true }).textContent(), answer)
      await button('Edit answer').click()
      assert.equal(await textbox.inputValue(), answer)
      assert.equal(await include('Pip').isChecked(), false)
      await review.click()
      assert.deepEqual(await calls(), [])
      await send.dblclick()
      assert.deepEqual(await calls(), [
        ['garden', 'resolveGroup', { ids: ['garden-question-0', 'garden-question-2'], title, answer }],
      ])
      await page.evaluate(() =>
        window.respond({ resolved: ['garden-question-0', 'garden-question-2'], remaining: [] }),
      )
      await page.getByRole('status').filter({ hasText: '2 of 2 questions answered' }).waitFor()
      await button('Done').click()
      assert.equal((await calls()).length, 1)
    },
  )

  await scenario(
    'identical peer questions show both agents and retain exact routes through roster changes',
    3,
    async ({ page, target, render, calls, button }) => {
      const [asker, east, west] = target.workers
      const [task] = target.tasks
      const longName = 'SpecialistWithTheSameLongDisplayName'
      for (const w of target.workers) w.name = longName
      task.status = 'waiting'
      target.tasks = [task]
      target.messages = [east, west].map((w, index) => ({
        id: 'q' + index,
        task: task.id,
        from: asker.id,
        to: w.id,
        kind: 'question',
        state: 'received',
        at: task.at + 1,
        receivedAt: task.at + 2,
        text: title,
        remaining: 'PRIVATE',
      }))
      target.issues = target.messages.map((m, index) => ({
        id: 'peer' + index,
        task: task.id,
        worker: asker.id,
        kind: 'question',
        peerQuestion: true,
        message: m.id,
        title,
        reason: 'PRIVATE historical reason',
        at: task.at + 3,
        answerVersion: String(index).repeat(64),
      }))
      await render()
      const label = (index) => longName + ' · rker-0 asked ' + longName + ' · rker-' + index
      const card = (pair) => page.locator('.ac-preview').filter({ hasText: pair })
      const actions = () => page.evaluate(() => window.jumps.splice(0))
      assert.equal(await card(label(1)).count(), 1)
      assert.equal(await card(label(2)).count(), 1)
      await card(label(2)).press('Enter')
      const detail = page.locator('.ac-request')
      assert.ok((await detail.textContent()).includes(label(2)))
      assert.equal(await detail.getByText('Read full question').count(), 0)
      for (const m of target.messages) m.text = 'Which endpoint for ' + 'x'.repeat(112) + ' on ' + m.id + '?'
      for (const i of target.issues) i.title = target.messages[0].text.slice(0, 99) + '…'
      await render()
      await detail.getByText('Read full question').press('Enter')
      assert.match(await detail.innerText(), /on q1\?/)
      assert.doesNotMatch(await detail.innerText(), /on q0\?/)
      const send = button('Answer question · ' + label(2))
      await send.focus()
      target.workers.reverse()
      target.messages.reverse()
      target.issues.reverse()
      await render()
      assert.ok(await send.evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
      await button('View message · ' + label(2)).press('Enter')
      assert.deepEqual(await actions(), [
        ['garden', { kind: 'issue', id: 'peer1' }],
        ['garden', { kind: 'message', id: 'q1' }],
      ])
      assert.doesNotMatch(await page.locator('.ac-detail').textContent(), /PRIVATE/)
      assert.equal(await button('Answer together').count(), 0)
      await send.focus()
      await page.keyboard.down('Space')
      west.name = 'West'
      target.issues[0].answerVersion = 'd'.repeat(64)
      await render()
      await page.keyboard.up('Space')
      assert.deepEqual(await actions(), [])
      await page.setViewportSize({ width: 320, height: 568 })
      const compact = async () =>
        assert.ok(
          await page
            .locator('.ac-list,.ac-detail,.ac-preview,.ac-person')
            .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
        )
      await button('All requests').press('Enter')
      await compact()
      await card(label(1)).press('Enter')
      await compact()
      await button('Answer question · ' + label(1)).press('Space')
      await button('View message · ' + label(1)).press('Enter')
      assert.deepEqual(await actions(), [
        ['garden', { kind: 'issue', id: 'peer0' }],
        ['garden', { kind: 'message', id: 'q0' }],
      ])
      target.activityStale = true
      await render()
      assert.ok((await detail.textContent()).includes('Last reported · ' + label(1)))
      delete target.activityStale
      east.archived = true
      await render()
      await page.locator('.ac-detail').getByText('Question details unavailable').waitFor()
      assert.equal(await page.locator('.ac-actions').count(), 0)
      assert.deepEqual(await calls(), [])
    },
  )

  await scenario(
    'requires project routing and keeps permissions separate',
    2,
    async ({ page, target, render, button, calls }) => {
      await render(false)
      assert.equal(await button('Answer together').count(), 0)
      assert.equal(await page.getByRole('button', { name: /Answer question/ }).count(), 2)
      for (const issue of target.issues) issue.kind = 'permission'
      await render()
      await button('2 permissions').waitFor()
      await page.getByRole('button', { name: /^Review request/ }).waitFor()
      assert.equal(await button('Answer together').count(), 0)
      assert.deepEqual(await calls(), [])
    },
  )

  await scenario(
    'caps recipients at 25 and cancellation sends nothing',
    26,
    async ({ page, start, review, textbox, button, calls }) => {
      await start()
      await textbox.fill(answer)
      assert.ok(await review.isDisabled())
      assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
      const agents = await page.getByRole('checkbox', { name: /^Include / }).all()
      assert.equal(agents.length, 26)
      for (const box of agents.slice(0, 25)) await box.check()
      assert.ok(await review.isEnabled())
      assert.ok(await agents[25].isDisabled())
      await button('Cancel').click()
      await button('Answer together').waitFor()
      assert.deepEqual(await calls(), [])
    },
  )

  await scenario(
    'rejects a new question with the same title after confirmation',
    2,
    async ({ page, confirm, send, target, render, calls }) => {
      await confirm()
      assert.ok(await send.isEnabled())
      target.issues[1].id = 'replacement'
      await render()
      await page.getByRole('alert').filter({ hasText: 'These requests changed.' }).waitFor()
      assert.ok(await send.isDisabled())
      assert.deepEqual(await calls(), [])
    },
  )

  await scenario(
    'keeps partial delivery visible when a live update shrinks the group',
    2,
    async ({ page, confirm, send, target, render, calls, button }) => {
      await confirm()
      await send.click()
      assert.ok(await button('Sending…').isDisabled())
      assert.ok(await button('Cancel').isDisabled())
      target.issues[0].closed = answer
      target.tasks[0].status = 'working'
      await render()
      await page.evaluate(() =>
        window.respond({
          resolved: ['garden-question-0'],
          remaining: ['garden-question-1'],
          error: 'Connection lost during delivery.',
        }),
      )
      await page.getByRole('alert').filter({ hasText: 'Connection lost during delivery.' }).waitFor()
      await page.getByRole('status').filter({ hasText: '1 of 2 questions answered' }).waitFor()
      await page.getByRole('button', { name: /Pip.*Review/ }).waitFor()
      assert.equal(await page.getByRole('button', { name: /Retry|^Send to/, disabled: false }).count(), 0)
      assert.equal((await calls()).length, 1)
    },
  )

  await scenario(
    'checks the original subset in its own project after a lost report and live changes',
    3,
    async ({ page, projects, target, render, calls, button, include, textbox, start, review, send }) => {
      await page.setViewportSize({ width: 320, height: 660 })
      const versions = ['c', 'a', 'b'].map((c) => c.repeat(64))
      target.issues.forEach((issue, i) => (issue.answerVersion = versions[i]))
      await render(true, 1)
      await page.locator('.ac-preview').filter({ hasText: target.name }).click()
      await start()
      await include('Pip').uncheck()
      await textbox.fill(answer)
      await review.click()
      await send.click()
      const ids = [target.issues[0].id, target.issues[2].id]
      const payload = { ids, title, answer, expectedAnswerVersions: [...versions].sort() }
      const post = [target.id, 'resolveGroup', payload]
      const read = [target.id, 'readGroupAnswer', { ...payload, receiptKey: 'original-key' }]
      assert.deepEqual(await calls(), [post])
      // The same IDs are open in another project. All selected issues have
      // disappeared from the first project's active queue before the POST fails.
      projects[0] = { ...structuredClone(target), id: 'other', name: 'Other' }
      target.issues.forEach((i) => (i.closed = answer))
      target.workers[0].name = 'Renamed'
      await render()
      await page.evaluate(() => window.fail('Connection lost', 'original-key'))
      const check = button('Check saved answers')
      await check.waitFor()
      await page.getByText('Delivery unconfirmed').waitFor()
      assert.deepEqual(await calls(), [post])
      const panel = page.getByRole('region', { name: 'Answer together' })
      assert.doesNotMatch(await panel.innerText(), /Pip|Renamed|Other|original-key/)
      assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await check.press('Enter')
      assert.ok(await check.isDisabled())
      await check.evaluate((el) => el.click())
      await render(true, 1)
      assert.deepEqual(await calls(), [post, read])
      await page.evaluate(() =>
        window.respond({
          resolved: ['garden-question-0'],
          remaining: ['garden-question-2'],
          error: 'Stopped after first answer.',
        }),
      )
      await page.getByText('1 of 2 questions answered').waitFor()
      await page.getByRole('button', { name: /Nova.*Answered/ }).waitFor()
      await page.getByRole('button', { name: /Fern.*Review/ }).waitFor()
      assert.equal(await check.count(), 0)
      assert.equal(await send.count(), 0)
      assert.deepEqual(await calls(), [post, read])
    },
  )

  await scenario(
    'retries the affected project save without losing a shared answer receipt',
    2,
    async ({ page, projects, target, render, calls, button, confirm, send }) => {
      await page.setViewportSize({ width: 320, height: 660 })
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render(true, 1)
      await page.locator('.ac-preview').filter({ hasText: target.name }).click()
      await confirm()
      await send.click()
      const [post] = await calls()
      await page.evaluate(() => window.fail('Lost', 'original-key'))
      await button('Check saved answers').waitFor()
      target.issues.forEach((i) => (i.closed = answer))
      target.storageHold = { id: 'held', since: Date.now() }
      projects[0].storageHold = { id: 'held', since: Date.now() }
      await render()
      const region = page.getByRole('region', { name: 'Unsaved turn activity' })
      const retry = region.getByRole('button', { name: 'Retry save for ' + target.name })
      await retry.waitFor()
      assert.equal(await region.getByRole('button').count(), 1)
      assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await retry.click()
      assert.deepEqual(await calls(), [post, [target.id, 'retryStorage', { id: 'held' }]])
      await page.evaluate(() => window.respond(true))
      delete target.storageHold
      await render()
      await region.waitFor({ state: 'detached' })
      await button('Check saved answers').click()
      assert.deepEqual((await calls())[2], [
        target.id,
        'readGroupAnswer',
        { ...post[2], receiptKey: 'original-key' },
      ])
      await page.evaluate((resolved) => window.respond({ resolved, remaining: [] }), post[2].ids)
      await page.getByText('2 of 2 questions answered').waitFor()
      assert.equal((await calls()).length, 3)
    },
  )
  await scenario(
    'keeps unknown or malformed reads unconfirmed until an exact ordered receipt is found',
    2,
    async ({ page, target, render, calls, button, confirm, send }) => {
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      const [a, b] = target.issues.map((i) => i.id)
      await render()
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Lost', 'original-key'))
      const check = button('Check saved answers')
      async function unknown() {
        await page.getByText('Delivery unconfirmed').waitFor()
        assert.equal(await page.getByRole('button', { name: /Answered/ }).count(), 0)
        assert.equal(await send.count(), 0)
      }
      await unknown()
      await check.click()
      await page.evaluate(() => window.respond(null))
      await page.getByRole('alert').filter({ hasText: 'No saved report' }).waitFor()
      await unknown()
      await check.click()
      await page.evaluate(() => window.fail('Read failed', 'unrelated-key'))
      await page.getByRole('alert').filter({ hasText: 'Couldn’t check' }).waitFor()
      for (const invalid of [
        { resolved: [b], remaining: [a] },
        { resolved: [a], remaining: [a] },
        { resolved: [a], remaining: [] },
        { resolved: [a], remaining: ['foreign'] },
        { resolved: [a, b], remaining: [], error: {} },
      ]) {
        await check.click()
        await page.evaluate((value) => window.respond(value), invalid)
        await page.getByRole('alert').filter({ hasText: 'valid delivery report' }).waitFor()
        await unknown()
      }
      await check.click()
      await page.evaluate((resolved) => window.respond({ resolved, remaining: [] }), [a, b])
      await page.getByText('2 of 2 questions answered').waitFor()
      assert.equal(await check.count(), 0)
      const [post, ...reads] = await calls()
      assert.equal(post[1], 'resolveGroup')
      assert.equal(reads.length, 8)
      for (const read of reads)
        assert.deepEqual(read, [target.id, 'readGroupAnswer', { ...post[2], receiptKey: 'original-key' }])
    },
  )

  await scenario(
    'rejects a reordered direct report and does not offer checks for an unversioned dispatch',
    2,
    async ({ page, confirm, send, button, calls, target, render }) => {
      await confirm()
      await send.click()
      await page.evaluate(
        (resolved) => window.respond({ resolved, remaining: [] }),
        target.issues.map((i) => i.id).reverse(),
      )
      await page.getByText('Delivery unconfirmed').waitFor()
      await page.getByRole('alert').filter({ hasText: 'valid delivery report' }).waitFor()
      assert.equal(await button('Check saved answers').count(), 0)
      await button('Done').click()
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Connection lost', 'legacy-key'))
      await page.getByText('Delivery unconfirmed').waitFor()
      assert.equal(await button('Check saved answers').count(), 0)
      assert.equal((await calls()).length, 2)
      await button('Done').click()
      await render(true, 1)
      assert.equal(await page.getByRole('button', { name: /Open report/ }).count(), 0)
    },
  )

  await scenario(
    'restores the original report only in its own project after closing during send and check',
    3,
    async ({ page, projects, target, render, calls, button, start, textbox, include, review, send }) => {
      target.cwd = '/fixture/garden'
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render(true, 1)
      await start()
      await include('Pip').uncheck()
      await textbox.fill(answer)
      await review.click()
      await send.click()
      const [post] = await calls()
      const close = async () => {
        await button('Close').click()
        await button('Close').waitFor({ state: 'detached' })
      }
      await close()
      await page.evaluate(() => window.fail('Lost', 'original-key'))
      target.issues.forEach((issue) => (issue.closed = answer))
      target.workers[0].name = 'New name'
      projects[0].issues = [] // Reopen to Catch up with no remaining live questions.
      const open = page.getByRole('button', { name: /Open report/ })
      projects.push({ ...target, demo: true, id: 'sample' })
      for (const active of [0, 2]) {
        await render(true, active)
        assert.equal(await open.count(), 0)
      }
      const replacement = { ...target, cwd: '/different' }
      projects.push(replacement)
      await render(true, 1)
      assert.equal(await open.count(), 0)
      projects.pop()
      projects[1] = replacement
      await render(true, 1)
      assert.equal(await open.count(), 0)
      projects[1] = target
      await page.setViewportSize({ width: 320, height: 568 })
      await render(true, 1)
      await open.press('Enter')
      const previous = page.getByRole('region', { name: 'Previous shared answer' })
      assert.equal(await previous.locator('.ac-answer-copy').innerText(), answer)
      assert.match(await previous.innerText(), /Nova[\s\S]*Fern/)
      assert.doesNotMatch(await previous.innerText(), /Pip|New name|original-key/)
      assert.equal(await previous.getByRole('button', { name: /Nova|Fern|Send/ }).count(), 0)
      assert.ok(await previous.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.deepEqual(await calls(), [post])
      const check = button('Check saved answers')
      await check.click()
      const read = [target.id, 'readGroupAnswer', { ...post[2], receiptKey: 'original-key' }]
      assert.deepEqual(await calls(), [post, read])
      await close()
      await render(true, 1)
      await open.click()
      assert.equal(await check.isDisabled(), true)
      await page.evaluate(() => window.respond(null))
      await previous.getByText(/No saved report/).waitFor()
      await render(true, 0)
      assert.equal(await previous.count(), 0)
      assert.equal(await open.count(), 0)
      await render(true, 1)
      await open.click()
      await check.click()
      await page.evaluate(([a, b]) => window.respond({ resolved: [a], remaining: [b] }), post[2].ids)
      await previous.getByText('1 of 2 questions answered').waitFor()
      await previous.getByText('Nova').locator('..').getByText('Answered').waitFor()
      await button('Done').click()
      await close()
      await render(true, 1)
      assert.equal(await open.count(), 0)
      assert.deepEqual(await calls(), [post, read, read])
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
        /original-key|original expiry/,
      )
    },
  )

  for (const check of [false, true]) {
    await scenario(
      'a partial ' + (check ? 'lookup' : 'delivery') + ' finishing after close stays available until Done',
      2,
      async ({ page, target, render, calls, button, confirm, send }) => {
        target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
        await render(true, 1)
        await confirm()
        await send.click()
        if (check) {
          await page.evaluate(() => window.fail('Lost', 'partial'))
          await button('Check saved answers').click()
        }
        await button('Close').click()
        const [a, b] = (await calls())[0][2].ids
        await page.evaluate(
          ([a, b]) =>
            window.respond({
              resolved: [a],
              remaining: [b],
              error: 'Delivery stopped',
            }),
          [a, b],
        )
        target.issues[0].closed = answer
        await render(true, 1)
        const open = page.getByRole('button', { name: /1 of 2 answered.*Open report/ })
        await open.click()
        const report = page.getByRole('region', { name: 'Previous shared answer' })
        await report.getByText('Delivery stopped').waitFor()
        assert.deepEqual(await report.locator('p.ac-line').allTextContents(), [
          'NovaAnswered',
          'PipRemaining',
        ])
        assert.equal(await button('Check saved answers').count(), 0)
        await button('Done').click()
        assert.equal(await open.count(), 0)
        assert.deepEqual(
          (await calls()).map(([, type]) => type),
          check ? ['resolveGroup', 'readGroupAnswer'] : ['resolveGroup'],
        )
      },
    )
  }

  await scenario(
    'retains the current project save warning on both confirmed and reopened reports',
    2,
    async ({ page, projects, target, render, calls, button, confirm, send }) => {
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render(true, 1)
      await confirm()
      await send.click()
      target.storageHold = { id: 'held', since: Date.now() }
      projects[0].storageHold = { id: 'other', since: Date.now() }
      await render(true, 1)
      await page.evaluate(() => window.fail('Lost', 'saved'))
      await button('Done').click()
      await page.getByRole('button', { name: /Open report/ }).click()
      const retry = button('Retry save for ' + target.name)
      await retry.waitFor()
      await button('Check saved answers').click()
      await page.evaluate(
        (resolved) => window.respond({ resolved, remaining: [] }),
        target.issues.map((i) => i.id),
      )
      await page.getByText('2 of 2 questions answered').waitFor()
      assert.equal(await button('Retry save for elsewhere').count(), 0)
      await retry.click()
      assert.deepEqual((await calls())[2], [target.id, 'retryStorage', { id: 'held' }])
      await page.evaluate(() => window.respond(true))
      delete target.storageHold
      await render(true, 1)
      assert.equal(await retry.count(), 0)
      assert.equal((await calls()).length, 3)
    },
  )

  await scenario(
    'keeps a replacement review separate from an earlier report until explicit dismissal',
    2,
    async ({ page, target, render, calls, button, confirm, start, send, textbox }) => {
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render(true, 1)
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Lost', 'lost-key'))
      await button('Done').click()
      target.issues[0].answerVersion = 'f'.repeat(64)
      target.workers[0].name = 'Replacement'
      await render(true, 1)
      await start()
      assert.equal(await textbox.inputValue(), '')
      await textbox.fill('New draft')
      await button('Cancel').click()
      const open = page.getByRole('button', { name: /Open report/ })
      await open.click()
      await page.getByText('Nova', { exact: true }).waitFor()
      assert.equal(await textbox.count(), 0)
      await button('Done').click()
      await open.click()
      await button('Dismiss report').click()
      assert.equal(await open.count(), 0)
      await start()
      assert.equal(await textbox.inputValue(), 'New draft')
      assert.equal((await calls()).length, 1)
    },
  )

  await scenario(
    'same-title reports stay separate across replacement questions and out-of-order checks',
    2,
    async ({ page, target, render, calls, button, start, send, textbox, review }) => {
      for (const version of ['a', 'b']) {
        target.issues.forEach((issue, i) => (issue.answerVersion = (version + i).repeat(32)))
        await render(true, 1)
        await start()
        await textbox.fill('Direction ' + version)
        await review.click()
        await send.click()
        await page.evaluate((key) => window.fail('Lost', key), version + '-key')
        await button('Done').click()
      }
      const open = page.getByRole('button', { name: /Open report/ })
      assert.equal(await open.count(), 2)
      await open.last().click()
      const copy = page.locator('.ac-answer-copy')
      assert.equal(await copy.innerText(), 'Direction a')
      await button('Check saved answers').click()
      await button('Done').click()
      await open.first().click()
      const [first, second, read] = await calls()
      assert.equal(second[1], 'resolveGroup')
      assert.deepEqual(read, [target.id, 'readGroupAnswer', { ...first[2], receiptKey: 'a-key' }])
      await page.evaluate((resolved) => window.respond({ resolved, remaining: [] }), first[2].ids)
      assert.equal(await copy.innerText(), 'Direction b')
      await button('Dismiss report').click()
      await open.waitFor({ state: 'detached' })
      assert.equal((await calls()).length, 3)
    },
  )

  await scenario(
    'a late read cannot replace a new draft after Done',
    2,
    async ({ page, target, render, confirm, send, button, start, textbox, calls }) => {
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render()
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Lost', 'receipt'))
      await button('Check saved answers').click()
      await button('Done').click()
      await start()
      await textbox.fill('Fresh draft')
      await page.evaluate(
        (resolved) => window.respond({ resolved, remaining: [] }),
        target.issues.map((i) => i.id),
      )
      await render()
      assert.equal(await textbox.inputValue(), 'Fresh draft')
      assert.equal(await button('Check saved answers').count(), 0)
      assert.deepEqual(
        (await calls()).map(([, type]) => type),
        ['resolveGroup', 'readGroupAnswer'],
      )
    },
  )

  await scenario(
    'surfaces a stale server rejection without retrying',
    2,
    async ({ page, confirm, send, calls, target, render, button }) => {
      target.issues.forEach((issue, i) => (issue.answerVersion = String(i).repeat(64)))
      await render()
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Question was already answered elsewhere.'))
      await page.getByRole('alert').filter({ hasText: 'already answered elsewhere' }).waitFor()
      assert.equal(await button('Check saved answers').count(), 0)
      assert.equal((await calls()).length, 1)
    },
  )
})
