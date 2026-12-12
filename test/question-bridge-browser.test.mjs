import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { toolResult } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const title = 'Keep old links working?'
const answer = 'Redirect old links for 90 days.'

async function workspace(t, names) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Garden', '/fixtures/garden', 'main'))
  const replies = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async () => ({ turn: { id: id() } }),
    answer: (request, result) => replies.push({ request, result }),
  })
  const relay = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  relay.bind = async (_, w) => {
    w.codex = id()
  }
  const p = relay.projects[0]
  const action = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
  async function ask(name) {
    await action('worker', { name, role: 'Engineer', skin: 0 })
    const w = p.workers.find((x) => x.name === name)
    await action('task', { worker: w.id, title: 'Update ' + name + ' links' })
    await flush()
    client.emit('request', {
      id: 'tool-' + name,
      method: 'item/tool/call',
      params: {
        threadId: w.codex,
        turnId: w.run.turn,
        callId: id(),
        tool: 'relay_decide',
        arguments: { question: title, reason: 'Update ' + name + ' links' },
      },
    })
    // Chronological display order, independent of snapshot order and generated IDs.
    p.issues.find((i) => i.worker === w.id).at = 100 + p.workers.length
  }
  for (const name of names) await ask(name)
  function change(name, fields) {
    const { id, role, skin } = p.workers.find((w) => w.name === name)
    return action('editWorker', { id, name, role, skin, ...fields })
  }
  return { relay, p, replies, ask, change }
}

test('Relay checks the questions and recipients reviewed in the browser', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for answer version tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    minify: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const html = '<style>' + output('.css') + '</style><div id="root"></div><script src="/app.js"></script>'

  async function fixture(t, names, beforeSend) {
    const ctx = await workspace(t, names)
    const { relay } = ctx
    const initial = relay.snapshot()
    const issues = initial.projects[0].issues.slice().sort((a, b) => a.at - b.at)
    assert.equal(issues.length, names.length)
    assert.ok(issues.every((i) => i.answerVersion))
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(6000)
    const actions = [],
      errors = []
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript((initial) => {
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (state) => handler({ data: JSON.stringify(state) })
          window.publish(initial)
        }
        close() {}
      }
    }, initial)
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
      if (path === '/api/action') {
        const a = route.request().postDataJSON()
        actions.push(a)
        // Simulate an update after confirmation but before the POST reaches Relay.
        try {
          if (actions.length === 1) await beforeSend?.(ctx)
          const result = await relay.action(a)
          return route.fulfill({ json: { result } })
        } catch (e) {
          return route.fulfill({ status: 409, json: { error: e.message } })
        }
      }
      errors.push(path)
      return route.abort()
    })
    await page.goto('https://relay.invalid/')
    await page.locator('header h1').waitFor()
    const button = (name) => page.getByRole('button', { name, exact: true })
    return {
      ...ctx,
      issues,
      page,
      actions,
      button,
      publish: () => page.evaluate((s) => window.publish(s), relay.snapshot()),
    }
  }

  await t.test('Inbox rejects a role change and sends once after fresh review', async (t) => {
    const ctx = await fixture(t, ['Opal'], (ctx) => ctx.change('Opal', { role: 'Reviewer' }))
    const { actions, page, issues, p, replies, button, publish, relay } = ctx
    await page
      .locator('nav')
      .getByRole('button', { name: /^Inbox/ })
      .click()
    const row = page.locator('.decision-row').filter({ hasText: title })
    await row.click()
    const input = page.getByLabel(/Your decision/)
    await input.fill(answer)
    await button('Close').click()
    await row.click()
    assert.equal(await input.inputValue(), answer)
    assert.equal(actions.length, 0)
    await button('Send and resume').click()
    await page.getByText(/question or its recipient changed/).waitFor()
    assert.equal(actions[0].type, 'resolve')
    assert.equal(actions[0].expectedAnswerVersion, issues[0].answerVersion)
    assert.deepEqual(replies, [])
    assert.equal(p.notes.length, 0)
    assert.equal(await input.inputValue(), answer)
    await publish()
    await input.and(page.locator(':placeholder-shown')).waitFor()
    assert.equal(await input.inputValue(), '')
    assert.ok(await button('Send and resume').isDisabled())
    const next = relay.snapshot().projects[0].issues[0].answerVersion
    assert.notEqual(next, issues[0].answerVersion)
    await input.fill('Redirect for 30 days.')
    await button('Send and resume').click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.equal(actions.length, 2)
    assert.equal(actions[1].expectedAnswerVersion, next)
    // Replay the browser's exact request after success, as if the receipt got lost.
    await relay.action(actions[1])
    assert.deepEqual(replies, [{ request: 'tool-Opal', result: toolResult('Redirect for 30 days.') }])
    assert.equal(p.notes.length, 1)
  })

  for (const [scenario, race] of [
    ['sends once in review order', undefined],
    ['rejects a new matching question', (ctx) => ctx.ask('Aster')],
    ['checks the role of an omitted recipient', (ctx) => ctx.change('Fern', { role: 'Reviewer' })],
    ['rejects a renamed recipient', (ctx) => ctx.change('Iris', { name: 'Sage' })],
  ]) {
    await t.test('Attention subset ' + scenario, async (t) => {
      const ctx = await fixture(t, ['Opal', 'Fern', 'Iris'], race)
      const { actions, page, issues, p, replies, button, relay, publish } = ctx
      await button('Project tools').click()
      await button('Attention center').click()
      await button('Answer together').click()
      await page.getByLabel('Include Fern').uncheck()
      await page.getByLabel('Include Opal').uncheck()
      await page.getByLabel('Include Opal').check()
      await page.getByLabel('Shared answer').fill(answer)
      await button('Review answer').click()
      assert.deepEqual(actions, [])
      await button('Send to 2 questions').click()
      const outcome = page.locator('.ac-outcome')
      await outcome.waitFor()
      assert.equal(actions.length, 1)
      const [a] = actions
      assert.equal(a.type, 'resolveGroup')
      assert.deepEqual(a.ids, [issues[0].id, issues[2].id])
      assert.deepEqual(a.expectedAnswerVersions, issues.map((i) => i.answerVersion).sort())
      if (!race) {
        assert.match(await outcome.textContent(), /2 of 2 questions answered/)
        await relay.action(a)
        assert.deepEqual(
          replies,
          ['tool-Opal', 'tool-Iris'].map((request) => ({ request, result: toolResult(answer) })),
        )
        assert.equal(p.notes.length, 1)
        const sources = p.notes[0].sources.map((s) => s.issue)
        assert.deepEqual(sources, a.ids)
        const open = p.issues.filter((i) => !i.closed).map((i) => i.id)
        assert.deepEqual(open, [issues[1].id])
      } else {
        assert.match(await outcome.textContent(), /questions changed/)
        await publish()
        assert.equal(await outcome.locator('.ac-answer-copy').textContent(), answer)
        assert.deepEqual(replies, [])
        assert.equal(p.notes.length, 0)
        assert.ok(p.issues.every((i) => !i.closed))
      }
    })
  }
})
