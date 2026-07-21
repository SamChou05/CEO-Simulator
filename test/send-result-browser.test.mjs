import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { sendResult } from '../server/send-result.mjs'

const goal = 'Update client'
const expected = 'Add contract tests'
const prefix = 'Private preface\r\n'
const excerpt = '  Accepted 💡\r\n<raw>  '
const result = prefix + excerpt + '\r\nPrivate appendix'
const version = (text) => createHash('sha256').update(JSON.stringify(text)).digest('hex')
function project(id) {
  return {
    id,
    name: id === 'a' ? 'API' : 'Client',
    branch: 'main',
    cwd: '/fixture/' + id,
    paused: true,
    brief: { goals: 'Private brief', constraints: '', conventions: '' },
    tasks: [],
    messages: [],
    events: [],
    notes: [],
    issues: [],
    workers: [{ id: 'same', name: 'Ali', skin: 0, role: 'Engineer', codex: 'thread-' + id, chat: [] }],
  }
}
async function fixture(t, browser, output, width = 1200) {
  const from = project('a')
  const target = project('b')
  const other = project('c')
  const source = {
    id: 'job',
    title: 'Publish API design',
    at: 1,
    worker: 'same',
    status: 'completed',
    deps: [],
    result,
    context: 'Private source context',
    expected: 'Publish',
    attempts: [
      {
        id: 'attempt',
        worker: 'same',
        status: 'completed',
        turn: 'turn',
        cwd: from.cwd,
        startedAt: 1,
        endedAt: 2,
        shared: true,
      },
    ],
  }
  source.assignmentVersion = assignmentVersion(source)
  from.tasks.push(source)
  target.workers[0].cwd = '/fixture/b-isolated'
  target.workers.push({ ...target.workers[0], id: 'retired', archived: true, codex: 'old' })
  const projects = [
    from,
    target,
    other,
    { ...project('demo'), demo: true },
    { ...project('alias'), cwd: from.cwd },
  ]
  const relay = { projects, archiving: new WeakSet(), store: { save() {} }, changed() {}, pump() {} }
  const state = { online: true, signedIn: true, projects }
  const page = await browser.newPage({ offline: true, viewport: { width, height: 740 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const actions = []
  const control = {}
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: state })
    const command = path === '/api/action' && req.postDataJSON()
    if (command.type !== 'sendResult') {
      errors.push(command.type || path)
      return route.abort()
    }
    actions.push(command)
    if (control.reject) return route.abort()
    try {
      const receipt = sendResult(relay, command)
      if (control.hold) await control.hold.promise
      if (control.drop) return route.abort()
      return route.fulfill({ json: { result: receipt } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const label = (name) =>
    modal.getByRole(name.startsWith('Destination') ? 'combobox' : 'textbox', { name, exact: true })
  const assign = button('Assign task')
  const review = button('Review assignment')
  const text = label('Source result')
  const open = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((s) => {
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (value) => fn({ data: JSON.stringify(value) })
          window.publish(s)
        }
        close() {}
      }
    }, state)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(source.title)
    await page
      .getByRole('option', { name: /Publish API design/ })
      .first()
      .click()
    await button('Send to another project').click()
    await text.waitFor()
  }
  const publish = () => page.evaluate((s) => window.publish(s), state)
  const choose = async () => {
    await label('Destination project').selectOption(target.id)
    assert.equal(await label('Destination agent').inputValue(), '')
    await label('Destination agent').selectOption('same')
    await label('Goal').fill(goal)
    await label('Expected result').fill(expected)
  }
  const whole = async () => {
    await button('Use full result').click()
    await choose()
    await review.click()
  }
  await open()
  return {
    page,
    modal,
    button,
    label,
    assign,
    review,
    text,
    open,
    choose,
    whole,
    publish,
    actions,
    control,
    from,
    target,
    other,
    source,
  }
}

test('explicit cross-project result assignment in the real panel', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run result handoff tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const setup = (t, width) => fixture(t, browser, output, width)

  await t.test('repeated agent names keep their distinguishing IDs through review and receipt', async (t) => {
    const f = await setup(t)
    f.target.workers.push({ ...f.target.workers[0], id: 'another-id', codex: 'another-thread' })
    await f.publish()
    await f.whole()
    await f.modal.getByText('Ali · same', { exact: true }).waitFor()
    await f.button('Assign task').click()
    await f.button('Open assigned task').waitFor()
    await f.modal.getByText('Ali · same', { exact: true }).waitFor()
  })

  await t.test(
    'keyboard selection retains exact CRLF and emoji, sends only reviewed fields once',
    async (t) => {
      const f = await setup(t, 340)
      const { text, modal, label, button, page, actions, control } = f
      assert.equal(await text.getAttribute('readonly'), '')
      assert.equal(await label('Destination project').inputValue(), '')
      assert.deepEqual(
        await label('Destination project')
          .locator('option')
          .evaluateAll((items) => items.map((item) => item.value)),
        ['', 'b', 'c'],
      )
      assert.ok(await label('Destination agent').isDisabled())
      assert.ok(await f.review.isDisabled())
      await button('Use selection').click()
      await modal.getByText(/nonblank/).waitFor()
      const span = async (start, end) =>
        text.evaluate((el, [a, b]) => el.setSelectionRange(a, b), [start, end])
      const offset = prefix.replaceAll('\r', '').length
      const emoji = offset + excerpt.indexOf('💡')
      await span(emoji, emoji + 1)
      await button('Use selection').click()
      assert.equal(await button('Change excerpt').count(), 0)
      await span(offset, offset + excerpt.replaceAll('\r', '').length)
      await button('Use selection').press('Enter')
      await f.choose()
      assert.ok(await modal.getByRole('checkbox', { name: /review the result/ }).isChecked())
      await f.review.press('Enter')
      await f.assign.waitFor()
      assert.equal(await modal.locator('pre').textContent(), excerpt)
      assert.match(await modal.innerText(), /b-isolated/)
      assert.doesNotMatch(await modal.innerText(), /Private/)
      assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
      assert.deepEqual(actions, [])
      control.hold = Promise.withResolvers()
      await f.assign.press('Enter')
      await button('Assigning…').waitFor()
      assert.ok(await button('Edit').isDisabled())
      await page.keyboard.press('Enter')
      control.hold.resolve()
      await button('Open assigned task').waitFor()
      assert.equal(actions.length, 1)
      const { intent, key, ...rest } = actions[0]
      assert.ok(intent && key)
      assert.deepEqual(rest, {
        type: 'sendResult',
        project: 'a',
        source: {
          task: 'job',
          worker: 'same',
          attempt: 'attempt',
          version: f.source.assignmentVersion,
          digest: version(result),
          start: prefix.length,
          end: prefix.length + excerpt.length,
        },
        destination: 'b',
        to: 'same',
        title: goal,
        expected,
        review: true,
        prior: [],
      })
      assert.equal(f.target.tasks[0].evidence.text, excerpt)
      assert.deepEqual(f.other.tasks, [])
      assert.ok((await modal.innerText()).includes(f.target.tasks[0].id))
      await button('Open assigned task').click()
      await modal.getByText(goal, { exact: true }).first().waitFor()
      assert.equal(await page.evaluate(() => sessionStorage.getItem('relay:sendResult')), null)
    },
  )

  await t.test('another tab forces explicit repeat review, including cancelled assignments', async (t) => {
    const f = await setup(t)
    await f.whole()
    await f.assign.waitFor()
    const previous = {
      ...f.source,
      status: 'cancelled',
      title: 'Previously sent',
      handoff: {
        to: 'same',
        source: { project: f.from.id, task: 'job', attempt: 'attempt' },
      },
    }
    f.target.tasks.push({ ...previous, id: 'z' }, { ...previous, id: 'd' })
    await f.publish()
    await f.review.waitFor()
    assert.equal(await f.label('Goal').inputValue(), goal)
    assert.ok(await f.modal.getByText(/prior assignments changed/).isVisible())
    await f.modal.getByRole('checkbox', { name: /review the result/ }).uncheck()
    await f.review.click()
    assert.deepEqual(f.actions, [])
    assert.equal(await f.modal.getByText('Previously sent', { exact: true }).count(), 2)
    assert.match(await f.modal.innerText(), /Cancelled/)
    await f.button('Assign again').click()
    await f.button('Open assigned task').waitFor()
    assert.deepEqual(f.actions[0].prior, ['d', 'z'])
    assert.equal(f.actions[0].review, false)
  })

  await t.test(
    'archiving a recipient while hashing never exposes their prior IDs on a new target',
    async (t) => {
      const f = await setup(t)
      for (const project of [f.target, f.other]) {
        project.tasks.push({
          id: project.id + '-prior-task',
          title: project.name + ' work ' + project.id,
          at: 1,
          status: 'queued',
          deps: [],
          worker: 'same',
          handoff: { to: 'same', source: { project: 'a', task: 'job', attempt: 'attempt' } },
        })
      }
      await f.publish()
      await f.page.evaluate(() => {
        const hash = crypto.subtle.digest.bind(crypto.subtle)
        crypto.subtle.digest = (...args) =>
          new Promise((resolve) => {
            crypto.subtle.digest = hash
            window.resumeHash = () => resolve(hash(...args))
          })
      })
      await f.whole()
      await f.modal.getByText('b-prior-task').waitFor()
      assert.ok(await f.button('Assign again').isDisabled())
      f.target.workers[0].archived = true
      await f.publish()
      await f.review.waitFor()
      await f.page.evaluate(() => window.resumeHash())
      await f.label('Destination project').selectOption(f.other.id)
      assert.equal(await f.label('Destination agent').inputValue(), '')
      await f.label('Destination agent').selectOption('same')
      await f.review.click()
      await f.modal.getByText('c-prior-task').waitFor()
      assert.doesNotMatch(await f.modal.innerText(), /b-prior-task|Client work b/)
      assert.match(await f.modal.innerText(), /Client work c/)
      await f.button('Assign again').click()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions.length, 1)
      assert.equal(f.actions[0].destination, f.other.id)
      assert.deepEqual(f.actions[0].prior, ['c-prior-task'])
    },
  )

  await t.test(
    'changed result and archived recipient cancel review without losing user instructions',
    async (t) => {
      const f = await setup(t)
      await f.whole()
      f.source.result += ' Added note'
      await f.publish()
      await f.text.waitFor()
      assert.equal(await f.label('Expected result').inputValue(), expected)
      assert.ok(await f.review.isDisabled())
      await f.button('Use full result').click()
      await f.review.click()
      f.target.workers[0].archived = true
      await f.publish()
      await f.review.waitFor()
      assert.equal(await f.label('Destination agent').inputValue(), '')
      assert.equal(await f.label('Goal').inputValue(), goal)
      assert.ok(await f.review.isDisabled())
      f.source.result = '<'.repeat(17_000)
      await f.publish()
      await f.button('Use full result').click()
      await f.modal.getByText(/96 KiB/).waitFor()
      assert.deepEqual(f.actions, [])
    },
  )

  await t.test(
    'an uncertain receipt reuses only its intent after reload and a matching snapshot resolves it',
    async (t) => {
      const f = await setup(t)
      f.control.reject = true
      await f.whole()
      await f.assign.click()
      await f.button('Retry assignment').waitFor()
      const record = await f.page.evaluate(() => JSON.parse(sessionStorage.getItem('relay:sendResult')))
      assert.equal(record.intent, f.actions[0].intent)
      assert.deepEqual(Object.keys(record).sort(), ['hash', 'intent'])
      await f.open()
      assert.equal(await f.label('Goal').inputValue(), '')
      f.control.reject = false
      f.control.drop = true
      await f.whole()
      await f.assign.click()
      await f.button('Retry assignment').waitFor()
      assert.notEqual(f.actions[0].key, f.actions[1].key)
      assert.equal(f.actions[0].intent, f.actions[1].intent)
      assert.equal(record.hash, f.target.tasks[0].handoff.hash)
      f.target.workers[0].archived = true
      await f.publish()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions.length, 2)
      assert.equal(f.target.tasks.length, 1)
    },
  )
})
