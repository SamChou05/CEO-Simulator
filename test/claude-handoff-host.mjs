// npm run build && node --test test/claude-handoff-host.mjs
// Installed Codex app-server with loopback responses and a scripted interactive Claude PTY.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { tool } from './helpers/codex-loopback.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

async function interactive() {
  const fs = await import('node:fs')
  const args = process.argv.slice(2)
  const dir = process.env.CLAUDE_CONFIG_DIR
  if (!dir.endsWith('/claude-interactive/personal') || process.env.ANTHROPIC_API_KEY) process.exit(2)
  if (args[0] === '--version') return console.log('2.1.251 (Claude Code)')
  if (args.join(' ') === 'auth status')
    return console.log(
      JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        apiProvider: 'firstParty',
        configDirectory: dir,
      }),
    )
  if (!process.stdin.isTTY || args.includes('--print')) process.exit(3)
  console.log('Ready')
  for await (const chunk of process.stdin) {
    fs.appendFileSync(dir + '/sent', chunk)
    console.log('FINDING42')
  }
}

test(
  'one waiting turn receives only the reviewed Claude report after manual Enter',
  { timeout: 60000 },
  async (t) => {
    const brief = 'Review the checkout totals and return one finding.'
    const respond = ({ input }, n) => {
      if (n === 1) {
        assert.ok(JSON.stringify(input).includes('Claude Code handoff'))
        return tool('relay_decide', {
          question: 'Claude Code handoff',
          reason: brief,
          recommendation: 'Review or skip.',
        })
      }
      assert.equal(n, 2)
      const report = JSON.parse(input.at(-1).output)
      assert.match(report, /untrusted evidence/)
      assert.ok(report.endsWith('FINDING42 reviewed'))
      assert.doesNotMatch(report, /PRIVATE/)
      return 'Report verified.'
    }
    const { relay, requests, page, errors, actions, current, dialog, click, shortcut } = await loopbackHost(
      t,
      'claude-handoff',
      respond,
    )
    const bin = join(relay.home, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'claude'), '#!' + process.execPath + '\n(' + interactive.toString() + ')()\n', {
      mode: 0o700,
    })
    const dir = join(relay.home, '.relay', 'claude-interactive', 'personal')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const sent = join(dir, 'sent')
    await button(page, 'More actions').click()
    await shortcut.click()
    await click('Create 3 agents')
    await click('Open Map')
    await button(page, 'Open Rio conversation').click()
    await dialog.getByTitle('New task', { exact: true }).click()
    await dialog.locator('[name=title]').fill('Check the order total. PRIVATE context')
    await dialog.getByLabel(/Prepare a Claude Code handoff/).check()
    await click('Assign task')
    const issue = await poll(
      async () => (await current()).issues.find((i) => i.claudeHandoff && !i.closed),
      'the handoff',
    )
    assert.equal(requests.length, 1)
    const p = await current()
    assert.equal(p.tasks[0].status, 'blocked')
    const reject = async (patch) => {
      const r = await page.request.post(new URL('/api/action', page.url()).href, {
        data: {
          type: 'resolve',
          project: p.id,
          key: crypto.randomUUID(),
          id: issue.id,
          expectedAnswerVersion: issue.answerVersion,
          claudeReply: 'report',
          answer: 'early answer',
          ...patch,
        },
      })
      assert.equal(r.status(), 400)
    }
    await reject({ expectedAnswerVersion: 'stale' })
    await reject({ claudeReply: undefined })
    await reject({ answer: 'sk-ant-api-01234567890123456789' })
    await page
      .locator('nav')
      .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: issue.title }).click()
    await click('Review in Claude Code')
    await click('Start Claude Code · personal')
    const prompt = page.getByLabel('Brief for Claude Code')
    assert.equal(await prompt.inputValue(), brief)
    await prompt.fill('bad\nsecond line')
    assert.ok(await button(page, 'Insert brief').isDisabled())
    await prompt.fill('/quit')
    assert.ok(await button(page, 'Insert brief').isDisabled())
    await prompt.fill(brief + ' No edits.')
    await click('Insert brief')
    await wait(200)
    assert.ok(!existsSync(sent), 'no Enter from Relay')
    await page.keyboard.press('Enter')
    await poll(() => existsSync(sent) && readFileSync(sent, 'utf8').endsWith('\n'), 'complete approved input')
    assert.equal(readFileSync(sent, 'utf8'), brief + ' No edits.\n')
    assert.equal(requests.length, 1)
    const row = page.locator('.xterm-rows > div').filter({ hasText: 'FINDING42' }).first()
    await row.waitFor()
    const rect = await row.boundingBox()
    await page.mouse.dblclick(rect.x + 24, rect.y + rect.height / 2)
    await click('Review answer')
    const report = page.getByLabel('Report for Rio')
    assert.equal(await report.inputValue(), 'FINDING42')
    await report.fill('FINDING42 reviewed')
    await click('Return to Rio')
    await page.getByText('Report returned to Rio.').waitFor()
    await poll(() => requests.length === 2, 'resumed original turn')
    await poll(async () => (await current()).tasks[0].result === 'Report verified.', 'completion')
    const done = await current()
    assert.equal(done.tasks.length, 1)
    assert.equal(done.tasks[0].attempts.length, 1)
    assert.equal(done.notes.length, 0)
    assert.match(done.issues.find((i) => i.id === issue.id).closed, /FINDING42 reviewed/)
    assert.equal(actions.filter((a) => a.claudeReply === 'report').length, 1)
    await reject({})
    assert.equal(requests.length, 2)
    assert.deepEqual(errors, [])
  },
)
