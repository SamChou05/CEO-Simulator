import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const prefix = 'Private preface\r\n'
const excerpt = '  Ready 💡\r\n[raw](https://relay.invalid)  '

async function fixture(t, browser, output, { width = 1280, decision = false } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const key of ['API', 'Web', 'Sandbox', 'Alias']) {
    const p = makeProject(key, '/fixture/' + (key === 'Alias' ? 'API' : key), 'main')
    p.demo = key === 'Sandbox'
    p.workers = ['one', 'two', 'old'].map((name) => ({
      name: 'Ali',
      id: name,
      skin: 0,
      role: 'Engineer',
      codex: key + name,
      chat: [],
      archived: name === 'old',
    }))
    if (key === 'API')
      p.notes.push({ id: 'design', at: 10, text: prefix + excerpt + '\r\nPrivate appendix', decision })
    db.save(p)
  }
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const calls = []
  client.rpc = async (method, args) => {
    calls.push({ method, args })
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [from, dest] = c.projects
  const [note] = from.notes
  const agent = dest.workers[1]
  const page = await browser.newPage({ offline: true, viewport: { width, height: 690 } })
  page.setDefaultTimeout(5500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const actions = [],
    control = {}
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    const action = path === '/api/action' && request.postDataJSON()
    if (!['shareNote', 'dismissDeferred'].includes(action.type)) {
      errors.push(path)
      return route.abort()
    }
    actions.push(action)
    try {
      const result = await c.action(action)
      control.saved?.resolve(result)
      if (control.hold) await control.hold.promise
      if (control.drop) return route.abort()
      return route.fulfill({ json: { result } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const project = modal.getByLabel('Destination project')
  const owner = modal.getByLabel('Destination agent')
  const publish = () => page.evaluate((s) => window.publish(s), c.snapshot())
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
    }, c.snapshot())
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill('Private preface')
    await page
      .getByRole('option', { name: /Private preface/ })
      .first()
      .click()
    await button('Share passage').click()
    await project.waitFor()
  }
  const choose = async () => {
    await project.selectOption(dest.id)
    assert.equal(await owner.inputValue(), '')
    await owner.selectOption(agent.id)
  }
  const review = button('Review passage')
  const queue = button('Queue for next assignment')
  const receipt = button('Open message receipt')
  await open()
  return {
    c,
    from,
    dest,
    agent,
    note,
    page,
    actions,
    calls,
    publish,
    control,
    modal,
    button,
    project,
    owner,
    choose,
    review,
    queue,
    receipt,
  }
}

test('sharing a passage queues only the reviewed reference in another project', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test sharing')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const setup = (t, options) => fixture(t, browser, output, options)

  await t.test(
    'keyboard on a narrow screen, exact offsets, safe retry and independent source history',
    async (t) => {
      const {
        c,
        from,
        dest,
        note,
        page,
        actions,
        calls,
        control,
        publish,
        modal,
        button,
        project,
        owner,
        choose,
        review,
        queue,
        receipt,
      } = await setup(t, { width: 320, decision: true })
      const values = (field) =>
        field.locator('option').evaluateAll((items) => items.map((item) => item.value))
      const fits = async () =>
        assert.equal(
          await modal.evaluate((el) =>
            Math.max(
              ...[el, ...el.querySelectorAll('.rd-body,.rd-foot')].map((x) => x.scrollWidth - x.clientWidth),
            ),
          ),
          0,
        )
      assert.deepEqual(await values(project), ['', dest.id])
      assert.equal(await project.inputValue(), '')
      assert.ok(await owner.isDisabled())
      await choose()
      assert.deepEqual(await values(owner), ['', 'one', 'two'])
      assert.ok(await review.isDisabled())
      const input = modal.getByLabel('Note text')
      const span = (start, end) => input.evaluate((el, [a, b]) => el.setSelectionRange(a, b), [start, end])
      const offset = prefix.replaceAll('\r', '').length
      const emoji = offset + excerpt.indexOf('💡')
      await span(emoji, emoji + 1)
      await button('Use selection').press('Enter')
      await modal.getByText(/complete characters/).waitFor()
      assert.ok(await review.isDisabled())
      await input.focus()
      await span(offset, offset + excerpt.replaceAll('\r', '').length)
      await page.keyboard.press('Tab')
      assert.ok(await button('Use selection').evaluate((el) => document.activeElement === el))
      await page.keyboard.press('Enter')
      assert.equal(await modal.locator('pre').textContent(), excerpt)
      await fits()
      await review.press('Enter')
      await queue.waitFor()
      await page.keyboard.press('Tab')
      assert.ok(await button('Edit').evaluate((el) => document.activeElement === el))
      await page.keyboard.press('Tab')
      assert.ok(await queue.evaluate((el) => document.activeElement === el))
      assert.equal(await modal.locator('pre').textContent(), excerpt)
      assert.doesNotMatch(await modal.innerText(), /Private/)
      assert.match(await modal.innerText(), /two/)
      await fits()
      assert.deepEqual(actions, [])
      control.hold = Promise.withResolvers()
      control.drop = true
      await queue.press('Enter')
      await button('Queuing…').waitFor()
      await page.keyboard.press('Enter')
      control.hold.resolve()
      await modal.getByText(/could not confirm/).waitFor()
      control.drop = false
      await queue.click()
      await receipt.waitFor()
      assert.equal(actions.length, 2)
      assert.deepEqual(actions[1], actions[0])
      assert.ok(actions[0].key)
      assert.deepEqual(actions[0], {
        type: 'shareNote',
        key: actions[0].key,
        project: from.id,
        destination: dest.id,
        to: 'two',
        expectedOwner: c.snapshot().projects[1].workers[1].missionVersion,
        note: note.id,
        at: 10,
        revision: 1,
        decision: true,
        start: prefix.length,
        end: prefix.length + excerpt.length,
        text: excerpt,
      })
      assert.equal(dest.messages.length, 1)
      assert.deepEqual(calls, [])
      await receipt.click()
      await modal.getByText('Waiting for the next assignment').waitFor()
      assert.equal(await modal.locator('pre').textContent(), excerpt)
      assert.equal(await modal.getByRole('link', { name: 'raw' }).count(), 0)
      await fits()
      await modal.getByText('two', { exact: true }).waitFor()
      await button('Open original decision').click()
      note.text = 'Changed design'
      note.revision = 2
      await publish()
      await modal.getByText('Changed design').waitFor()
      await modal.getByText(/Shared passages \(1\)/).click()
      await modal.getByRole('button', { name: /Historical.*Decision v1/ }).click()
      await button('Open current decision').waitFor()
      assert.equal(await modal.locator('pre').textContent(), excerpt)
      note.withdrawn = true
      await publish()
      await modal.getByText(/Decision withdrawn/).waitFor()
      await button('Dismiss delivery').click()
      await button('Confirm dismissal').click()
      await modal.getByText(/This delivery was dismissed/).waitFor()
      assert.equal(actions.at(-1).project, dest.id)
      assert.ok(dest.messages[0].dismissed)
      await button('Open withdrawn decision').click()
      await modal.getByText(/Removed from the shared brief/).waitFor()
      assert.equal(await button('Share passage').count(), 0)
      assert.deepEqual(calls, [])
    },
  )

  await t.test(
    'changed owner and note invalidate review, later edits do not travel on dispatch',
    async (t) => {
      const {
        c,
        dest,
        agent,
        note,
        from,
        actions,
        calls,
        publish,
        modal,
        button,
        choose,
        owner,
        review,
        queue,
        receipt,
      } = await setup(t)
      await choose()
      await button('Use full note').click()
      await review.click()
      agent.instructions = 'Different settings'
      await publish()
      await modal.getByText(/destination changed/).waitFor()
      delete agent.instructions
      await publish()
      assert.equal(await queue.count(), 0)
      await review.click()
      agent.archived = true
      await publish()
      await owner.waitFor()
      assert.equal(await owner.inputValue(), '')
      agent.archived = false
      await publish()
      await owner.selectOption(agent.id)
      await review.click()
      note.revision = 2
      note.text = '🟪'.repeat(4097)
      await publish()
      await modal.getByText(/note changed/).waitFor()
      await button('Use full note').click()
      await modal.getByText(/16 KiB/).waitFor()
      assert.ok(await review.isDisabled())
      assert.deepEqual(actions, [])
      note.revision = 3
      note.text = 'Only this passage'
      await publish()
      await modal.getByText(/note changed/).waitFor()
      await button('Use full note').click()
      await review.click()
      await queue.click()
      await receipt.click()
      await button('Open original finding').click()
      await button('Share passage').click()
      await button('Use full note').click()
      await choose()
      await modal.getByText(/already has a copy/).waitFor()
      assert.ok(await review.isDisabled())
      assert.equal(actions.length, 1)
      await receipt.click()
      from.notes = []
      await publish()
      await modal.getByText(/Original unavailable/).waitFor()
      assert.equal(await button('Open original finding').count(), 0)
      assert.deepEqual(calls, [])
      await c.action({ type: 'task', project: dest.id, worker: agent.id, title: 'Build', key: id() })
      await flush()
      assert.deepEqual(
        calls.map((row) => row.method).filter((method) => method.startsWith('turn/')),
        ['turn/start'],
      )
      const entries = calls[0].args.additionalContext
      const deferred = JSON.parse(groupText(entries, 'relayDeferred'))
      assert.deepEqual(
        deferred.map((m) => [m.id, m.text]),
        [[dest.messages[0].id, 'Only this passage']],
      )
      assert.equal(deferred[0].noteSource, undefined)
      assert.doesNotMatch(groupText(entries, 'relayBody'), /Only this passage/)
      await publish()
      await button('Delivered with Build').waitFor()
    },
  )

  await t.test('a removed source still links to the exact receipt after a delayed response', async (t) => {
    const f = await setup(t, { width: 390 })
    await f.choose()
    await f.button('Use full note').click()
    await f.review.click()
    f.dest.name = 'Changed project'
    await f.publish()
    await f.modal.getByText(/destination changed/).waitFor()
    assert.equal(await f.queue.count(), 0)
    await f.review.click()
    f.control.hold = Promise.withResolvers()
    f.control.saved = Promise.withResolvers()
    await f.queue.click()
    const result = await f.control.saved.promise
    f.from.notes = []
    await f.publish()
    f.control.hold.resolve()
    await f.receipt.waitFor()
    assert.equal(await f.modal.locator('code').textContent(), result.message)
    await f.button('Back').click()
    await f.modal.getByText(/Shared passages from unavailable notes/).click()
    await f.modal.getByRole('button', { name: /Changed project.*Historical/ }).click()
    await f.modal.getByText(/Original unavailable/).waitFor()
    assert.equal(await f.modal.locator('pre').textContent(), f.note.text)
    assert.equal(f.actions.length, 1)
    assert.deepEqual(f.calls, [])
  })
})
