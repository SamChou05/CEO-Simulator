// Real production browser, Relay host, SQLite and installed Codex app-server.
// The only inference is scripted locally. Use the same dynamic tool schema
// as production and only the stable addresses delivered on those threads.
import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tool } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

test(
  'follow a peer question through a file handoff, resumed task, paired receipts and a host restart',
  { timeout: 60000 },
  async (t) => {
    const title = 'Check the sign-in field with the reviewer'
    const question = 'Which field should the sign-in dialog send?'
    const answer = 'Use the loginEmail field.'
    const files = 'schema.ts#L2-L3'
    const start = Promise.withResolvers()
    const reply = Promise.withResolvers()
    t.after(() => {
      start.resolve()
      reply.resolve()
    })
    let rio, scout, questionId
    let rioCalls = 0,
      scoutCalls = 0
    const respond = async ({ input }, n) => {
      assert.ok(n <= 5, 'unexpected extra inference request')
      const prompts = input.filter((x) => x.role === 'user').flatMap((x) => x.content.map((c) => c.text))
      const user = prompts.at(-1)
      if (user.startsWith('Relay question from Rio ')) {
        if (++scoutCalls === 1) {
          assert.equal(activeMarker(input).worker, scout)
          assert.ok(user.includes(question))
          questionId = /^Relay question from Rio \(ID ([^)]+)\)/.exec(user)[1]
          const to = /relay_send to="([^"]+)"/.exec(user)[1]
          assert.equal(to, rio)
          await reply.promise
          return tool('relay_send', {
            kind: 'handoff',
            replyTo: questionId,
            to,
            text: answer,
            files,
            remaining: 'Use the field in the dialog.',
          })
        }
        assert.ok(JSON.parse(input.at(-1).output).message)
        return 'Schema sent to the builder.'
      }
      if (++rioCalls === 1) {
        assert.equal(activeMarker(input).worker, rio)
        assert.ok(user.includes(title))
        await start.promise
        return tool('relay_send', { kind: 'question', to: 'Scout', text: question })
      }
      if (rioCalls === 2) {
        assert.ok(JSON.parse(input.at(-1).output).message)
        return 'Waiting for Scout to confirm the field.'
      }
      assert.equal(activeMarker(input).worker, rio)
      assert.ok(prompts.some((text) => text.includes(title)))
      assert.match(user, /^Relay handoff from Scout /)
      assert.ok(user.includes(files) && user.includes(answer))
      const field = /Use the (\w+) field/.exec(user)[1]
      return 'Confirmed field: ' + field
    }
    const { page, map, dialog, actions, errors, requests, relay, shortcut, click, current } =
      await loopbackHost(t, 'sequence-host', respond, { reducedMotion: 'reduce' })
    const check = async () => {
      const p = await current()
      if (p.issues.some((i) => !i.closed)) assert.fail(JSON.stringify(p.issues))
      return p
    }
    const diagram = map.getByRole('region', { name: 'Message sequence' })
    const play = map.getByRole('group', { name: 'Message replay' })
    const selected = diagram.locator('[aria-current=step]')
    const choose = (name) => button(map, name).click()
    try {
      await button(page, 'More actions').click()
      await shortcut.click()
      await click('Create 3 agents')
      await click('Open Map')
      const project = await check()
      rio = project.workers.find((w) => w.name === 'Rio').id
      scout = project.workers.find((w) => w.name === 'Scout').id
      writeFileSync(
        join(project.cwd, 'schema.ts'),
        '// reviewed fields\nexport interface Login {\n  loginEmail: string\n}\n',
      )
      await choose('Customize map')
      await click('Live')
      await click('Done')
      await choose('Open Rio conversation')
      const editor = page.getByRole('textbox', { name: 'Message Rio', exact: true })
      await editor.fill(title)
      await editor.press('Enter')
      await poll(() => requests.length === 1, 'Rio’s assignment')
      await click('Close')
      await button(map, 'Activity for Rio').click()
      await dialog.getByText('Assignment turn active').waitFor()
      await click('Close agent activity')
      await choose('Messages')
      await choose('Follow new messages')
      await choose('Sequence diagram')
      start.resolve()
      await selected.getByText(question).waitFor()
      await poll(
        async () => questionId && !(await check()).workers.find((w) => w.id === rio).run,
        'the requesting turn to pause',
      )
      assert.equal(await button(play, 'Follow latest message').getAttribute('aria-pressed'), 'true')
      reply.resolve()
      const done = await poll(async () => {
        const p = await check()
        return p.tasks[0]?.status === 'completed' && p.workers.every((w) => !w.run) && p
      }, 'Rio to finish the same assignment')
      const [sent, ask] = done.messages
      assert.equal(done.messages.length, 2)
      assert.equal(done.tasks.length, 1)
      const [task] = done.tasks
      assert.equal(task.result, 'Confirmed field: loginEmail')
      assert.equal(task.attempts.length, 2)
      assert.equal(ask.id, questionId)
      assert.equal(ask.result, answer)
      assert.deepEqual(
        [sent.from, sent.to, sent.replyTo, sent.resume, sent.files],
        [scout, rio, ask.id, task.id, files],
      )
      assert.equal(new Set(done.workers.map((w) => w.codex).filter(Boolean)).size, 2)
      await selected.getByText(answer).waitFor()
      assert.equal(await selected.locator('.sequence-arrow').getAttribute('data-reverse'), 'true')
      await choose('Open receipt for step 2')
      const both = dialog.getByRole('region', { name: 'Question and answer' })
      await both.getByText(answer, { exact: true }).waitFor()
      await click('View original question')
      await both.getByText('Question receipt').waitFor()
      await click('View reply')
      await click('Open in Files · Scout · ' + files)
      await button(page, 'Line 3').and(page.locator(':focus')).waitFor()
      assert.equal(await page.getByLabel('Start line').inputValue(), '2')
      await button(page, 'Pin lines').click()
      await button(page, 'Unpin lines').waitFor()
      await click('Back')
      await click('Close')
      assert.equal(await play.getByRole('slider').inputValue(), '2')
      await relay.restart(page)
      await choose('Messages')
      await choose('Replay messages')
      await choose('Filter replay by task')
      await dialog.getByText(title, { exact: true }).click()
      await choose('Sequence diagram')
      await selected.getByText(question).waitFor()
      await choose('Next message')
      await selected.getByText(answer).waitFor()
      assert.equal(await diagram.locator('.sequence-row').count(), 2)
      assert.match(await selected.locator('.sequence-gap').textContent(), /^\+/)
      // Re-enter from the roster rather than the task. Neither direction
      // has a standing rule, but the two real directed receipts remain.
      await choose('Close replay')
      await choose('Rules')
      await choose('Connection matrix')
      await click('Messages')
      await click('Find pair')
      const finder = page.getByRole('dialog', { name: 'Find pair' })
      await finder.getByRole('combobox', { name: 'Sender' }).selectOption(rio)
      await finder.getByRole('combobox', { name: 'Recipient' }).selectOption(scout)
      await button(finder, 'Jump').click()
      await button(dialog, 'Rio → Scout · 1 message').and(page.locator(':focus')).waitFor()
      await click('Swap sender and recipient')
      await click('Open exchange')
      const history = dialog.getByRole('complementary', { name: 'Agent exchange' })
      await history.getByText(question).waitFor()
      await history.getByText(answer).waitFor()
      assert.equal(await history.locator('.pair-entry').count(), 2)
      // Only the explicit choice reads the current file. Keep this a draft.
      const draft = dialog.getByRole('textbox', { name: 'Message Scout', exact: true })
      const reads = () => actions.filter((action) => action.type === 'readFile').length
      const before = reads()
      await draft.pressSequentially('Check @line:schema')
      await dialog.getByRole('option', { name: files, exact: true }).waitFor()
      assert.equal(reads(), before)
      await draft.press('Tab')
      await page.waitForFunction((text) => document.activeElement?.value === text, 'Check ' + files)
      assert.equal(reads(), before + 1)
      const direction = history.getByRole('combobox', { name: 'Conversation direction' })
      await direction.selectOption(scout)
      await history.getByText(answer).waitFor()
      assert.equal(await history.getByText(question).count(), 0)
      await click('Swap sides')
      assert.equal(await direction.inputValue(), scout)
      assert.equal(await draft.inputValue(), 'Check ' + files)
      await direction.selectOption('')
      await history.getByText(question).waitFor()
      await click('Close split chats')
      await choose('Connection matrix')
      await click('Scout → Rio · 1 message')
      await click('Latest receipt')
      await both.getByText(answer, { exact: true }).waitFor()
      await click('View in sequence')
      await selected.getByText(answer).waitFor()
      assert.equal(await play.getByRole('slider').inputValue(), '2')
      const restored = await check()
      assert.deepEqual(
        restored.messages.map((m) => m.id),
        [sent.id, ask.id],
      )
      assert.equal(actions.filter((a) => a.type === 'message').length, 0)
      assert.deepEqual([requests.length, rioCalls, scoutCalls], [5, 3, 2])
      assert.deepEqual(errors, [])
      t.diagnostic(
        JSON.stringify({
          scripted: true,
          cliThreads: 2,
          assignmentAttempts: task.attempts.length,
          peerReceipts: done.messages.length,
          manualForwards: 0,
          reopenedAfterRestart: true,
          matrixDirections: 2,
          filteredSender: 'Scout',
          pinnedDraft: files,
        }),
      )
    } finally {
      start.resolve()
      reply.resolve()
    }
  },
)
