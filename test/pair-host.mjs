// Production Map and mission planner, installed CLI, local Git and SQLite.
// Inference is scripted on loopback, including the reviewer's tool call.
import assert from 'node:assert/strict'
import test from 'node:test'
import { tool } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

const build = 'Implement the goal'
const review = 'Review the result'
const goal = 'Check 37 regression cases in the checkout.'
const result = 'The checkout passes 34 of 37 cases.'
const assessment = '3 cases need investigation.'
const final = 'Review complete. Check the failing cases before release.'

test(
  'a two-stage Map mission delivers a deferred update and waits for human review',
  { timeout: 60000 },
  async (t) => {
    const release = Promise.withResolvers()
    t.after(() => release.resolve())
    let notice
    const respond = async ({ input }, n) => {
      if (n === 3) {
        assert.deepEqual(JSON.parse(input.at(-1).output), { acted: true })
        return final
      }
      assert.ok(n <= 2, 'Unexpected inference request')
      const marker = activeMarker(input)
      const parts = (role) =>
        input.filter((x) => x.role === role).flatMap((x) => x.content.map((c) => c.text))
      const user = parts('user')
      const body = providerGroup(parts('developer'), 'relayBody', marker.groups.relayBody)
      assert.equal(marker.mode, 'assignment')
      assert.ok(body.includes('Mission: ' + goal))
      if (n === 1) {
        assert.equal(user.at(-1), build)
        assert.equal(marker.groups.relayDeferred, null)
        assert.equal(marker.groups.relayResults, null)
        await release.promise
        const [, count] = body.match(/Mission: Check (\d+) regression cases/)
        return 'The checkout passes 34 of ' + count + ' cases.'
      }
      assert.equal(user.at(-1), review)
      // Verify two distinct channels. The trio's default rule shares a note,
      // while the stage dependency carries the actual result.
      const reports = JSON.parse(providerGroup(user, 'relayResults', marker.groups.relayResults))
      const messages = JSON.parse(providerGroup(user, 'relayDeferred', marker.groups.relayDeferred))
      assert.equal(reports.length, 1)
      const [report] = reports
      assert.deepEqual([report.text, report.source, report.truncated], [result, 'result', false])
      const [source] = JSON.parse(body.match(/^Prerequisite sources: (.+)$/m)[1])
      const p = await current()
      const built = p.tasks.find((t) => t.title === build)
      assert.deepEqual(
        [source.id, source.task, source.worker, source.status],
        [report.id, built.id, built.worker, 'completed'],
      )
      assert.equal(built.status, 'completed')
      assert.equal(source.lastAttempt.id, built.attempts[0].id)
      assert.equal(messages.length, 1)
      notice = messages[0]
      assert.equal(notice.from, 'Rio')
      assert.ok(notice.text.includes(build) && notice.text.includes(p.completionRules[0].note))
      assert.ok(!notice.text.includes(result))
      const [, passed, total] = report.text.match(/passes (\d+) of (\d+) cases/)
      return tool('relay_ack', {
        id: notice.id,
        result: Number(total) - Number(passed) + ' cases need investigation.',
      })
    }
    const { relay, c, requests, page, errors, actions, current, dialog, map, click, shortcut } =
      await loopbackHost(t, 'pair-host', respond)
    await button(page, 'More actions').click()
    await shortcut.click()
    await click('Create 3 agents')
    await click('Review rule')
    assert.equal(await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).inputValue(), 'next')
    assert.ok(!(await dialog.getByLabel(/Include the final report/).isChecked()))
    await click('Save rule')
    await dialog.getByText('Rule active').waitFor()
    await click('Open Map')
    await map.locator('.team-map-link').click()
    await button(map, 'Build and review').click()
    await dialog.locator('[name=goal]').fill(goal)
    const created = await current()
    const agent = (name) => created.workers.find((w) => w.name === name).id
    const [rule] = created.completionRules
    assert.deepEqual(
      [rule.from, rule.to, rule.defer, rule.includeResult],
      [agent('Rio'), agent('Scout'), true, false],
    )
    assert.equal(requests.length, 0)
    assert.equal(created.tasks.length, 0)
    await click('Launch mission')

    const active = await poll(async () => {
      const p = await current()
      if (p.issues.some((i) => !i.closed)) assert.fail(JSON.stringify(p.issues))
      return requests.length === 1 && p.workers.some((w) => w.run?.turn) && p
    }, 'Rio to start while Scout waits')
    assert.equal(active.missions.length, 1)
    const [mission] = active.missions
    assert.equal(mission.goal, goal)
    assert.equal(mission.steps.length, 2)
    const [first, second] = mission.steps.map((step) => active.tasks.find((t) => t.id === step.task))
    assert.deepEqual(
      [first.title, first.worker, first.status, !!first.review, first.deps],
      [build, rule.from, 'working', false, []],
    )
    assert.deepEqual(
      [second.title, second.worker, second.status, second.review, second.deps],
      [review, rule.to, 'waiting', true, [first.id]],
    )
    assert.equal(second.attempts?.length ?? 0, 0)
    assert.deepEqual(
      active.workers.filter((w) => w.run).map((w) => w.id),
      [rule.from],
    )
    assert.equal(active.messages.length, 0)
    release.resolve()
    const done = await poll(async () => {
      const p = await current()
      if (p.issues.some((i) => !i.closed && i.kind !== 'review')) assert.fail(JSON.stringify(p.issues))
      return (
        p.messages[0]?.state === 'acted' &&
        p.issues.some((i) => !i.closed && i.kind === 'review') &&
        p.workers.every((w) => !w.run) &&
        p
      )
    }, 'the automatic receipt and pending review')
    assert.equal(done.tasks.length, 2)
    const task = (id) => done.tasks.find((t) => t.id === id)
    assert.deepEqual([task(first.id).status, task(first.id).result], ['completed', result])
    assert.deepEqual([task(second.id).status, task(second.id).result], ['blocked', final])
    const pending = done.issues.filter((i) => !i.closed)
    assert.deepEqual(
      pending.map((i) => [i.kind, i.task, i.worker]),
      [['review', second.id, rule.to]],
    )
    assert.equal(done.messages.length, 1)
    const [m] = done.messages
    assert.deepEqual(
      [m.id, m.text, m.task, m.completionRule, m.from, m.to],
      [notice.id, notice.text, first.id, rule.id, rule.from, rule.to],
    )
    assert.ok(m.defer && m.receivedAt && m.actedAt && !m.createdByUser && !m.actedByUser)
    assert.equal(m.result, assessment)
    const [delivery] = task(second.id).attempts
    assert.equal(m.attempt, delivery.id)
    assert.deepEqual(delivery.deferred, [m.id])
    await click('Close')
    await button(map, 'Replay messages').click()
    const replay = map.getByRole('group', { name: 'Message replay' })
    await replay.getByText(/Automatic update.*Acted on/).waitFor()
    await replay.locator('.map-replay-message').click()
    await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
    await dialog.getByText(assessment, { exact: true }).waitFor()
    await relay.restart(page)
    const saved = await current()
    assert.deepEqual(
      saved.missions.map((run) => run.id),
      [mission.id],
    )
    assert.equal(saved.workers.filter((w) => w.codex).length, 2)
    assert.deepEqual(
      saved.messages.map((row) => [row.id, row.state, row.result]),
      [[m.id, 'acted', assessment]],
    )
    assert.deepEqual(
      saved.issues.filter((i) => !i.closed).map((i) => i.id),
      [pending[0].id],
    )
    assert.equal(actions.filter((a) => a.type === 'launchMission').length, 1)
    assert.equal(actions.filter((a) => a.type === 'completionRule').length, 1)
    const manualForwards = actions.filter((a) => a.type === 'message').length
    assert.equal(manualForwards, 0)
    assert.deepEqual(
      actions.filter((a) => ['task', 'chat', 'ack', 'resolve'].includes(a.type)),
      [],
    )

    // Verify the installed CLI recorded one assignment turn per worker.
    await page.goto('about:blank')
    await relay.stop()
    await c.connect()
    const threads = new Set()
    for (const [i, stage] of [first, second].entries()) {
      const owner = saved.workers.find((w) => w.id === stage.worker)
      threads.add(owner.codex)
      const marker = activeMarker(requests[i].input)
      const { attempts } = saved.tasks.find((t) => t.id === stage.id)
      assert.equal(attempts.length, 1)
      assert.deepEqual([marker.task, marker.worker, marker.attempt], [stage.id, owner.id, attempts[0].id])
      const { thread } = await c.rpc('thread/read', { threadId: owner.codex, includeTurns: true })
      assert.deepEqual(
        thread.turns.map((row) => row.id),
        [attempts[0].turn],
      )
    }
    assert.equal(threads.size, 2)
    assert.equal(requests.length, 3)
    assert.deepEqual(errors, [])
    t.diagnostic(
      JSON.stringify({
        scripted: true,
        cliThreads: threads.size,
        turns: saved.tasks.reduce((count, task) => count + task.attempts.length, 0),
        requests: requests.length,
        manualForwards,
        pendingReviews: pending.length,
      }),
    )
  },
)
