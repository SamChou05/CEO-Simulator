import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store, id } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const question = 'Which endpoint?'
const answer = 'Use /me.'

async function twinQuestions(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const key of ['landing', 'west', 'east']) {
    const home = key === 'landing'
    const p = makeProject(
      home ? 'Home' : 'Atlas',
      '/fixture/engineering/mobile-platform/' + key + '/Atlas',
      'main',
    )
    p.id = key
    p.workers = ['asker', 'expert', 'backup', 'extra'].slice(0, home ? 4 : 3).map((worker) => ({
      id: worker,
      codex: key + '-' + worker,
      name: 'QA',
      role: 'Developer',
      skin: 1,
      chat: [],
    }))
    db.save(p)
  }
  const turns = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method === 'turn/start') {
      turns.push(args.threadId)
      return { turn: { id: id() } }
    }
    if (method === 'turn/steer') turns.push('steer')
    return {}
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  client.emit('ready')
  await flush()
  const project = (key) => c.projects.find((p) => p.id === key)
  for (const p of [project('west'), project('east')]) {
    const [asker, expert] = p.workers
    await c.action({ type: 'task', key: id(), project: p.id, worker: asker.id, title: 'Wire profile route' })
    await flush()
    c.agent(p, asker, 'relay_send', { to: expert.id, kind: 'question', text: question })
    await flush()
    // Both specialists finish without answering, escalating the same question.
    for (const w of [asker, expert]) {
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    }
  }
  const ack = (project) => {
    const [issue] = c.snapshot().projects.find((p) => p.id === project).issues
    assert.match(issue.answerVersion, /^[a-f0-9]{64}$/)
    return {
      type: 'ack',
      project,
      id: issue.message,
      result: answer,
      expectedAnswerVersion: issue.answerVersion,
    }
  }
  return { c, turns, project, ack }
}

// Verify the distinguishing text actually fits inside the phone and any clipping parents.
async function tag(locator, text) {
  await locator.waitFor()
  assert.equal((await locator.textContent()).trim(), text)
  const visible = await locator.evaluate(
    (node) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect()
          resolve(entry.intersectionRatio > 0.98 && node.scrollWidth <= node.clientWidth + 1)
        })
        observer.observe(node)
      }),
  )
  assert.ok(visible, text + ' must be visible')
}

