// npm run build && node --test test/provider-hub-host.mjs
// Installed Codex app server with loopback replies. All additional CLIs are simulated.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tool } from './helpers/codex-loopback.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

import { scripted } from './helpers/claude-sdk-cli.mjs'

const hasSDK = existsSync(
  new URL(
    '../scripts/claude-local/node_modules/@anthropic-ai/claude-agent-sdk/package.json',
    import.meta.url,
  ),
)

async function fake() {
  const fs = await import('node:fs')
  const { createInterface } = await import('node:readline')
  const { HOME, CODEX_HOME } = process.env
  let provider = process.argv[1].split('/').at(-1)
  if (provider === 'agy') provider = 'gemini'
  const account = provider === 'codex' ? CODEX_HOME : HOME
  const marker = account + '/native'
  if (process.argv[2] === 'login') {
    if (process.argv[3] === '--status') {
      if (!fs.existsSync(marker)) process.exit(3)
      return console.log('Signed in as test@private.invalid (Google OAuth).')
    }
    return fs.writeFileSync(marker, 'private')
  }
  if (!fs.existsSync(marker)) process.exit(2)
  const model = provider + '-one'
  const configOptions = [
    { id: 'model', type: 'select', currentValue: model, options: [{ value: model, name: model }] },
  ]
  const sessionId = 'private-session'
  const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }))
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined) continue
    const reply = (result) => send({ id, result })
    if (provider === 'codex') {
      if (method === 'thread/start') {
        if (
          !params.ephemeral ||
          params.model !== model ||
          params.environments.length ||
          params.dynamicTools.length ||
          params.sandbox !== 'read-only'
        )
          process.exit(5)
        reply({
          model,
          modelProvider: 'openai',
          cwd: params.cwd,
          thread: { id: 'scratch', cwd: params.cwd, ephemeral: true },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        })
        continue
      }
      if (method === 'turn/start') {
        if (
          params.threadId !== 'scratch' ||
          params.model !== model ||
          !params.input[0].text.includes('Verify team calculation')
        )
          process.exit(6)
        const turn = {
          id: 'scratch-turn',
          status: 'completed',
          items: [{ id: 'answer', type: 'agentMessage', text: 'Codex checked 703' }],
        }
        reply({ turn: { id: turn.id } })
        send({ method: 'turn/completed', params: { threadId: 'scratch', turn } })
        continue
      }
      reply(
        {
          'account/read': {
            account: { type: 'chatgpt', email: 'work@private.invalid' },
            requiresOpenaiAuth: true,
          },
          'config/read': { config: { model_provider: 'openai' } },
          'model/list': { data: [{ model, displayName: model, isDefault: true }] },
        }[method] ?? {},
      )
      continue
    }
    if (method === 'initialize')
      reply({
        protocolVersion: 1,
        agentInfo: { name: provider === 'gemini' ? 'Antigravity ACP Server' : provider },
        agentCapabilities: {},
      })
    if (method === 'session/new') reply({ sessionId, configOptions })
    if (method === 'session/set_config_option') reply({ configOptions })
    if (method === 'session/prompt') {
      if (params.prompt[0].text.includes('PRIVATE') || fs.readdirSync('.').length) process.exit(4)
      const prompt = params.prompt[0].text
      const team = prompt.includes('Verify team calculation')
      fs.writeFileSync(
        account + (team ? (prompt.includes('Give the final') ? '/final' : '/team') : '/sent'),
        'sent',
        { flag: 'wx' },
      )
      let text = 'Confirmed by ' + provider
      if (team && prompt.includes('Lead this text-only'))
        text = '{"requests":[{"route":1,"goal":"Verify team calculation"}]}'
      if (team && prompt.includes('Give the final') && prompt.includes('Codex checked 703'))
        text = 'Reviewed by ' + provider
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        },
      })
      reply({ stopReason: 'end_turn' })
    }
  }
}

