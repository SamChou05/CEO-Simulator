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
        const actFor = id => (type, payload) => new Promise((resolve,reject) => {
          window.calls.push([id,type,payload])
          window.respond = resolve
          window.fail = message => reject(new Error(message))
        })
        window.render = ({projects, enabled, active}) => flushSync(() => root.render(
          <Attention p={projects[active]} snapshot={{online:true,projects}} panel={{kind:'attention'}}
            act={actFor(projects[active].id)} actFor={enabled ? actFor : undefined} jump={() => {}} />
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
    'surfaces a stale server rejection without retrying',
    2,
    async ({ page, confirm, send, calls }) => {
      await confirm()
      await send.click()
      await page.evaluate(() => window.fail('Question was already answered elsewhere.'))
      await page.getByRole('alert').filter({ hasText: 'already answered elsewhere' }).waitFor()
      assert.equal((await calls()).length, 1)
    },
  )
})