for (const mode of ['Reply only', 'Send answer']) {
  test(
    '390px: follow ' + mode + ' across identically named projects from Overview to Map and Chat',
    async (t) => {
      const share = mode === 'Send answer'
      let browser
      try {
        browser = await chromium.launch()
      } catch (error) {
        if (!error.message.includes("Executable doesn't exist")) throw error
        return t.skip('Install Playwright Chromium')
      }
      t.after(() => browser.close())
      const { c, turns, project, ack } = await twinQuestions(t)
      const expected = ack('east')
      if (share) {
        const [issue] = project('east').issues
        delete expected.result
        Object.assign(expected, { type: 'resolve', id: issue.id, answer })
      }
      const app = await workspaceBundle({ production: true, fonts: true })
      const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 720 } })
      page.setDefaultTimeout(5000)
      const calls = [],
        errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === '/')
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
        if (path === '/relay.svg') return route.fulfill({ status: 204 })
        if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
        if (path === '/api/action') {
          const action = route.request().postDataJSON()
          calls.push(action)
          return route.fulfill({ json: { result: await c.action(action) } })
        }
        errors.push(path)
        return route.abort()
      })
      await page.goto('https://relay.invalid/')
      await page.evaluate((initial) => {
        localStorage.setItem('relay:project', 'landing')
        localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
        window.EventSource = class {
          set onmessage(fn) {
            window.publish = (s) => fn({ data: JSON.stringify(s) })
            window.publish(initial)
          }
          close() {}
        }
      }, c.snapshot())
      await page.addStyleTag({ content: app('.css') })
      await page.addScriptTag({ content: app('.js') })
      const button = (root, name) => root.getByRole('button', { name, exact: true })
      const dialog = page.getByRole('dialog')
      const questions = page
        .getByRole('region', { name: 'Needs you' })
        .locator('.ov-main')
        .filter({ hasText: question })
      await questions.first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      for (const key of ['west', 'east'])
        await tag(questions.filter({ hasText: key }).locator('.ov-qualified'), 'Atlas · ' + key)
      await questions.filter({ hasText: 'east' }).press('Enter')
      await tag(dialog.locator('.rd-issue-project bdi:last-child'), '· east')
      await dialog.getByRole('textbox').fill(answer)
      await button(dialog, mode).press('Enter')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(calls.length, 1)
      const [{ key, ...action }] = calls
      assert.ok(key)
      assert.deepEqual(action, expected)
      assert.equal(project('west').messages.length, 1)
      assert.ok(!project('west').issues[0].closed)
      const east = project('east')
      assert.ok(east.issues[0].closed)
      assert.equal(east.notes.length, share ? 1 : 0)
      assert.equal(east.messages.length, 2)
      const [reply, original] = east.messages
      assert.equal(original.id, east.issues[0].message)
      assert.equal(original.state, 'acted')
      assert.equal(original.task, east.tasks[0].id)
      assert.deepEqual([reply.from, reply.to, reply.text], ['expert', 'asker', answer])
      assert.equal(reply.createdByUser, true)
      assert.equal(reply.replyTo, original.id)
      assert.equal(reply.resume, original.task)
      assert.equal(reply.state, 'received')
      assert.equal(reply.attempt, east.tasks[0].attempts.at(-1).id)
      assert.equal(east.workers[0].chat.filter((row) => row.id === reply.id && row.role === 'peer').length, 1)

      // A second operator posts identical text in the other project. The newest match is wrong.
      await c.action({ ...ack('west'), key: id() })
      await flush()
      await page.evaluate((s) => window.publish(s), c.snapshot())
      const receiptTag = () => tag(dialog.locator('.message-project bdi:last-child'), '· east')
      const follow = page.getByRole('region', { name: 'Last peer reply' })
      await tag(follow.locator('.reply-project-tag'), '· east')
      assert.match(await follow.innerText(), /Reply · Received/)
      assert.match(await follow.innerText(), /QA · asker/)
      assert.doesNotMatch(await follow.innerText(), /west|fixture|Use \/me/)
      assert.ok(await follow.evaluate((node) => node.scrollWidth <= node.clientWidth))
      await button(follow, 'Open task').press('Enter')
      await dialog.getByText('Wire profile route', { exact: true }).first().waitFor()
      await receiptTag()
      await page.keyboard.press('Escape')
      // One activation opens the exact reply despite an identical newer answer.
      await button(follow, 'View reply').press('Enter')
      await receiptTag()
      await dialog.getByText(share ? /Shared as a project decision/ : /No decision was added/).waitFor()
      if (!share) {
        // The existing global history stays available after leaving the current view.
        await page.keyboard.press('Escape')
        await page.getByTitle('Show sidebar', { exact: true }).press('Enter')
        await button(page.locator('nav'), 'Messages').press('Enter')
        const answers = page.locator('button.record').filter({ hasText: answer })
        for (const key of ['west', 'east'])
          await tag(answers.filter({ hasText: key }).locator('.message-project bdi:last-child'), '· ' + key)
        assert.equal(await follow.count(), 0)
        await answers.filter({ hasText: 'east' }).press('Enter')
      }
      await receiptTag()
      await button(dialog, 'Show on Map').press('Enter')
      const focused = page.locator('.mi-row:focus')
      await focused.waitFor()
      await tag(page.locator('header .project-tag'), 'east')
      assert.equal(await focused.getAttribute('data-receipt'), 'received')
      assert.equal(await focused.locator('.mi-snippet').innerText(), answer)
      await page.keyboard.press('Enter')
      await receiptTag()
      await button(dialog, 'QA (asker)').press('Enter')
      await page.getByRole('textbox', { name: 'Message QA · asker' }).waitFor()
      await receiptTag()
      const highlighted = dialog.locator('.rd-chat-message.rd-highlight .rd-preview')
      await highlighted.waitFor()
      assert.equal(await highlighted.innerText(), answer)
      assert.equal(calls.length, 1)
      assert.deepEqual(turns, [
        'west-asker',
        'west-expert',
        'east-asker',
        'east-expert',
        'east-asker',
        'west-asker',
      ])
      assert.deepEqual(errors, [])
    },
  )
}
