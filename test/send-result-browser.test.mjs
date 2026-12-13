import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { missionVersion } from '../server/missions/authority.mjs'
import { presentScheduleVersions } from '../server/missions/schedule-review.mjs'
import { resolveTurnSettings } from '../server/turn-settings.mjs'
import { sendResult } from '../server/send-result.mjs'

const goal = 'Update client'
const expected = 'Add contract tests'
const prefix = 'Private preface\r\n'
const excerpt = '  Accepted 💡\r\n<raw>  '
const result = prefix + excerpt + '\r\nPrivate appendix'
const version = (text) => createHash('sha256').update(JSON.stringify(text)).digest('hex')
function markerHash(sent, reviewHash) {
  const { task, worker, attempt, version: revision, digest, start, end } = sent.source
  return version([
    'relay-result-v1',
    reviewHash,
    sent.destination,
    sent.to,
    sent.project,
    task,
    worker,
    attempt,
    revision,
    digest,
    start,
    end,
  ])
}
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
  const control = {}
  const relay = {
    projects,
    client: {},
    transport: () => control.connection ?? {},
    archiving: new WeakSet(),
    store: { save() {} },
    changed() {},
    pump() {},
    modelCatalog: () => ({}),
  }
  const state = () => {
    const rows = structuredClone(projects)
    for (const project of rows) {
      for (const worker of project.workers) worker.nextSettings = resolveTurnSettings(project, worker)
      if (!control.omitVersions) presentScheduleVersions(project, relay.modelCatalog())
    }
    return { online: true, signedIn: true, ...control.snapshot, projects: rows }
  }
  const page = await browser.newPage({ offline: true, viewport: { width, height: 740 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const actions = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: state() })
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
      if (!control.expectedError?.test(error.message)) errors.push(error.message)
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
          window.disconnect = () => this.onerror()
          window.publish = (value) => fn({ data: JSON.stringify(value) })
          window.publish(s)
        }
        close() {}
      }
    }, state())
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
  const publish = () => page.evaluate((s) => window.publish(s), state())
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
  const output = await workspaceBundle()
  const setup = (t, width) => fixture(t, browser, output, width)
  const pending = (f) => f.page.evaluate(() => JSON.parse(sessionStorage.getItem('relay:sendResult')))

  await t.test(
    'the selector, review and receipt identify the same recipient across account and name collisions',
    async (t) => {
      const f = await setup(t, 320)
      const worker = f.target.workers[0]
      worker.name = 'Ali Doe'
      f.target.workers.push(
        { ...worker, id: 'peer', name: 'Ali  Doe', codex: 'thread-2' },
        { ...worker, id: 'other', name: 'Ali   Doe', codex: 'thread-3', accountId: 'work' },
      )
      const primary = { id: 'default', name: 'Studio', provider: 'codex', online: true, signedIn: true }
      const work = { ...primary, id: 'work' }
      f.control.snapshot = { accounts: [work, primary] }
      await f.publish()
      await f.button('Use full result').click()
      await f.choose()
      const options = await f
        .label('Destination agent')
        .locator('option')
        .evaluateAll((rows) => rows.slice(1).map((row) => row.textContent.trim().replace(/\s+/gu, ' ')))
      assert.equal(new Set(options).size, 3)
      assert.match(options[0], /^Ali Doe · same · Codex · Studio #1/)
      assert.match(options[1], /^Ali Doe · peer · Codex · Studio #1/)
      assert.match(options[2], /^Ali Doe · other · Codex · Studio #2/)
      await f.review.press('Enter')
      const route = f.modal.locator('.rd-send-endpoint').last()
      await f.assign.waitFor()
      assert.match(await route.innerText(), /Ali Doe · same.*Codex · Studio #1/s)
      f.control.snapshot.accounts.reverse()
      await f.publish()
      await f.assign.press('Enter')
      await f.modal.getByText('Assignment saved').waitFor()
      primary.name = 'Renamed'
      await f.publish()
      assert.match(await route.innerText(), /Ali Doe · same.*Codex · Studio #1/s)
      assert.equal(f.actions.length, 1)
      assert.equal(f.actions[0].to, 'same')
      assert.doesNotMatch(JSON.stringify(f.actions), /Studio|Renamed/)
      assert.ok(await f.modal.evaluate((el) => el.scrollWidth <= el.clientWidth))
    },
  )

  await t.test('only correctly bound Codex destinations can receive a reviewed excerpt', async (t) => {
    const f = await setup(t, 320)
    const worker = f.target.workers[0]
    const work = { id: 'work', name: 'Work', provider: 'codex', online: false, signedIn: false }
    const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
    f.control.snapshot = { accounts: [primary, work] }
    f.target.workers.push(
      { ...worker, id: 'text', name: 'Writer', provider: 'claude', accountId: 'text', codex: 'text-thread' },
      { ...worker, id: 'old', name: 'Previous', accountId: 'gone', codex: 'old-thread' },
      { ...worker, id: 'wrong', name: 'Mismatch', threadAccountMismatch: true, codex: 'other-thread' },
    )
    f.control.snapshot.accounts.push({ ...work, id: 'text', provider: 'claude' })
    worker.accountId = 'work'
    worker.codex = 'acct:work:' + Buffer.from('thread-b').toString('base64url')
    f.target.paused = false
    await f.publish()
    await f.whole()
    await f.assign.waitFor()
    work.provider = 'claude'
    await f.publish()
    await f.review.waitFor()
    const picker = f.label('Destination agent')
    assert.equal(await picker.inputValue(), '')
    assert.ok(await f.review.isDisabled())
    assert.deepEqual(await picker.locator('option:enabled').evaluateAll((rows) => rows.map((r) => r.value)), [
      '',
    ])
    work.provider = 'codex'
    await f.publish()
    await picker.selectOption('same')
    await f.review.press('Enter')
    await f.assign.waitFor()
    work.accountChanged = true
    await f.publish()
    await f.review.waitFor()
    assert.equal(await picker.inputValue(), '')
    assert.ok(await f.review.isDisabled())
    assert.equal(await f.label('Goal').inputValue(), goal)
    assert.equal(await f.label('Expected result').inputValue(), expected)
    assert.deepEqual(f.actions, [])
    delete work.accountChanged
    await f.publish()
    assert.equal(await picker.inputValue(), '')
    await picker.selectOption('same')
    await f.review.click()
    await f.modal.getByText(/destination account is offline/i).waitFor()
    await f.modal.locator('.rd-foot .rd-primary:enabled').waitFor()
    assert.equal(await f.modal.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  })

  await t.test(
    'a changed sign-in rejected before the snapshot arrives requires another review',
    async (t) => {
      const f = await setup(t)
      await f.whole()
      f.control.connection = { accountChanged: true }
      f.control.expectedError = /sign-in|account/i
      await f.assign.click()
      await f.review.waitFor()
      assert.equal(await f.button('Retry assignment').count(), 0)
      assert.equal(await f.label('Destination agent').inputValue(), '')
      assert.equal(f.target.tasks.length, 0)
      f.control.snapshot = { accountChanged: true }
      await f.publish()
      await f.label('Destination agent').locator('option[value=same]:disabled').waitFor({ state: 'attached' })
      assert.equal(f.actions.length, 1)
      assert.equal((await pending(f)).intent, f.actions[0].intent)
      f.control.connection = {}
      f.control.snapshot = {}
      await f.publish()
      await f.label('Destination agent').selectOption('same')
      await f.review.click()
      assert.equal(f.actions.length, 1)
      await f.assign.click()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions[1].intent, f.actions[0].intent)
      assert.equal(f.target.tasks.length, 1)
    },
  )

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
        expectedOwner: missionVersion(f.target, f.target.workers[0], {}),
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
    'a changed owner invalidates review while preserving the excerpt and user instructions',
    async (t) => {
      const f = await setup(t, 340)
      const owner = f.target.workers[0]
      f.target.model = 'Atlas'
      f.target.effort = 'medium'
      f.target.workerLimit = 2
      f.target.paused = false
      Object.assign(owner, {
        role: 'Maintainer',
        lead: true,
        instructions: 'Read the changelog before editing.',
        goal: { revision: 1, text: 'Keep client compatibility.' },
        branch: 'feature/clients',
        queuePaused: true,
      })
      await f.publish()
      await f.whole()
      const settings = f.modal.getByRole('region', { name: 'Destination agent settings' })
      await settings.waitFor()
      const summary = await settings.innerText()
      for (const value of [
        'Maintainer',
        'Team lead',
        'Atlas',
        'medium reasoning',
        'feature/clients',
        '1 new agent',
        'Keep client compatibility.',
        owner.instructions,
      ])
        assert.ok(summary.includes(value), value)
      assert.match(await f.modal.innerText(), /agent’s queue is paused/)
      assert.equal(await f.modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
      await f.assign.waitFor()
      const previous = missionVersion(f.target, owner, {})
      owner.instructions = 'Run the compatibility suite.'
      await f.publish()
      await f.review.waitFor()
      await f.modal.getByText(/agent settings changed/).waitFor()
      assert.equal(await f.label('Goal').inputValue(), goal)
      assert.equal(await f.label('Expected result').inputValue(), expected)
      assert.equal(await f.modal.locator('pre').textContent(), result)
      assert.deepEqual(f.actions, [])
      await f.review.click()
      await settings.getByText(/Run the compatibility suite/).waitFor()
      await f.assign.click()
      await f.button('Open assigned task').waitFor()
      assert.notEqual(f.actions[0].expectedOwner, previous)
      assert.equal(f.actions[0].expectedOwner, missionVersion(f.target, owner, {}))
      assert.doesNotMatch(JSON.stringify(f.actions), /compatibility suite|Keep client compatibility/)
    },
  )

  const deferred = (id, at) => ({
    id,
    at,
    to: 'same',
    defer: true,
    state: 'sent',
    kind: 'message',
    text: 'Sensitive deferred body',
  })

  const reviewHash = (sent, limited, guarded = false) =>
    version([
      { project: sent.project, ...sent.source },
      sent.destination,
      sent.to,
      sent.title,
      sent.expected,
      sent.review,
      sent.prior,
      sent.expectedOwner,
      sent.expectedContext,
      ...(limited ? [true] : []),
      ...(guarded ? ['guardGuidance'] : []),
    ])
  const guard = (f) => f.modal.getByRole('checkbox', { name: 'Pause if guidance changes', exact: true })
  const limit = (f) => f.modal.getByRole('checkbox', { name: 'Limit to current messages', exact: true })
  const contextToggle = (f) => f.modal.locator('summary').filter({ hasText: 'Destination context' })

  await t.test(
    'guidance alone survives a lost response and replays the original destination review',
    async (t) => {
      const f = await setup(t, 320)
      const { target, actions, control } = f
      const rule = { id: 'private-rule', text: 'Destination policy', decision: true, revision: 2, at: 1 }
      target.notes = [rule]
      target.briefRevision = 4
      await f.publish()
      await f.whole()
      await contextToggle(f).press('Enter')
      assert.ok(!(await guard(f).isChecked()))
      await guard(f).press('Space')
      assert.ok(!(await limit(f).isChecked()))
      assert.ok(await f.modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await contextToggle(f).press('Space')
      await f.modal.getByText(/will pause if destination guidance changes/).waitFor()
      control.drop = true
      await f.assign.press('Enter')
      const retry = f.button('Retry assignment')
      await retry.waitFor()
      const [sent] = actions
      assert.equal(sent.guardGuidance, true)
      assert.ok(!Object.hasOwn(sent, 'limitDeferred'))
      const receipt = { revision: 4, decisions: [{ id: rule.id, revision: 2 }] }
      assert.equal(
        sent.expectedContext,
        version({ receipt, brief: { ...target.brief, decisions: [rule.text] }, messages: [] }),
      )
      const stored = await f.page.evaluate(() => sessionStorage.getItem('relay:sendResult'))
      assert.equal(JSON.parse(stored).hash, markerHash(sent, reviewHash(sent, false, true)))
      assert.doesNotMatch(
        JSON.stringify([sent, stored]),
        /private-rule|Destination policy|Private brief|resultBrief|atReview/,
      )
      target.briefRevision++
      control.drop = false
      await retry.click()
      await f.button('Open assigned task').waitFor()
      assert.equal(actions.length, 2)
      assert.deepEqual(actions[1], { ...sent, key: actions[1].key })
      assert.equal(target.tasks.length, 1)
      assert.deepEqual(target.tasks[0].resultBrief, {
        worker: sent.to,
        intent: sent.intent,
        atReview: receipt,
      })
      assert.equal(target.tasks[0].resultFilter, undefined)
    },
  )

  await t.test('a changed destination requires fresh confirmation of each selected option', async (t) => {
    const f = await setup(t)
    f.target.messages = [deferred('ready', 1)]
    await f.publish()
    await f.whole()
    await contextToggle(f).click()
    await guard(f).check()
    await limit(f).check()
    await contextToggle(f).click()
    f.target.briefRevision = 2
    f.target.brief.goals = 'New shared goals'
    await f.publish()
    await f.review.waitFor()
    assert.equal(await f.label('Goal').inputValue(), goal)
    await f.review.click()
    assert.ok(await f.assign.isDisabled())
    await contextToggle(f).click()
    await f.modal.getByText('New shared goals', { exact: true }).waitFor()
    assert.ok(await guard(f).isChecked())
    assert.ok(await limit(f).isChecked())
    await f.button('Confirm current limit').click()
    assert.ok(await f.assign.isDisabled())
    assert.deepEqual(f.actions, [])
    await f.button('Confirm current guidance').click()
    await f.assign.click()
    await f.button('Open assigned task').waitFor()
    assert.equal(f.actions.length, 1)
    const [sent] = f.actions
    assert.equal(sent.limitDeferred, true)
    assert.equal(sent.guardGuidance, true)
    const [task] = f.target.tasks
    assert.equal(task.handoff.hash, reviewHash(sent, true, true))
    assert.deepEqual(task.resultBrief.atReview, { revision: 2, decisions: [] })
    assert.deepEqual(task.resultFilter.onlyDeferred, ['ready'])
  })

  await t.test(
    'Edit preserves choices for reinspection but switching projects resets both even for matching agent IDs',
    async (t) => {
      const f = await setup(t)
      await f.whole()
      await contextToggle(f).click()
      await guard(f).check()
      await limit(f).check()
      await f.button('Edit').click()
      await f.review.click()
      assert.ok(await f.assign.isDisabled())
      await contextToggle(f).click()
      assert.ok(await guard(f).isChecked())
      assert.ok(await limit(f).isChecked())
      await f.button('Edit').click()
      await f.label('Destination project').selectOption(f.other.id)
      await f.label('Destination agent').selectOption('same')
      await f.review.click()
      await contextToggle(f).click()
      assert.ok(!(await guard(f).isChecked()))
      assert.ok(!(await limit(f).isChecked()))
      assert.deepEqual(f.actions, [])
    },
  )

  await t.test(
    'limiting a handoff pins the reviewed queue on retry without sending message IDs',
    async (t) => {
      const f = await setup(t, 320)
      const { target, actions, control, page } = f
      target.messages = [deferred('newer-private-id', 2), deferred('older-private-id', 1)]
      await f.publish()
      await f.whole()
      const context = contextToggle(f)
      await context.press('Enter')
      const option = limit(f)
      assert.ok(!(await option.isChecked()))
      await option.press('Space')
      assert.ok(await option.isChecked())
      assert.ok(await f.modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await context.press('Space')
      assert.deepEqual(actions, [])
      control.reject = true
      await f.assign.press('Enter')
      const retry = f.button('Retry assignment')
      await retry.waitFor()
      const [sent] = actions
      assert.equal(sent.limitDeferred, true)
      assert.ok(!Object.hasOwn(sent, 'guardGuidance'))
      assert.equal(
        sent.expectedContext,
        version({
          receipt: { revision: 1, decisions: [] },
          brief: { ...target.brief, decisions: [] },
          messages: ['older-private-id', 'newer-private-id'],
        }),
      )
      const stored = await page.evaluate(() => sessionStorage.getItem('relay:sendResult'))
      assert.doesNotMatch(
        JSON.stringify([sent, stored]),
        /private-id|Sensitive deferred|onlyDeferred|skipDeferred|moveNote|resultFilter/,
      )
      assert.equal(JSON.parse(stored).hash, markerHash(sent, reviewHash(sent, true)))
      // A response may have been lost. Retry must not silently pick up a later arrival.
      target.messages.unshift(deferred('late', 3))
      await f.publish()
      const [post] = await Promise.all([page.waitForRequest('**/api/action'), retry.press('Enter')])
      const replay = post.postDataJSON()
      assert.notEqual(replay.key, sent.key)
      assert.deepEqual(replay, { ...sent, key: replay.key })
    },
  )

  await t.test(
    'an empty destination can exclude future arrivals and requires review after drift',
    async (t) => {
      const f = await setup(t)
      f.target.messages = [deferred('withdrawn', 1)]
      await f.publish()
      await f.whole()
      const context = contextToggle(f)
      await context.press('Enter')
      await limit(f).press('Space')
      await context.press('Space')
      f.target.messages[0].withdrawnAt = 3
      await f.publish()
      await f.review.waitFor()
      assert.deepEqual(f.actions, [])
      assert.equal(await f.label('Goal').inputValue(), goal)
      await f.review.click()
      assert.ok(await f.assign.isDisabled())
      await context.press('Enter')
      assert.ok(await limit(f).isChecked())
      await f.modal.getByText(/0 deferred messages ready/).waitFor()
      assert.ok(await f.assign.isDisabled())
      await f.button('Confirm current limit').press('Enter')
      f.control.reject = true
      await f.assign.click()
      await f.button('Retry assignment').waitFor()
      assert.equal(f.actions.length, 1)
      assert.equal(f.actions[0].limitDeferred, true)
      assert.equal(
        f.actions[0].expectedContext,
        version({
          receipt: { revision: 1, decisions: [] },
          brief: { ...f.target.brief, decisions: [] },
          messages: [],
        }),
      )
    },
  )

  await t.test(
    'destination context binds only the reviewed project and survives an exact retry',
    async (t) => {
      const f = await setup(t, 320)
      const { target, modal, from, other, page, actions, control } = f
      const rule = { id: 'rule', decision: true, revision: 7, text: 'Use the strict contract', at: 1 }
      target.briefRevision = 3
      target.brief = {
        goals: 'Serve mobile clients',
        constraints: 'No schema drift',
        conventions: 'Name fields consistently',
      }
      target.notes = [rule, { ...rule, id: 'finding', decision: false, text: 'Private finding' }]
      target.messages = [deferred('later', 3), { ...deferred('held', 2), failed: true }, deferred('first', 1)]
      for (const project of [from, other]) {
        project.notes = [{ ...rule, text: 'Wrong project decision' }]
        project.messages = [deferred('first', 1)]
      }
      await f.publish()
      await f.whole()
      const context = contextToggle(f)
      assert.equal(await context.count(), 1)
      await context.press('Enter')
      const visible = await modal.innerText()
      for (const value of [...Object.values(target.brief), rule.text])
        assert.ok(visible.includes(value), value)
      assert.match(visible, /Brief v3.*Decision · v7/s)
      assert.match(visible, /2 deferred messages ready/i)
      assert.doesNotMatch(visible, /Private brief|Private finding|Wrong project|Sensitive deferred/)
      assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await context.press('Space')
      other.notes[0].revision++
      from.messages = []
      await f.publish()
      control.drop = true
      await f.assign.click()
      const retry = f.button('Retry assignment')
      await retry.waitFor()
      const [sent] = actions
      assert.ok(!Object.hasOwn(sent, 'limitDeferred'))
      assert.ok(!Object.hasOwn(sent, 'guardGuidance'))
      assert.equal(
        sent.expectedContext,
        version({
          receipt: { revision: 3, decisions: [{ id: rule.id, revision: 7 }] },
          brief: { ...target.brief, decisions: [rule.text] },
          messages: ['first', 'later'],
        }),
      )
      const storage = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))
      for (const content of [
        ...Object.values(target.brief),
        rule.text,
        'Sensitive deferred body',
        'first',
        'later',
      ]) {
        assert.ok(!JSON.stringify(sent).includes(content), content)
        assert.ok(!storage.includes(content), content)
      }
      const record = await page.evaluate(() => JSON.parse(sessionStorage.getItem('relay:sendResult')))
      assert.equal(record.hash, markerHash(sent, reviewHash(sent, false)))
      control.drop = false
      target.briefRevision++
      await retry.click()
      await f.button('Open assigned task').waitFor()
      assert.equal(actions.length, 2)
      assert.notEqual(actions[1].key, sent.key)
      assert.deepEqual(actions[1], { ...sent, key: actions[1].key })
      assert.equal(target.tasks.length, 1)
    },
  )

  await t.test('a collapsed destination review invalidates on drift without losing the draft', async (t) => {
    const f = await setup(t)
    const { target, modal, actions } = f
    await f.whole()
    const context = contextToggle(f)
    await context.press('Enter')
    await context.press('Enter')
    target.briefRevision = 2
    target.brief.goals = 'Updated goals'
    await f.publish()
    await modal
      .getByText(/Destination context changed/)
      .first()
      .waitFor()
    assert.deepEqual(actions, [])
    await f.review.waitFor()
    assert.equal(await f.label('Goal').inputValue(), goal)
    assert.equal(await f.label('Expected result').inputValue(), expected)
    assert.equal(await modal.locator('pre').textContent(), result)
    await f.review.click()
    await context.press('Enter')
    await modal.getByText('Updated goals', { exact: true }).waitFor()
    // Simulate a queue change reaching the server before the browser.
    f.control.expectedError = /Destination context changed/
    target.messages.unshift(deferred('new', 4))
    await f.assign.click()
    await f.review.waitFor()
    assert.equal(await f.button('Retry assignment').count(), 0)
    assert.ok(await f.review.isDisabled())
    assert.equal(target.tasks.length, 0)
    assert.equal(await f.page.evaluate(() => sessionStorage.getItem('relay:sendResult')), null)
    await f.publish()
    await f.review.click()
    await context.press('Enter')
    await f.assign.click()
    await f.button('Open assigned task').waitFor()
    assert.equal(target.tasks.length, 1)
    assert.notEqual(actions[0].expectedContext, actions[1].expectedContext)
  })

  await t.test('unversioned snapshots cannot enable a new assignment', async (t) => {
    const f = await setup(t)
    f.control.omitVersions = true
    await f.publish()
    await f.button('Use full result').click()
    await f.choose()
    await f.modal.getByText(/settings are unavailable/).waitFor()
    assert.ok(await f.review.isDisabled())
    f.control.omitVersions = false
    await f.publish()
    await f.review.click()
    await f.assign.waitFor()
    f.control.omitVersions = true
    await f.publish()
    await f.review.waitFor()
    assert.ok(await f.review.isDisabled())
    assert.deepEqual(f.actions, [])
  })

  await t.test('a rejected owner version requires a refreshed snapshot before review', async (t) => {
    const f = await setup(t)
    await f.whole()
    await f.assign.waitFor()
    f.control.expectedError = /Destination agent settings changed/
    f.target.workers[0].model = 'Updated'
    await f.assign.click()
    await f.review.waitFor()
    assert.equal(await f.button('Retry assignment').count(), 0)
    assert.ok(await f.review.isDisabled())
    assert.equal(f.target.tasks.length, 0)
    assert.equal(await f.page.evaluate(() => sessionStorage.getItem('relay:sendResult')), null)
    await f.publish()
    await f.review.click()
    await f.modal.getByText(/Updated ·/).waitFor()
    await f.assign.click()
    await f.button('Open assigned task').waitFor()
    assert.notEqual(f.actions[0].intent, f.actions[1].intent)
    assert.equal(f.target.tasks.length, 1)
  })

  await t.test('a lost response can be opened after reload despite a login hold and rename', async (t) => {
    const f = await setup(t, 320)
    const { target, control, actions, page } = f
    control.drop = true
    await f.whole()
    await contextToggle(f).click()
    await limit(f).check()
    await guard(f).check()
    await f.assign.click()
    await f.button('Retry assignment').waitFor()
    const [saved] = target.tasks
    const marker = { hash: markerHash(actions[0], saved.handoff.hash), intent: actions[0].intent }
    assert.deepEqual(await pending(f), marker)

    target.workers[0].name = 'Renamed'
    control.snapshot = { accountChanged: true }
    // A stale stream can show the login hold before it catches up with the POST.
    target.tasks.pop()
    await f.publish()
    await f.review.waitFor()
    assert.deepEqual(await pending(f), marker)
    target.tasks.push(saved)
    await f.publish()
    await f.button('Open assigned task').waitFor()
    assert.equal(await f.label('Goal').inputValue(), goal)
    await f.open()
    const found = f.modal.getByRole('region', { name: 'Saved assignment' })
    const open = found.getByRole('button', { name: 'Open assigned task' })
    await open.waitFor()
    assert.match(await found.innerText(), /Renamed/)
    assert.match(await found.innerText(), /Sign-in changed/)
    assert.equal(await found.getByText(saved.id, { exact: true }).count(), 1)
    assert.equal(await found.getByText(target.workers[0].cwd, { exact: true }).count(), 1)
    assert.match(await found.innerText(), /Current checkout/)
    assert.equal(await found.getByText(target.cwd, { exact: true }).count(), 0)
    assert.doesNotMatch(await found.innerHTML(), /Private|Accepted|Add contract tests/)
    assert.ok(await f.modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.equal(await f.label('Goal').inputValue(), '')
    assert.equal(await f.label('Destination agent').inputValue(), '')
    assert.deepEqual(await pending(f), marker)
    assert.equal(actions.length, 1)

    async function staysHidden() {
      await found.waitFor({ state: 'detached' })
      // A rerender hides the old link synchronously. Let the replacement
      // digests resolve before checking that it stays hidden.
      await page.evaluate(async () => {
        await crypto.subtle.digest('SHA-256', new Uint8Array())
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      })
      assert.equal(await found.count(), 0)
    }
    // A pasted handoff can keep its opaque hash and still point to a
    // different project, worker or valid passage of the same source.
    target.tasks.splice(target.tasks.indexOf(saved), 1)
    f.other.tasks.push(saved)
    await f.publish()
    await staysHidden()
    f.other.tasks.pop()
    target.tasks.push(saved)
    await f.publish()
    await open.waitFor()
    const original = structuredClone(saved)
    saved.handoff.source.start = prefix.length
    saved.handoff.source.end = prefix.length + excerpt.length
    saved.evidence.text = excerpt
    await f.publish()
    await staysHidden()
    Object.assign(saved, original)
    await f.publish()
    await open.waitFor()

    // Later identical-looking tasks and ambiguous receipts must never become this link.
    const other = structuredClone(saved)
    other.id = 'other'
    other.title = 'Different assignment'
    target.tasks.push(other)
    await f.publish()
    await found.waitFor({ state: 'detached' })
    other.handoff.intent = 'different'
    await f.publish()
    await open.waitFor()
    for (const [row, key, value] of [
      [saved.handoff, 'hash', '0'.repeat(64)],
      [saved, 'worker', 'retired'],
      [saved.handoff, 'to', 'retired'],
      [target, 'workers', [...target.workers, structuredClone(target.workers[0])]],
      [saved.handoff.source, 'project', f.other.id],
      [saved.handoff.source, 'worker', 'wrong-writer'],
      [saved.handoff.source, 'attempt', 'stale'],
      [f.source, 'result', result + ' changed'],
      [target, 'storageHold', { id: 'held', since: 1 }],
      [other, 'id', saved.id],
    ]) {
      const before = row[key]
      row[key] = value
      await f.publish()
      await found.waitFor({ state: 'detached' })
      row[key] = before
      await f.publish()
      await open.waitFor()
    }
    await f.label('Destination project').selectOption(f.other.id)
    assert.equal(await found.count(), 0)
    await f.label('Destination project').selectOption(target.id)
    await open.press('Enter')
    await f.modal.getByText(goal, { exact: true }).first().waitFor()
    assert.equal(await pending(f), null)
    assert.equal(actions.length, 1)
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:sendResult')), null)
  })

  await t.test(
    'a login hold preserves only the uncertain fingerprint for an exact manual retry',
    async (t) => {
      const f = await setup(t)
      f.control.reject = true
      await f.whole()
      await f.assign.click()
      await f.button('Retry assignment').waitFor()
      const marker = await pending(f)
      f.control.snapshot = { accountChanged: true }
      await f.publish()
      await f.review.waitFor()
      assert.equal(await f.label('Destination agent').inputValue(), '')
      assert.equal(await f.label('Goal').inputValue(), goal)
      assert.equal(await f.modal.locator('pre').textContent(), result)
      assert.deepEqual(await pending(f), marker)
      await f.open()
      assert.equal(await f.button('Open assigned task').count(), 0)
      assert.equal(await f.label('Goal').inputValue(), '')
      f.control.snapshot = {}
      f.control.reject = false
      await f.publish()
      await f.whole()
      assert.equal(f.actions.length, 1)
      await f.assign.click()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions[1].intent, marker.intent)
      assert.equal(f.target.tasks.length, 1)
    },
  )

  await t.test(
    'display renames preserve the excerpt and stale Relay data blocks sends, unlike an offline account',
    async (t) => {
      const f = await setup(t, 320)
      f.target.paused = false
      f.control.snapshot = { online: false, signedIn: false }
      await f.publish()
      await f.whole()
      f.from.workers[0].name = 'Writer'
      await f.publish()
      await f.review.waitFor()
      assert.equal(await f.modal.locator('pre').textContent(), result)
      assert.equal(await f.label('Destination agent').inputValue(), 'same')
      await f.review.click()
      await f.modal.getByText(/destination account is offline/i).waitFor()
      const enabled = f.modal.locator('.rd-foot .rd-primary:enabled')
      await enabled.waitFor()
      for (const project of [f.from, f.target]) {
        project.storageHold = { id: 'held', since: 1 }
        await f.publish()
        await enabled.waitFor({ state: 'detached' })
        assert.equal(await f.assign.isDisabled(), true)
        delete project.storageHold
        await f.publish()
        await enabled.waitFor()
      }
      await f.page.evaluate(() => window.disconnect())
      await enabled.waitFor({ state: 'detached' })
      assert.equal(await f.assign.isDisabled(), true)
      assert.deepEqual(f.actions, [])
      await f.publish()
      await f.assign.press('Enter')
      await f.button('Open assigned task').waitFor()
      assert.equal(f.target.tasks.length, 1)
    },
  )

  // Model a server commit while both the original reply and stream were
  // lost. The tab initially reopens on the last pre-commit snapshot.
  async function reopenBeforeUpdate(t) {
    const f = await setup(t)
    f.control.drop = true
    await f.whole()
    await f.assign.click()
    await f.button('Retry assignment').waitFor()
    const marker = await pending(f)
    const saved = f.target.tasks.pop()
    await f.open()
    f.target.tasks.push(saved)
    f.control.drop = false
    return { f, marker, saved }
  }

  await t.test(
    'leaving an exact retry before its refresh resolves preserves the unseen receipt',
    async (t) => {
      const { f, marker, saved } = await reopenBeforeUpdate(t)
      const started = Promise.withResolvers()
      const release = Promise.withResolvers()
      await f.page.route('**/api/state', async (route) => {
        started.resolve()
        await release.promise
        return route.fallback()
      })
      await f.whole()
      await f.assign.click()
      await started.promise
      try {
        await f.page.keyboard.press('Escape')
        await f.button('Send to another project').waitFor()
      } finally {
        release.resolve()
      }
      await f.modal.getByRole('button', { name: /^Open destination task/ }).waitFor()
      assert.deepEqual(await pending(f), marker)
      await f.button('Send to another project').click()
      await f.button('Open assigned task').waitFor()
      await f.modal.getByText(saved.id, { exact: true }).waitFor()
      assert.deepEqual(f.actions[1], { ...f.actions[0], key: f.actions[1].key })
      assert.equal(f.target.tasks.length, 1)
    },
  )

  await t.test('a 503 with the same wording allows retry with the original intent', async (t) => {
    const f = await setup(t)
    await f.page.route(
      '**/api/action',
      (route) =>
        route.fulfill({ status: 503, json: { error: 'Prior assignments changed. Refresh and retry.' } }),
      { times: 1 },
    )
    await f.whole()
    await f.assign.click()
    await f.button('Retry assignment').waitFor()
    const current = await pending(f)
    assert.ok(current)
    assert.equal(f.target.tasks.length, 0)
    await f.button('Retry assignment').click()
    await f.button('Open assigned task').waitFor()
    assert.equal(f.target.tasks.length, 1)
    assert.equal(f.actions[0].intent, current.intent)
  })

  await t.test('a rejected stale review cannot displace the original pending receipt', async (t) => {
    const { f, marker, saved } = await reopenBeforeUpdate(t)
    f.control.expectedError = /Prior assignments changed/
    await f.button('Use full result').click()
    await f.choose()
    await f.label('Expected result').fill(expected + ' after integration')
    await f.review.click()
    await f.assign.click()
    await f.modal.getByText(/Prior assignments changed/).waitFor()
    assert.notEqual(f.actions[1].intent, marker.intent)
    assert.deepEqual(await pending(f), marker)
    assert.equal(await f.button('Retry assignment').count(), 0)
    assert.equal(await f.review.isDisabled(), true)
    await f.publish()
    await f.button('Open assigned task').waitFor()
    await f.modal.getByText(saved.id, { exact: true }).waitFor()
    await f.review.click()
    await f.button('Assign again').waitFor()
    await f.modal.getByRole('alert').getByText(saved.id, { exact: true }).waitFor()
    assert.equal(f.actions.length, 2)
    assert.equal(f.target.tasks.length, 1)
  })

  await t.test(
    'a pre-upgrade tab can explicitly retry an identical request without a second assignment',
    async (t) => {
      const f = await setup(t)
      f.control.drop = true
      await f.whole()
      await f.assign.click()
      await f.button('Retry assignment').waitFor()
      const [saved] = f.target.tasks
      const { hash, intent } = saved.handoff
      await f.page.evaluate((marker) => sessionStorage.setItem('relay:sendResult', JSON.stringify(marker)), {
        hash,
        intent,
      })
      // Reload before the destination update reaches the tab.
      f.target.tasks.pop()
      await f.open()
      assert.equal(f.actions.length, 1)
      await f.whole()
      f.target.tasks.push(saved)
      f.control.drop = false
      await f.assign.click()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions.length, 2)
      assert.equal(f.actions[1].intent, intent)
      assert.equal(f.target.tasks.length, 1)
      assert.equal(await pending(f), null)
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
      assert.equal(record.hash, markerHash(f.actions[0], f.target.tasks[0].handoff.hash))
      f.target.workers[0].archived = true
      await f.publish()
      await f.button('Open assigned task').waitFor()
      assert.equal(f.actions.length, 2)
      assert.equal(f.target.tasks.length, 1)
    },
  )
})
