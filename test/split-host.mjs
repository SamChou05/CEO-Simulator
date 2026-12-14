// Production Split chats with the installed CLI, a disposable Git repo, SQLite
// and scripted inference on loopback. No provider credentials or live model.
import assert from 'node:assert/strict'
import test from 'node:test'
import { tool } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

test(
  'split chats deliver a reviewed peer message on the right CLI thread and reopen its exact Exchange receipt',
  { timeout: 60000 },
  async (t) => {
    const release = Promise.withResolvers()
    t.after(() => release.resolve())
    const names = new Map()
    const goals = {
      Rio: 'Check how many tests passed the latest build.',
      Scout: 'Find the required test count for one release.',
    }
    const reports = { Rio: 'The build has 37 passing tests.', Scout: 'Each release requires 40 tests.' }
    const instruction = 'Calculate the target for 2 releases using your last report.'
    const respond = async ({ input }, n) => {
      const texts = (role) =>
        input.filter((x) => x.role === role).flatMap((x) => x.content.map((c) => c.text))
      const prompt = texts('user').at(-1)
      if (n <= 2) {
        const marker = activeMarker(input)
        const name = names.get(marker.worker)
        assert.equal(marker.mode, 'assignment')
        assert.ok(prompt.includes(goals[name]))
        // Neither assignment can finish before the host has two active turns.
        await release.promise
        return reports[name]
      }
      if (n === 3) {
        const marker = activeMarker(input)
        assert.equal(marker.mode, 'message')
        assert.equal(names.get(marker.worker), 'Scout')
        const id = prompt.match(/^Relay message from Rio \(ID ([^)]+)\)/)?.[1]
        assert.ok(id && prompt.includes(instruction))
        assert.ok(prompt.includes("Sent by the developer on this agent's behalf."))
        // The calculation needs Scout's own CLI history, never copied into the message.
        assert.deepEqual(texts('assistant'), [reports.Scout])
        const [, per] = texts('assistant')[0].match(/requires (\d+) tests/)
        const [, count] = prompt.match(/(\d+) releases/)
        return tool('relay_ack', { id, result: Number(per) * Number(count) + ' tests required.' })
      }
      assert.equal(n, 4, 'Unexpected follow-up inference request')
      assert.deepEqual(JSON.parse(input.at(-1).output), { acted: true })
      return 'Target recorded.'
    }
    const {
      relay,
      c,
      requests,
      desktop,
      page,
      errors,
      actions,
      current: project,
      click,
      shortcut,
    } = await loopbackHost(t, 'split-host', respond, { reducedMotion: 'reduce' })
    const current = async () => {
      const p = await project()
      if (p.issues.some((i) => !i.closed)) assert.fail(JSON.stringify(p.issues))
      return p
    }
    const editor = (root, name) => root.getByRole('textbox', { name: 'Message ' + name, exact: true })
    await button(page, 'More actions').click()
    await shortcut.click()
    await click('Create 3 agents')
    await click('Open Map')
    await button(page, 'Open Rio conversation').click()
    const created = await current()
    assert.equal(created.completionRules?.length ?? 0, 0)
    for (const w of created.workers) names.set(w.id, w.name)
    const [rio, scout] = ['Rio', 'Scout'].map((name) => created.workers.find((w) => w.name === name).id)
    await editor(page, 'Rio').fill(goals.Rio)
    await page.getByTitle('Thread options').click()
    await page.getByText('Split chats', { exact: true }).click()
    await page
      .getByRole('group', { name: 'Split chats with' })
      .getByRole('button')
      .filter({ hasText: 'Scout' })
      .click()
    const pair = page.getByRole('dialog', { name: 'Split chats', exact: true })
    const chat = (name) => pair.getByRole('region', { name: 'Chat with ' + name, exact: true })
    const field = (name) => editor(chat(name), name)
    await field('Scout').fill(goals.Scout)
    await button(pair, 'Swap sides').click()
    assert.ok((await chat('Rio').boundingBox()).x > (await chat('Scout').boundingBox()).x)
    const divider = pair.getByRole('separator', { name: 'Resize chats' })
    await divider.press('ArrowRight')
    await page.setViewportSize({ width: 390, height: 740 })
    const choose = pair.getByRole('group', { name: 'Choose chat' })
    for (const name of ['Rio', 'Scout']) {
      await button(choose, name).click()
      assert.equal(await field(name).inputValue(), goals[name])
      await field(name).press('Enter')
      if (name === 'Rio') await poll(() => requests.length === 1, 'Rio assignment')
    }
    const active = await poll(async () => {
      const p = await current()
      return requests.length === 2 && p.workers.filter((w) => w.run?.turn).length === 2 && p
    }, 'overlapping assignments')
    await page.setViewportSize(desktop)
    await divider.waitFor()
    assert.equal(await divider.getAttribute('aria-valuenow'), '52')
    for (const { input } of requests) {
      const marker = activeMarker(input)
      const w = active.workers.find((w) => w.id === marker.worker)
      assert.ok(w.codex && marker.attempt && marker.task)
      assert.deepEqual([marker.attempt, marker.task], [w.run.key, w.run.task])
    }
    const threads = new Map(active.workers.filter((w) => w.run).map((w) => [w.id, w.codex]))
    assert.equal(new Set(threads.values()).size, 2)
    release.resolve()
    const done = await poll(async () => {
      const p = await current()
      return (
        p.tasks.length === 2 &&
        p.tasks.every((t) => t.status === 'completed') &&
        p.workers.every((w) => !w.run) &&
        p
      )
    }, 'both completed assignments')
    for (const task of done.tasks) {
      const name = names.get(task.worker)
      assert.equal(task.title, goals[name])
      assert.equal(task.attempts.length, 1)
      await chat(name).getByText(reports[name], { exact: true }).waitFor()
    }

    await field('Rio').fill('Unsent Rio draft')
    await field('Scout').fill('Unsent Scout draft')
    await button(pair, 'Compose from Rio to Scout').click()
    const draft = page.getByRole('dialog', { name: 'New message', exact: true })
    const address = (name) => draft.getByRole('combobox', { name, exact: true }).inputValue()
    assert.equal(await address('From'), rio)
    assert.equal(await address('To'), scout)
    await draft.getByRole('textbox', { name: 'Message', exact: true }).fill(instruction)
    await draft.getByText('This will be sent on behalf of Rio.').waitFor()
    assert.equal(actions.filter((a) => a.type === 'message').length, 0)
    assert.equal((await current()).messages.length, 0)
    assert.equal(requests.length, 2)
    await button(draft, 'Send message').click()
    const receipt = page.getByRole('dialog', { name: 'Message details', exact: true })
    const result = '80 tests required.'
    await receipt.getByText(result, { exact: true }).waitFor()
    const acted = await poll(async () => {
      const p = await current()
      return p.messages[0]?.state === 'acted' && p.workers.every((w) => !w.run) && p
    }, 'a linked receipt')
    assert.equal(acted.messages.length, 1)
    const [m] = acted.messages
    const send = actions.find((a) => a.type === 'message')
    assert.ok(send.exactAddress)
    assert.deepEqual([m.id, m.from, m.to, m.text, m.result], [send.key, rio, scout, instruction, result])
    assert.ok(m.createdByUser && !m.actedByUser && m.receivedAt && m.actedAt)
    assert.deepEqual(
      m.attempts.map((a) => a.worker),
      [scout],
    )
    assert.equal(m.attempt, activeMarker(requests[2].input).attempt)
    // Delivery writes a real peer row for Scout. Rio's outgoing link is
    // synthesized from the receipt. Exchange must handle both sources.
    const delivered = acted.workers.find((w) => w.id === scout).chat
    assert.equal(delivered.filter((row) => row.role === 'peer' && row.id === m.id).length, 1)
    const copies = [
      chat('Rio').locator('.rd-outgoing').filter({ hasText: instruction }),
      chat('Scout').locator('.rd-chat-message').filter({ hasText: instruction }),
    ]
    for (const copy of copies) {
      await page.keyboard.press('Escape')
      await copy.click()
      await receipt.getByText(result, { exact: true }).waitFor()
    }
    await page.keyboard.press('Escape')
    async function checkDrafts() {
      for (const name of ['Rio', 'Scout'])
        assert.equal(await field(name).inputValue(), 'Unsent ' + name + ' draft')
    }
    await checkDrafts()
    await button(pair, 'Exchange').click()
    const exchange = pair.getByRole('complementary', { name: 'Agent exchange' })
    const entry = exchange.locator('.pair-entry')
    await entry.waitFor()
    assert.equal(await entry.count(), 1)
    assert.equal(await entry.getAttribute('data-side'), 'right') // Rio stayed on the swapped side.
    assert.equal(await entry.getAttribute('data-status'), 'acted')
    assert.equal(await entry.locator('.pair-from strong').innerText(), 'You for Rio → Scout')
    assert.equal(await entry.locator('.pair-text').innerText(), instruction)
    const repeat = exchange.getByRole('checkbox', { name: 'Also show these messages in chats' })
    async function checkCopies(visible) {
      assert.equal(await repeat.isChecked(), visible)
      for (const copy of copies) assert.equal(await copy.count(), visible ? 1 : 0)
    }
    await checkCopies(false)
    await repeat.check()
    await checkCopies(true)
    await repeat.uncheck()
    await checkCopies(false)
    await checkDrafts()
    await entry.press('Enter')
    await receipt.getByText(instruction, { exact: true }).waitFor()
    await receipt.getByText(result, { exact: true }).waitFor()
    assert.equal(await receipt.locator('.rd-track [data-reached="true"]').count(), 3)
    // The title and body need not be unique. A temporary browser-only star
    // exposes the exact receipt reference without sending any request.
    const star = button(receipt, 'Star message')
    await star.click()
    const [ref] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:message-stars:v1')))
    assert.deepEqual(ref, [acted.id, false, send.key, rio, scout, 'message', m.at])
    await star.click()
    await page.keyboard.press('Escape')
    await entry.waitFor()
    await checkCopies(false)
    await checkDrafts()
    await button(exchange, 'Close exchange').click()
    await divider.waitFor()
    for (const copy of copies) await copy.waitFor()
    assert.equal(await divider.getAttribute('aria-valuenow'), '52')
    await checkDrafts()
    assert.deepEqual(
      actions.map((a) => a.type).filter((type) => ['task', 'message', 'chat'].includes(type)),
      ['task', 'task', 'message'],
    )
    await relay.restart(page)
    const saved = await current()
    assert.equal(saved.tasks.length, 2)
    assert.deepEqual(
      saved.messages.map((m) => [m.id, m.state, m.result]),
      [[m.id, 'acted', result]],
    )
    await page.goto('about:blank')
    await relay.stop()
    // Read back the CLI's actual turn histories separately from Relay's SQLite state.
    await c.connect()
    for (const [id, threadId] of threads) {
      assert.equal(saved.workers.find((w) => w.id === id).codex, threadId)
      const { thread } = await c.rpc('thread/read', { threadId, includeTurns: true })
      const expected = [saved.tasks.find((task) => task.worker === id).attempts[0].turn]
      if (id === scout) expected.push(saved.messages[0].attempts[0].turn)
      assert.deepEqual(
        thread.turns.map((turn) => turn.id),
        expected,
      )
    }
    assert.equal(requests.length, 4)
    assert.deepEqual(errors, [])
    t.diagnostic(
      JSON.stringify({
        scripted: true,
        overlappingAssignments: done.tasks.length,
        cliThreads: threads.size,
        requests: requests.length,
        receipts: acted.messages.length,
        exchangeReceiptMatched: ref[2] === saved.messages[0].id,
      }),
    )
  },
)