function prepare(relay) {
  delete relay.env.RELAY_DB
  const bin = join(relay.home, '.local/bin')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  for (const cmd of ['codex', 'agy', 'copilot', 'grok'])
    writeFileSync(join(bin, cmd), '#!' + process.execPath + '\n(' + fake.toString() + ')()\n', {
      mode: 0o700,
    })
  writeFileSync(join(bin, 'claude'), '#!' + process.execPath + '\n(' + scripted.toString() + ')()\n', {
    mode: 0o700,
  })
  const wrapper = join(relay.home, 'dispatch')
  writeFileSync(
    wrapper,
    '#!/bin/sh\ncase "$CODEX_HOME" in "$HOME"/.relay/*) exec "$HOME/.local/bin/codex" "$@" ;; *) exec codex "$@" ;; esac\n',
    { mode: 0o700 },
  )
  relay.env.CODEX_BIN = wrapper
}

test(
  'Settings connects named profiles and a lead delegates only to selected text models in one turn',
  { timeout: 75000 },
  async (t) => {
    const rows = [
      ['Google', 'gemini', 'math'],
      ['GitHub Copilot', 'copilot', 'work'],
      ['Grok Build', 'grok', 'second'],
    ]
    const approved = []
    const respond = ({ input }, n) => {
      if (n > 1)
        assert.equal(
          JSON.parse(input.at(-1).output).answer,
          rows[n - 2][1] === 'claude' ? '703' : 'Confirmed by ' + rows[n - 2][1],
        )
      if (n === rows.length + 1) return 'Verified all reports.'
      const route = approved[n - 1]
      assert.ok(JSON.stringify(input).includes(route))
      return tool('relay_delegate', {
        route,
        to: 'Checker' + n,
        role: 'Reviewer',
        goal: 'Review sample ' + n,
      })
    }
    const { relay, requests, page, errors, current, dialog, click, shortcut } = await loopbackHost(
      t,
      'subscriptions',
      respond,
      {},
      prepare,
    )
    page.setDefaultTimeout(8000)
    await page.locator('aside .connection').press('Enter')
    const hub = page.getByRole('region', { name: 'Provider subscriptions' })
    await hub.waitFor()
    const endpoint = new URL('/api/provider-profiles', page.url()).href
    for (const data of [
      { provider: 'unknown', name: 'x' },
      { provider: 'grok', name: '../test' },
      { provider: 'copilot', name: 'x', executable: '/bin/true' },
    ]) {
      const invalid = await page.request.post(endpoint, { data: { action: 'connect', ...data } })
      assert.equal(invalid.status(), 400)
    }
    for (const [title, provider, name] of [['Codex', 'codex', 'studio'], ...rows]) {
      const group = hub.getByRole('region', { name: title + ' accounts', exact: true })
      await button(group, provider === 'codex' ? 'Add account' : 'Connect').click()
      await group.getByLabel(title + ' profile label').fill(name)
      await button(group, 'Connect ' + title).click()
      await group
        .getByText(name + ' · Ready', { exact: false })
        .first()
        .waitFor()
      const row = (await relay.state()).subagentAccounts.find(
        (a) => a.provider === provider && a.account === name,
      )
      assert.equal(row.choices.length, 1)
      if (provider !== 'codex') approved.push(row.choices[0].key)
    }
    await button(page, 'Manage profiles').click()
    await page.getByLabel('New Claude profile label').fill('personal')
    await button(page, 'Add profile').click()
    await button(page, 'Sign in with browser').click()
    await button(page, 'Open in Terminal · personal').waitFor()
    if (hasSDK) {
      const account = 'Subscription · personal'
      await hub
        .getByText(account + ' · Ready', { exact: false })
        .first()
        .waitFor()
      rows.push(['Claude Code', 'claude', account])
      const profile = (await relay.state()).subagentAccounts.find((a) => a.personal)
      approved.push(profile.choices.find((choice) => choice.model === 'claude-sonnet-4-6').key)
    }
    await button(page, 'Hide profiles').click()
    assert.equal(requests.length, 0)
    const enrolled = await relay.state()
    const google = enrolled.subagentAccounts.find((a) => a.provider === 'gemini')
    const conflict = await page.request.post(endpoint, {
      data: { action: 'connect', provider: 'codex', name: google.account },
    })
    assert.equal(conflict.status(), 400)
    const state = await relay.state()
    assert.doesNotMatch(JSON.stringify(state.subagentAccounts), /private.invalid|private-session|\.relay\//)
    await button(page, 'Close settings').click()
    await button(page, 'More actions').click()
    await shortcut.click()
    await click('Create 3 agents')
    await click('Open Map')
    await button(page, 'Open Luna conversation').click()
    await dialog.getByTitle('New task', { exact: true }).click()
    await dialog.locator('[name=title]').fill('Review each example. PRIVATE')
    await page.locator('summary').filter({ hasText: 'Subagent models' }).click()
    await button(page, 'Adjust team size limit').click()
    await page.getByLabel('Team size limit').fill('6')
    await button(page, 'Save settings').click()
    await page.locator('[name=title]').waitFor()
    assert.equal(await dialog.locator('[name=title]').inputValue(), 'Review each example. PRIVATE')
    await button(page, 'Use current settings').click()
    const filter = page.getByLabel('Filter subagent models')
    if (!(await filter.isVisible()))
      await page.locator('summary').filter({ hasText: 'Subagent models' }).click()
    for (const [title, provider, name] of rows) {
      const model = provider === 'claude' ? 'claude-sonnet-4-6' : provider + '-one'
      await filter.fill(model)
      await page
        .getByRole('group', { name: title + ' · ' + name })
        .getByRole('checkbox', { name: model })
        .check()
    }
    await click('Assign task')
    await poll(async () => (await current()).tasks[0]?.result === 'Verified all reports.', 'reports')
    const [task] = (await current()).tasks
    assert.deepEqual(
      task.subagents.map((x) => [x.provider, x.account, x.status]),
      rows.map(([, p, n]) => [p, n, 'completed']),
    )
    assert.equal(requests.length, rows.length + 1)
    assert.equal(task.attempts.length, 1)
    assert.ok(!existsSync(join(relay.home, '.relay', 'acp', 'grok', 'work', 'sent')))
    // Reverse direction. The selected lead receives only the task. The named
    // Codex account must answer in a fresh ephemeral thread, never Luna's.
    await page.keyboard.press('Escape')
    await button(page, 'Open Luna conversation').click()
    await dialog.getByTitle('New task', { exact: true }).click()
    await dialog.locator('[name=title]').fill('Verify team calculation')
    const lead = hasSDK ? 'claude' : 'gemini'
    await dialog
      .getByLabel('Lead model', { exact: true })
      .selectOption(approved[rows.findIndex(([, p]) => p === lead)])
    await page.locator('summary').filter({ hasText: 'Subagent models' }).click()
    await page.getByRole('group', { name: 'Codex · studio' }).getByRole('checkbox').check()
    await click('Assign task')
    await poll(async () => {
      const team = (await current()).tasks.find((t) => t.title === 'Verify team calculation')
      assert.notEqual(team?.status, 'failed', JSON.stringify(team))
      return team?.result === 'Reviewed by ' + lead
    }, 'reverse model team')
    const team = (await current()).tasks.find((t) => t.title === 'Verify team calculation')
    assert.equal(team.subagentGrant.lead.provider, lead)
    assert.equal(team.subagents[0].account, 'studio')
    assert.equal(team.attempts[0].cwd, '')
    assert.equal(team.subagents[0].result, 'Codex checked 703')
    assert.equal(requests.length, rows.length + 1)
    await relay.restart(page)
    await poll(
      async () =>
        (await relay.state()).subagentAccounts.filter((a) => a.choices.length).length === rows.length + 1,
      'restored profiles',
    )
    const restored = (await relay.state()).subagentAccounts.flatMap((a) => a.choices)
    assert.ok(!restored.some((x) => approved.includes(x.key)))
    assert.equal(requests.length, rows.length + 1)
    await page.locator('aside .connection').press('Enter')
    await page.setViewportSize({ width: 375, height: 760 })
    await hub.waitFor()
    assert.ok(await hub.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await button(hub.getByRole('region', { name: 'Grok Build accounts' }), 'Disconnect').click()
    await poll(
      async () => !(await relay.state()).subagentAccounts.some((a) => a.provider === 'grok'),
      'disconnect',
    )
    assert.ok(
      (await relay.state()).subagentAccounts.some((a) => a.provider === 'copilot' && a.state === 'Ready'),
    )
    const wrongOrigin = await page.request.post(endpoint, {
      headers: { Origin: 'https://other.invalid' },
      data: { action: 'disconnect', provider: 'copilot', name: 'work' },
    })
    assert.equal(wrongOrigin.status(), 403)
    assert.deepEqual(errors, [])
  },
)
