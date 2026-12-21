// Production UI and Relay host, SQLite and installed Codex app-server. The
// inference endpoint is a script on loopback. All repository work is disposable.
import assert from 'node:assert/strict'
import test from 'node:test'
import { tool } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

test(
  'from a new repository to a visible, acknowledged peer update and its saved receipt',
  { timeout: 60000 },
  async (t) => {
    const assignment = 'Check how many regression cases passed'
    const report = 'The checkout has 47 passing cases out of 50.'
    const instructions = 'Calculate how many cases need attention.'
    let delivered
    const respond = ({ input }, n) => {
      const prompt = input
        .filter((part) => part.role === 'user')
        .flatMap((part) => part.content.map((c) => c.text))
        .at(-1)
      if (n === 1) {
        assert.ok(prompt.includes(assignment))
        return report
      }
      if (n === 2) {
        const id = prompt.match(/^Relay message from Rio \(ID ([^)]+)\)/)?.[1]
        assert.ok(id)
        delivered = { id, prompt }
        assert.ok(prompt.includes(instructions) && prompt.includes(assignment))
        const [, passed, total] = prompt.match(/(\d+) passing cases out of (\d+)/)
        return tool('relay_ack', { id, result: Number(total) - Number(passed) + ' cases need attention.' })
      }
      assert.equal(n, 3, 'Unexpected follow-up inference request')
      assert.deepEqual(JSON.parse(input.at(-1).output), { acted: true })
      return 'Recorded the remaining cases.'
    }
    const { relay, requests, page, errors, actions, current, dialog, map, click, shortcut } =
      await loopbackHost(t, 'map-host', respond)
    // Count form actions from the empty workspace, separately from opening
    // the repository, navigating to Map and running either agent.
    const setup = [
      () => button(page, 'More actions').click(),
      () => shortcut.click(),
      () => click('Create 3 agents'),
      () => click('Review rule'),
      () => dialog.getByLabel(/Note to recipient/).fill(instructions),
      () => dialog.getByLabel(/Include the final report/).check(),
      () => dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now'),
      () => click('Save rule'),
    ]
    const begin = performance.now()
    for (const step of setup) await step()
    await dialog.getByText('Rule active').waitFor()
    const elapsed = Math.round(performance.now() - begin)
    await click('Open Map')
    await button(map, 'Rules 1').waitFor()
    const created = await current()
    assert.equal(created.workers.length, 3)
    assert.equal(created.tasks.length, 0)
    assert.equal(requests.length, 0)
    const idOf = (name) => created.workers.find((w) => w.name === name).id
    const [rule] = created.completionRules
    assert.deepEqual(
      [rule.from, rule.to, rule.defer, rule.includeResult],
      [idOf('Rio'), idOf('Scout'), false, true],
    )
    // Refresh after the timed setup, before using the saved rule. The Map
    // must bind Rio without a manual assignee selection or one-time override.
    await button(map, 'Rules 1').click()
    const newTask = button(map, 'New task for Rio')
    await newTask.waitFor()
    await page.reload()
    await newTask.click()
    const title = dialog.locator('[name=title]')
    const assignee = dialog.getByRole('combobox', { name: /^Assign to/ })
    assert.equal(await assignee.inputValue(), rule.from)
    await title.fill(assignment)
    await dialog.locator('[name=review]').setChecked(false)
    const updates = dialog.locator('.task-updates[open]')
    const recipient = updates.locator('.task-update-row')
    await recipient.waitFor()
    assert.equal(await recipient.count(), 1)
    assert.equal(await updates.getByLabel('Completion updates').inputValue(), 'rules')
    assert.match(await updates.locator('summary').innerText(), /On completion → Scout.*Includes report/s)
    assert.equal(await recipient.locator('strong').innerText(), 'Rio → Scout')
    await recipient.getByText('As soon as possible · Title + note + report').waitFor()
    await button(recipient, 'Edit rule for Scout').click()
    await dialog.getByText('Preview message', { exact: true }).click()
    const preview = await dialog.getByRole('region', { name: 'Message preview' }).textContent()
    const body = 'Automatic update · Completed “' + assignment + '”\n\n' + instructions
    assert.equal(preview, body)
    await dialog.getByText(/The final report will be added if available/).waitFor()
    await click('Close')
    assert.equal(await title.inputValue(), assignment)
    assert.equal(await assignee.inputValue(), rule.from)
    assert.equal(requests.length, 0)
    assert.equal((await current()).tasks.length, 0)
    await click('Assign task')
    const deliveryStart = performance.now()
    const done = await poll(async () => {
      const p = await current()
      if (p.issues.some((i) => !i.closed)) assert.fail(JSON.stringify(p.issues))
      return p.messages[0]?.state === 'acted' && p.workers.every((w) => !w.run) && p
    }, 'the second agent’s acknowledgement')
    const delivery = Math.round(performance.now() - deliveryStart)
    assert.equal(done.messages.length, 1)
    assert.equal(done.tasks.length, 1)
    const [m] = done.messages
    assert.equal(done.tasks[0].status, 'completed')
    assert.equal(done.tasks[0].worker, rule.from)
    assert.equal(done.tasks[0].completionUpdate, undefined)
    assert.equal(done.tasks[0].attempts.length, 1)
    assert.deepEqual(
      [m.task, m.from, m.to, m.completionRule],
      [done.tasks[0].id, rule.from, rule.to, rule.id],
    )
    assert.ok(!m.createdByUser && !m.actedByUser && m.receivedAt && m.actedAt)
    assert.equal(m.result, '3 cases need attention.')
    assert.equal(m.text, preview + '\n\nReport\n' + report)
    assert.equal(delivered.id, m.id)
    assert.ok(delivered.prompt.includes(m.text))
    assert.ok(!m.oneTime && !m.defer)
    assert.equal(m.attempts.length, 1)
    const build = activeMarker(requests[0].input)
    const review = activeMarker(requests[1].input)
    assert.deepEqual(
      [build.mode, build.worker, build.task, build.attempt],
      ['assignment', rule.from, m.task, done.tasks[0].attempts[0].id],
    )
    assert.deepEqual([review.mode, review.worker, review.attempt], ['message', rule.to, m.attempts[0].id])
    const threads = done.workers.map((w) => w.codex).filter(Boolean)
    assert.equal(new Set(threads).size, 2)
    async function inspect() {
      await button(map, 'Messages').click()
      await button(map, 'Replay messages').click()
      const replay = map.getByRole('group', { name: 'Message replay' })
      await replay.getByText(/Automatic update.*Acted on/).waitFor()
      await replay.locator('.map-replay-message').click()
      await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
      const receipt = await dialog.innerText()
      for (const text of [assignment, instructions, report, m.result]) assert.ok(receipt.includes(text))
      await click('Close')
    }
    await inspect()
    await relay.restart(page)
    await inspect()
    await button(map, 'Close replay').click()
    // Locate the same saved direction and inspect just its actual updates
    // after a restart. None of these navigation steps may run either agent.
    async function find(query, label) {
      await page.keyboard.press('ControlOrMeta+k')
      const input = page.getByRole('combobox', { name: 'Search workspace' })
      await input.fill(query)
      await page.getByRole('option', { selected: true }).filter({ hasText: label }).waitFor()
      await input.press('Enter')
    }
    await find('rule Rio Scout', 'Rio → Scout')
    await dialog.getByRole('heading', { name: 'Edit rule' }).waitFor()
    assert.equal(await dialog.getByLabel(/Note to recipient/).inputValue(), instructions)
    await click('Close')
    // With a real server snapshot the same command can open an existing
    // rule or review the opposite direction without creating it.
    await find('connect Rio Scout', 'Rio → Scout')
    await dialog.getByRole('heading', { name: 'Edit rule' }).waitFor()
    assert.equal(await dialog.getByLabel(/Note to recipient/).inputValue(), instructions)
    await click('Close')
    await find('connect Scout -> Rio', 'Scout → Rio')
    await dialog.getByRole('heading', { name: 'New rule' }).waitFor()
    assert.deepEqual(await dialog.locator('.rule-pair strong:visible').allInnerTexts(), ['Scout', 'Rio'])
    assert.equal(await dialog.getByLabel(/Note to recipient/).inputValue(), '')
    await click('Close')
    await find('message flow', 'Preview starter layout')
    const starter = button(dialog, 'Use Message flow')
    await starter.and(page.locator(':focus')).waitFor()
    await starter.press('Enter')
    const captions = map.locator('.map-card-exchange > bdi')
    await captions.first().waitFor()
    assert.deepEqual(await captions.allTextContents(), ['Rule · ' + assignment, 'Rule · ' + assignment])
    await map.getByLabel('Filter messages').selectOption('Standing')
    await button(map, 'Connection matrix').click()
    await dialog.getByText(/Standing rule updates · Matching messages/).waitFor()
    await button(dialog, 'Rio → Scout · 1 message').and(page.locator(':focus')).waitFor()
    await click('Latest receipt')
    await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
    assert.ok((await dialog.innerText()).includes(m.result))
    await click('Close')
    const restored = await current()
    assert.deepEqual(
      restored.messages.map((row) => [row.id, row.task, row.completionRule, row.result]),
      [[m.id, m.task, rule.id, m.result]],
    )
    assert.deepEqual(restored.completionRules, [rule])
    assert.equal(requests.length, 3)
    const sent = actions.map((a) => a.type)
    assert.equal(sent.filter((type) => type === 'completionRule').length, 1)
    assert.equal(sent.filter((type) => type === 'task').length, 1)
    const manualForwards = sent.filter((type) => type === 'message').length
    assert.equal(manualForwards, 0)
    assert.deepEqual(errors, [])
    t.diagnostic(
      JSON.stringify({
        scripted: true,
        setupActions: setup.length,
        setupMs: elapsed,
        assignmentAndReceiptMs: delivery,
        cliThreads: new Set(threads).size,
        requests: requests.length,
        manualForwards,
        previewMatched: delivered.prompt.includes(preview),
      }),
    )
  },
)
