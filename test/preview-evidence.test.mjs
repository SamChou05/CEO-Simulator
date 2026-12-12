import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const home = 'http://127.0.0.1:49305/'
const app = 'http://127.0.0.1:49306/dialog?qa=ORCHID'
const checks = 'relay:preview:checks:Garden'
const templates = 'relay:templates:Garden'
const goal = 'Keep the Save button in view'
const instruction = 'Preserve the keyboard shortcuts.'
const note = 'Save is clipped on the right.'
const stored = {
  id: 'private-check-id',
  worker: 'b',
  expected: 'Visible button',
  actual: 'Partly clipped',
  steps: 'Open the cart and tap Save.',
  annotation: {
    id: 1,
    label: 'Save',
    note,
    url: app,
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 290, y: 30, width: 100, height: 50 },
  },
  before: { id: 'private-photo-id', addedAt: 1 },
  result: {
    status: 'fail',
    at: 1000,
    actual: 'Still clipped',
    image: { id: 'private-result-image', addedAt: 1000 },
  },
}
const legacy = {
  id: 'old',
  name: 'Keyboard QA',
  title: goal,
  context: instruction,
  expected: 'One keyboard regression test',
  files: '',
  review: true,
}

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    write: false,
    bundle: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: 'memory',
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import Preview from './src/preview/Preview'
        import { Details } from './src/Details'
        const source = { kind: 'preview', worker: 'b' }
        const workers = ['Ari', 'Bo'].map((name, skin) => ({
          id: skin ? 'b' : 'a',
          name,
          skin,
          role: 'Developer',
          chat: [],
          cwd: '/fixture/' + name,
        }))
        window.posts = []
        function Stack() {
          const [panel, open] = useState()
          const [tasks, setTasks] = useState([])
          const [archived, archive] = useState()
          const [preview, showPreview] = useState(true)
          window.archive = archive
          window.tasks = tasks
          window.setTasks = setTasks
          window.openOrdinary = () => open({ kind: 'task', worker: 'a' })
          const p = {
            id: 'Garden',
            name: 'Garden',
            cwd: '/fixture',
            branch: 'main',
            paused: true,
            tasks,
            workers: workers.map((w) => ({ ...w, archived: w.id === archived })),
            events: [],
            issues: [],
            notes: [],
            messages: [],
          }
          async function act(type, data) {
            window.posts.push({ type, data })
            if (window.hold) await new Promise((resolve) => (window.finish = resolve))
            const id = 'saved-' + window.posts.length
            setTasks((items) => [...items, { ...data, id, status: 'queued', at: 5 }])
            return id
          }
          const close = () => open(undefined)
          const props = { p, open, close, act, snapshot: { online: false, projects: [p] } }
          return (
            <>
              <div hidden={!!panel}>
                {preview ? (
                  <Preview {...props} panel={source} close={() => showPreview(false)} />
                ) : (
                  <button onClick={() => showPreview(true)}>Reopen Preview</button>
                )}
              </div>
              {panel && (
                <>
                  <button onClick={close}>Back</button>
                  <Details {...props} panel={panel} parentPanel={source} />
                </>
              )}
            </>
          )
        }
        createRoot(document.querySelector('main')).render(<Stack />)
      `,
    },
  })
  return (
    '<!doctype html><main></main><script>' +
    outputFiles.find((f) => f.path.endsWith('.js')).text +
    '</script>'
  )
}

async function setup(t, browser, html) {
  const context = await browser.newContext({ offline: true })
  const errors = []
  const loads = []
  context.setDefaultTimeout(5000)
  context.on('weberror', (err) => errors.push(err.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: html })
    if (url === home + 'peer') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (url === app) {
      loads.push(url)
      return route.fulfill({ contentType: 'text/html', body: '<button>Save</button>' })
    }
    if (url.startsWith(home) && route.request().resourceType() === 'image')
      return route.fulfill({ status: 204 })
    errors.push(url)
    return route.abort()
  })
  const peer = await context.newPage()
  await peer.goto(home + 'peer')
  const update = (check) =>
    peer.evaluate(([key, row]) => localStorage.setItem(key, JSON.stringify([row])), [checks, check])
  await update(stored)
  await peer.evaluate(([key, row]) => localStorage.setItem(key, JSON.stringify([row])), [templates, legacy])
  const page = await context.newPage()
  await page.goto(home)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('.rd-form [name=' + name + ']')
  const read = (key) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const posts = () => page.evaluate(() => window.posts)
  const draft = async () => {
    await button('Checks').click()
    await button('Draft feedback for Save').click()
    await field('title').waitFor()
  }
  const send = async () => {
    await button('Assign task').click()
    await field('title').waitFor({ state: 'detached' })
    const sent = await posts()
    assert.equal(sent.length, 1)
    assert.equal(sent[0].type, 'task')
    assert.doesNotMatch(
      JSON.stringify(sent),
      /private-check-id|private-photo-id|private-result-image|previewCheck|\/fixture/,
    )
    return sent[0].data
  }
  return { page, button, field, read, posts, draft, send, loads, update }
}

test('Preview separates untrusted reproduction notes from authored task content', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview evidence tests')
  }
  t.after(() => browser.close())
  const html = await bundle()
  const open = (t) => setup(t, browser, html)

  await t.test('saved check, previous template, save as new, assign with exact reference', async (t) => {
    const { page, button, field, read, posts, draft, send, loads } = await open(t)
    await draft()
    assert.equal(await field('context').inputValue(), '')
    assert.equal(await field('title').inputValue(), '')
    const ref = await field('evidence').inputValue()
    for (const value of [
      note,
      stored.steps,
      stored.expected,
      stored.actual,
      app,
      '390 × 844',
      stored.result.actual,
    ])
      assert.ok(ref.includes(value), value)
    await page.getByText(/Preview · Untrusted/).waitFor()
    await page.getByLabel('Task template').selectOption('old')
    await button('Use template').click()
    assert.equal(await field('review').isChecked(), false)
    await button('Replace fields').click()
    assert.equal(await field('review').isChecked(), true)
    assert.equal(await field('context').inputValue(), instruction)
    assert.equal(await field('evidence').inputValue(), ref)
    const typed = instruction + ' Include a keyboard regression.'
    await field('context').fill(typed)
    await button('Save as new').click()
    await page.getByPlaceholder('Name this template').fill('Follow-up')
    await button('Save template').click()
    const [added, previous] = await read(templates)
    assert.deepEqual(previous, legacy)
    assert.equal(added.context, typed)
    assert.doesNotMatch(
      JSON.stringify(added),
      /evidence|private-|ORCHID|Clipped|previewCheck|Steps to reproduce/i,
    )
    assert.deepEqual(await posts(), [])
    const data = await send()
    assert.deepEqual(data.evidence, { kind: 'preview', edited: false, text: ref })
    assert.equal(data.context, typed)
    assert.equal(data.worker, 'b')
    assert.equal((await read(checks))[0].taskId, 'saved-1')
    assert.deepEqual(loads, [])
    await page.evaluate(() => window.openOrdinary())
    await page.getByLabel('Task template').selectOption(added.id)
    await button('Use template').click()
    await button('Replace fields').click()
    assert.equal(await field('evidence').count(), 0)
    assert.equal(await field('context').inputValue(), typed)
    assert.equal((await posts()).length, 1)
  })

  await t.test('direct annotation drafts editable evidence and no local check link', async (t) => {
    const { page, button, field, read, posts, send } = await open(t)
    await page.getByLabel('Dev server URL').fill(app)
    await button('Load').click()
    await button('Annotate').click()
    await button('Enter coordinates').click()
    await page.getByLabel('Label', { exact: true }).fill('Save')
    await page.getByLabel('Reproduction notes').fill(note)
    await button('Save note').click()
    await button('Draft task (1)').click()
    assert.equal(await field('context').inputValue(), '')
    const ref = await field('evidence').inputValue()
    assert.ok(ref.includes(app) && ref.includes(note))
    const edited = ref.replace(app, 'Local cart')
    await field('evidence').fill(edited)
    await page.getByText(/Preview · Untrusted · Edited/).waitFor()
    await field('title').fill(goal)
    await field('context').fill(instruction)
    assert.deepEqual(await posts(), [])
    const data = await send()
    assert.equal(data.context, instruction)
    assert.deepEqual(data.evidence, { kind: 'preview', edited: true, text: edited })
    assert.doesNotMatch(JSON.stringify(data), /ORCHID/)
    assert.equal((await read(checks))[0].taskId, undefined)
  })

  await t.test('explicit removal survives Back and never links the ordinary task', async (t) => {
    const { button, field, draft, read, send } = await open(t)
    await draft()
    await field('title').fill(goal)
    await field('context').fill(instruction)
    await button('Remove reference').click()
    await button('Back').click()
    await button('Draft feedback for Save').click()
    await field('title').waitFor()
    assert.equal(await field('evidence').count(), 0)
    assert.equal(await field('context').inputValue(), instruction)
    const data = await send()
    assert.equal(data.evidence ?? null, null)
    assert.equal(data.context, instruction)
    assert.doesNotMatch(JSON.stringify(data), /ORCHID|Still clipped|Steps to reproduce/)
    assert.equal((await read(checks))[0].taskId, undefined)
  })

  await t.test('archiving a target never silently redirects the draft', async (t) => {
    const { page, button, field, draft, send, read, posts } = await open(t)
    await draft()
    await field('title').fill(goal)
    const owner = page.getByRole('combobox', { name: /Assign to/ })
    const ref = await field('evidence').inputValue()
    assert.equal(await owner.inputValue(), 'b')
    await page.evaluate(() => window.archive('b'))
    await page.getByRole('option', { name: /Agent unavailable/ }).waitFor({ state: 'attached' })
    assert.equal(await owner.inputValue(), '')
    assert.ok(await button('Assign task').isDisabled())
    await field('title').evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await posts(), [])
    await owner.selectOption('a')
    const data = await send()
    assert.equal(data.worker, 'a')
    assert.equal(data.evidence.text, ref)
    const [local] = await read(checks)
    assert.equal(local.worker, 'b')
    assert.equal(local.taskId, 'saved-1')
    await page.getByText('Steps and results', { exact: true }).click()
    await page.getByText('Assigned to Ari', { exact: true }).waitFor()
    assert.equal(await button('Open linked task · ' + goal).getAttribute('title'), 'Task saved-1')
    await page.getByText('New feedback creates a separate assignment for Ari.', { exact: true }).waitFor()
    await button('Draft feedback for Save').click()
    assert.equal(await owner.inputValue(), 'a')
    assert.equal(await field('title').inputValue(), '')
    assert.equal(await field('evidence').inputValue(), ref)
    assert.equal((await posts()).length, 1)
  })

  await t.test(
    'a failed run stays traceable across two follow-ups, a retry and a reassignment',
    async (t) => {
      const { page, button, draft, field, send, read, posts, loads, update } = await open(t)
      await draft()
      await field('title').fill(goal)
      await send()
      const run = {
        id: 'old-attempt',
        turn: 'original-turn',
        worker: 'b',
        cwd: '/fixture/Bo',
        status: 'completed',
        after: { branch: 'cart', revision: 'c'.repeat(40) },
      }
      const [first] = await page.evaluate(() => window.tasks)
      const original = { ...first, status: 'completed', assignmentVersion: 'v1', attempts: [run] }
      await page.evaluate((task) => window.setTasks([task]), original)
      await button('Retest Save').click()
      await page.getByText('Bo · Turn original-turn').waitFor()
      await button('Open preview').click()
      await page.frameLocator('iframe').frameLocator('iframe').getByText('Save').waitFor()
      await page.getByLabel('Retest notes').fill('Still clipped on mobile')
      await button('Fail').click()
      await page.locator('[data-result=fail]').waitFor()
      const [observed] = await read(checks)
      assert.equal(observed.result.receipt.task, first.id)

      for (const title of ['Adjust padding', 'Recheck the fix']) {
        await button('Draft feedback for Save').click()
        assert.match(await field('evidence').inputValue(), /Previous manual result · FAIL/)
        await page.getByRole('combobox', { name: /Assign to/ }).selectOption('a')
        await field('title').fill(title)
        await button('Assign task').click()
        await field('title').waitFor({ state: 'detached' })
      }
      const [, second, third] = await page.evaluate(() => window.tasks)
      const [linked] = await read(checks)
      assert.equal(linked.taskId, third.id)
      assert.deepEqual(linked.earlierTaskIds, [second.id, first.id])
      assert.deepEqual(linked.result, observed.result)
      assert.doesNotMatch(
        JSON.stringify(await posts()),
        /saved-[123]|old-attempt|original-turn|\/fixture|private-/,
      )

      const renamed = { ...original, title: 'Edited task', worker: 'a', assignmentVersion: 'v2' }
      const fix = { ...run, worker: 'a', cwd: '/fixture/Ari' }
      const latest = {
        ...third,
        status: 'completed',
        assignmentVersion: 'v3',
        attempts: [
          { ...fix, id: 'first-try', turn: 'intermediate-turn' },
          { ...fix, id: 'retry', turn: 'new-turn' },
        ],
      }
      await page.reload()
      await page.evaluate((tasks) => window.setTasks(tasks), [renamed, second, latest])
      await button('Checks').click()
      await page.getByText('Previous · Failed').waitFor()
      await button('Edit check Save').click()
      assert.equal(await page.getByLabel('Assign to').inputValue(), 'a')
      await button('Save check').click()
      await page.getByText('Steps and results').click()
      await page.getByText('Recorded run · Task saved-1').waitFor()
      await page.getByText('Bo · Turn original-turn').waitFor()
      await page.getByText('The serving revision was not verified.').waitFor()
      await button('Open linked task · Recheck the fix').waitFor()
      await button('Open earlier task · Adjust padding').waitFor()
      await button('Open recorded task · Edited task').click()
      await page.getByText(/Manual fail · Turn original-turn/).waitFor()
      assert.equal(await button('Retest fix').count(), 0)
      await button('View current task').click()
      await button('Retest fix').waitFor()
      await button('Back').click()
      // A pre-history checklist only has the recording task in its last receipt.
      await update({ ...linked, earlierTaskIds: undefined })
      await button('Open earlier task · Adjust padding').waitFor({ state: 'detached' })
      await button('Retest Save').click()
      await page.getByText('Ari · Turn new-turn').waitFor()
      await page.getByText('This result belongs to an earlier run.').waitFor()
      assert.deepEqual(loads, [app])
      await button('Open preview').click()
      await button('Pass').click()
      await page.locator('[data-result=pass]').waitFor()
      const [passed] = await read(checks)
      assert.equal(passed.result.receipt.attempt, 'retry')
      assert.deepEqual(passed.earlierTaskIds, [first.id])
    },
  )

  await t.test('an archived linked recipient requires an explicit new choice', async (t) => {
    const { page, button, field, draft, send, read, posts } = await open(t)
    await draft()
    const owner = page.getByRole('combobox', { name: /Assign to/ })
    await owner.selectOption('a')
    await field('title').fill(goal)
    const first = await send()
    assert.equal(first.worker, 'a')
    await page.evaluate(() => window.archive('a'))
    await page
      .getByText('Linked agent unavailable. Choose an active agent in the next draft.', { exact: true })
      .waitFor()
    await button('Draft feedback for Save').click()
    await page.getByRole('option', { name: /Agent unavailable/ }).waitFor({ state: 'attached' })
    assert.equal(await owner.inputValue(), '')
    await field('title').fill('Check the same cart on mobile')
    assert.ok(await button('Assign task').isDisabled())
    await owner.selectOption('b')
    assert.ok(await button('Assign task').isEnabled())
    assert.equal((await posts()).length, 1)
    assert.equal((await read(checks))[0].taskId, 'saved-1')
  })

  await t.test('a newer check blocks stale links but removal permits separate work', async (t) => {
    const { page, button, field, draft, send, read, posts, update } = await open(t)
    await draft()
    await field('title').fill(goal)
    await field('context').fill(instruction)
    const changed = { ...stored, actual: 'Newer observation' }
    await update(changed)
    await button('Assign task').click()
    await page.getByText(/This preview check changed/).waitFor()
    assert.deepEqual(await posts(), [])
    await button('Remove reference').click()
    assert.equal(await page.getByText(/This preview check changed/).count(), 0)
    const data = await send()
    assert.equal(data.context, instruction)
    assert.equal(data.evidence ?? null, null)
    assert.deepEqual(await read(checks), [changed])
  })

  async function pending(t, unmount) {
    const session = await open(t)
    const { page, button, field, draft } = session
    await draft()
    await field('title').fill(goal)
    await page.evaluate(() => {
      window.hold = true
    })
    await button('Assign task').click()
    await page.waitForFunction(() => !!window.finish)
    if (unmount) {
      await button('Back').click()
      await button('Close preview').click()
      await button('Reopen Preview').waitFor()
    }
    async function finish() {
      await page.evaluate(() => window.finish())
      await page.waitForFunction(() => window.tasks.length === 1)
      await field('title').waitFor({ state: 'detached' })
      assert.equal((await session.posts()).length, 1)
    }
    return { ...session, finish }
  }

  await t.test('a late receipt still links its exact check after Preview closes', async (t) => {
    const { page, button, read, finish } = await pending(t, true)
    await finish()
    await button('Reopen Preview').click()
    await button('Checks').click()
    await page.getByText('Steps and results', { exact: true }).click()
    await button('Open linked task · ' + goal).waitFor()
    await page.reload()
    assert.equal((await read(checks))[0].taskId, 'saved-1')
  })

  for (const closed of [false, true]) {
    await t.test(
      'late assignment cannot replace a concurrent retest with Preview ' + (closed ? 'closed' : 'open'),
      async (t) => {
        const { finish, read, update } = await pending(t, closed)
        const changed = { ...stored, result: { status: 'pass', at: 3000, actual: 'Visible now' } }
        await update(changed)
        await finish()
        assert.deepEqual(await read(checks), [changed])
      },
    )
  }
})
