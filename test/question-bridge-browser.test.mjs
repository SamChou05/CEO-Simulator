import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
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
  return { relay, p, db, replies, ask, change }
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
  const output = await workspaceBundle({ production: true })
  const html = '<style>' + output('.css') + '</style><div id="root"></div><script src="/app.js"></script>'

  async function fixture(t, names, beforeSend, failure) {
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
    const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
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
          if (a.type === 'resolveGroup' && failure === 'closeThenLost') {
            await page.getByRole('dialog').waitFor({ state: 'detached' })
            return route.abort()
          }
          if (a.type === 'resolveGroup' && failure === 'streamThenLost') await publish()
          if (a.type === 'resolveGroup' && (failure === 'lost' || failure === 'streamThenLost'))
            return route.abort()
          if (a.type === 'resolveGroup' && failure === 'invalid')
            return route.fulfill({ json: { result: { resolved: [...a.ids].reverse(), remaining: [] } } })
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
      publish,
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
        assert.equal(await button('Check saved answers').count(), 0)
        await publish()
        assert.equal(await outcome.locator('.ac-answer-copy').textContent(), answer)
        assert.deepEqual(replies, [])
        assert.equal(p.notes.length, 0)
        assert.ok(p.issues.every((i) => !i.closed))
      }
    })
  }

  async function sendSubset({ button, page, actions, replies, issues }) {
    await button('Project tools').click()
    await button('Attention center').click()
    await button('Answer together').click()
    if (issues.length === 3) await page.getByLabel('Include Fern').uncheck()
    await page.getByLabel('Shared answer').fill(answer)
    await button('Review answer').click()
    await page.getByText('Opal, Iris', { exact: true }).waitFor()
    assert.equal(await page.locator('.ac-compose .ac-answer-copy').textContent(), answer)
    assert.deepEqual(actions, [])
    assert.deepEqual(replies, [])
    await button('Send to 2 questions').click()
    return page.locator('.ac-outcome')
  }

  for (const [failure, count] of [
    ['lost', 1],
    ['lost', 2],
    ['invalid', 1],
  ]) {
    await t.test(failure + ' shared answer response with ' + count + ' saved answers', async (t) => {
      const ctx = await fixture(t, ['Opal', 'Fern', 'Iris'], undefined, failure)
      const { relay, button, page, replies, actions, issues, p, publish } = ctx
      const send = relay.client.answer
      relay.client.answer = (request, result) => {
        if (count === 1 && request === 'tool-Iris') throw new Error('Second agent disconnected')
        send(request, result)
      }
      const outcome = await sendSubset(ctx)
      await outcome.waitFor()
      assert.equal(actions.length, 1)
      const [write] = actions
      assert.deepEqual(write.ids, [issues[0].id, issues[2].id])
      assert.equal(replies.length, count)
      const saved = structuredClone(p)
      // A live update may shrink the group first. Without one the
      // successful check must also refresh the individual review links.
      if (count === 1) await publish()
      const refreshed = page.waitForResponse('**/api/state')
      await button('Check saved answers').click()
      await refreshed
      await outcome.getByText(count + ' of 2 questions answered').waitFor()
      assert.deepEqual(
        actions.map((a) => a.type),
        ['resolveGroup', 'readGroupAnswer'],
      )
      const [, read] = actions
      assert.notEqual(read.key, write.key)
      assert.deepEqual(read, { ...write, type: 'readGroupAnswer', key: read.key, receiptKey: write.key })
      assert.deepEqual(p, saved)
      assert.equal(p.notes.length, 1)
      assert.deepEqual(
        p.notes[0].sources.map((s) => s.issue),
        write.ids.slice(0, count),
      )
      assert.deepEqual(
        replies.map((r) => r.request),
        ['tool-Opal', 'tool-Iris'].slice(0, count),
      )
      assert.equal(await outcome.getByText('Fern', { exact: true }).count(), 0)
      assert.equal(await button('Send to 2 questions').count(), 0)
    })
  }

  for (const failure of ['streamThenLost', 'lost', 'success']) {
    await t.test('keeps Retry save inside the shared answer outcome (' + failure + ')', async (t) => {
      const ctx = await fixture(t, ['Opal', 'Fern', 'Iris'], undefined, failure)
      const { db, relay, button, replies, actions, issues, p, publish } = ctx
      // Both agents get their replies, but SQLite saves just the prefix.
      db.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON history
        WHEN json_extract(NEW.event,'$.kind')='decision'
          AND (SELECT count(*) FROM history WHERE json_extract(event,'$.kind')='decision')=1
        BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END`)
      const outcome = await sendSubset(ctx)
      const original = await outcome.elementHandle()
      const [write] = actions
      assert.deepEqual(write.ids, [issues[0].id, issues[2].id])
      assert.deepEqual(write.expectedAnswerVersions, issues.map((i) => i.answerVersion).sort())
      const saved = () => db.load()[0].calls['action:' + write.key].result
      assert.deepEqual(saved().resolved, write.ids.slice(0, 1))
      const hold = relay.snapshot().projects[0].storageHold
      assert.ok(hold?.id)
      const retry = outcome.getByRole('button', { name: 'Retry save for Garden' })
      if (failure === 'streamThenLost') await retry.waitFor()
      const check = button('Check saved answers')
      const lost = failure !== 'success'
      if (lost) {
        await check.click()
        await outcome.getByText(/No saved report found/).waitFor()
        await outcome.getByText('Delivery unconfirmed').waitFor()
      } else {
        await outcome.getByText('2 of 2 questions answered').waitFor()
        assert.equal(await check.count(), 0)
        assert.equal(await outcome.getByRole('button', { name: /Answered/ }).count(), 2)
      }
      assert.equal(
        await retry.count(),
        1,
        'The open shared answer outcome must offer Retry save for the held project',
      )
      db.db.exec('DROP TRIGGER fault')
      await retry.click()
      await retry.waitFor({ state: 'detached' })
      await publish()
      if (lost) await check.click()
      await outcome.getByText('2 of 2 questions answered').waitFor()
      assert.ok(await original.evaluate((node) => node.isConnected))
      assert.equal(await outcome.locator('.ac-answer-copy').textContent(), answer)
      assert.deepEqual(
        actions.map((a) => a.type),
        lost
          ? ['resolveGroup', 'readGroupAnswer', 'retryStorage', 'readGroupAnswer']
          : ['resolveGroup', 'retryStorage'],
      )
      const save = actions.find((a) => a.type === 'retryStorage')
      assert.deepEqual(save, { type: 'retryStorage', project: p.id, id: hold.id, key: save.key })
      for (const read of actions.filter((a) => a.type === 'readGroupAnswer'))
        assert.deepEqual(read, { ...write, type: 'readGroupAnswer', receiptKey: write.key, key: read.key })
      const report = { resolved: write.ids, remaining: [] }
      assert.deepEqual(saved(), report)
      assert.deepEqual(await relay.action(write), report)
      assert.deepEqual(
        p.notes.map((n) => n.sources.map((s) => s.issue)),
        [write.ids],
      )
      assert.deepEqual(
        replies,
        ['tool-Opal', 'tool-Iris'].map((request) => ({ request, result: toolResult(answer) })),
      )
    })
  }

  for (const count of [1, 2]) {
    const timing = count === 1 ? 'lost' : 'closeThenLost'
    await t.test('reopens a lost report awaiting save (' + count + ' of 2 accepted)', async (t) => {
      const ctx = await fixture(t, ['Opal', 'Iris'], undefined, timing)
      const { db, relay, page, button, replies, actions, issues, p } = ctx
      const send = relay.client.answer
      relay.client.answer = (request, result) => {
        if (count === 1 && request === 'tool-Iris') throw new Error('Second agent disconnected')
        send(request, result)
      }
      db.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON history
        WHEN json_extract(NEW.event,'$.kind')='decision'
        BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END`)
      const dropped = page.waitForEvent('requestfailed', (req) => req.url().endsWith('/api/action'))
      const outcome = await sendSubset(ctx)
      if (timing === 'lost') await outcome.getByText('Delivery unconfirmed').waitFor()
      await button('Close').click()
      await dropped
      await outcome.waitFor({ state: 'detached' })

      // No pair remains. Even a renamed agent in the stream must not relabel the original recipients.
      const snapshot = structuredClone(relay.snapshot())
      const project = snapshot.projects[0]
      assert.equal(project.issues.filter((i) => !i.closed).length, 2 - count)
      project.workers[0].name = 'Replacement'
      await page.evaluate((s) => window.publish(s), snapshot)
      await button('Project tools').click()
      await button('Attention center').click()
      const open = page.getByRole('button', { name: /Open report/ })
      await open.click()
      const previous = page.getByRole('region', { name: 'Previous shared answer' })
      await previous.getByText('Garden · Previous shared answer').waitFor()
      assert.equal(await previous.locator('.ac-answer-copy').textContent(), answer)
      assert.deepEqual(await previous.locator('p.ac-line strong').allTextContents(), ['Opal', 'Iris'])
      assert.equal(actions.length, 1)
      const [write] = actions
      assert.deepEqual(
        write.ids,
        issues.map((i) => i.id),
      )
      db.db.exec('DROP TRIGGER fault')
      const retry = previous.getByRole('button', { name: 'Retry save for Garden' })
      await retry.click()
      await retry.waitFor({ state: 'detached' })
      await previous.getByRole('button', { name: 'Check saved answers' }).click()
      await previous.getByText(count + ' of 2 questions answered').waitFor()
      await previous.getByText('Opal').locator('..').getByText('Answered').waitFor()
      await previous
        .getByText('Iris')
        .locator('..')
        .getByText(count === 1 ? 'Remaining' : 'Answered')
        .waitFor()
      await button('Done').click()
      assert.equal(await open.count(), 0)
      const [, save, read] = actions
      assert.deepEqual(
        actions.map((a) => a.type),
        ['resolveGroup', 'retryStorage', 'readGroupAnswer'],
      )
      assert.deepEqual(save, {
        type: 'retryStorage',
        project: p.id,
        id: project.storageHold.id,
        key: save.key,
      })
      assert.deepEqual(read, { ...write, type: 'readGroupAnswer', receiptKey: write.key, key: read.key })
      assert.deepEqual(
        replies.map((r) => r.request),
        ['tool-Opal', 'tool-Iris'].slice(0, count),
      )
      assert.deepEqual(
        db.load()[0].notes.map((n) => n.sources.map((s) => s.issue)),
        [write.ids.slice(0, count)],
      )
    })
  }
})
