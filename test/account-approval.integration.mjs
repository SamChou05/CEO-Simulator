// Two installed Codex app-servers with disposable homes and a scripted loopback provider.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { accountUsage } from '../server/accounts/usage.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function stop(client) {
  if (!client.proc) return
  const exit = once(client.proc, 'exit')
  client.close()
  await exit
}

test(
  'a dropped CLI approval expires without losing a peer receipt or charging the other account after restart',
  { timeout: 25000 },
  async (t) => {
    const note = 'Check the installation guide.'
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return tool('relay_send', { to: 'Reviewer', kind: 'message', text: note, defer: true })
      if (n === 2 || n === 3 || n === 6) return permission
      if (n === 4) {
        const user = input.filter((i) => i.role === 'user').flatMap((i) => i.content.map((part) => part.text))
        const wire = providerGroup(user, 'relayDeferred', activeMarker(input).groups.relayDeferred)
        const [message] = JSON.parse(wire)
        assert.equal(message.text, note)
        return tool('relay_ack', { id: message.id, result: 'Reviewed.' })
      }
      if (n === 5) return 'Review complete.'
      if (n === 7) return 'Writer finished.'
      throw new Error('Unexpected request')
    })
    // Enable native permission prompts only in the two disposable CLI homes.
    await stop(c)
    const configFile = join(root, 'config.toml')
    writeFileSync(
      configFile,
      readFileSync(configFile, 'utf8').replace('[features]', '[features]\nrequest_permissions_tool = true'),
    )
    const permission = tool('request_permissions', {
      permissions: { file_system: { write: [join(root, 'example.txt')] } },
      reason: 'Can I create an example?',
    })
    const home = join(root, 'reviewer-home')
    mkdirSync(home)
    copyFileSync(configFile, join(home, 'config.toml'))
    const cwd = temporaryRepository(t)
    const file = join(root, 'relay.sqlite')
    async function open(writer) {
      const reviewer = new Codex({ home })
      const accounts = [
        { id: 'default', name: 'Default', client: writer },
        { id: 'work', name: 'Work', client: reviewer },
      ]
      const pool = new CodexPool(accounts)
      const db = new Store(file)
      const close = async () => {
        await Promise.all([stop(writer), stop(reviewer)])
        db.close()
      }
      try {
        await pool.connect()
        for (const { client } of accounts) {
          const { config } = await client.rpc('config/read', {})
          assert.equal(config.model_provider, 'relay_mock')
        }
        if (!db.load().length) db.save(makeProject('Recovery', cwd, 'main'))
        const coordinator = new Coordinator(db, pool)
        const [p] = coordinator.projects
        const act = (type, data) => coordinator.action({ type, project: p.id, key: id(), ...data })
        const approval = (worker) =>
          p.issues.find((i) => i.worker === worker && i.kind === 'permission' && !i.closed)
        const usage = () => {
          const { usage } = coordinator.snapshot().projects[0]
          return accountUsage(p.workers, usage.workers, accounts).rows.map((r) => [
            r.id,
            r.turns,
            r.tokens,
            r.partial,
          ])
        }
        return { p, act, approval, usage, close }
      } catch (error) {
        await close()
        throw error
      }
    }

    const primary = new Codex()
    const first = await open(primary)
    // The CLI reports four tokens per scripted response. Disconnecting during
    // the second response leaves the writer's first report as a partial total.
    const interruptedUsage = [
      ['default', 1, 4, true],
      ['work', 1, 12, false],
    ]
    let writer, reviewer, expired, thread, receipt
    try {
      const { p, act, approval } = first
      writer = await act('worker', { name: 'Writer', role: 'Docs' })
      reviewer = await act('worker', { name: 'Reviewer', role: 'QA', accountId: 'work' })
      await act('task', { worker: writer, title: 'Write the guide' })
      await until(() => approval(writer), 'writer approval')
      assert.equal(approval(writer).method, 'item/permissions/requestApproval')
      expired = approval(writer).id
      thread = p.workers[0].codex
      await act('task', { worker: reviewer, title: 'Review the guide' })
      await until(() => approval(reviewer), 'reviewer approval')
      const pending = approval(reviewer).id
      await stop(primary)
      await until(() => p.tasks[0].status === 'interrupted', 'writer disconnect')
      assert.equal(p.issues.find((i) => i.id === expired).closed, 'Expired')
      assert.equal(approval(reviewer).id, pending)
      await act('resolve', { id: pending, answer: 'Decline' })
      await until(() => p.tasks[1].status === 'completed', 'reviewer completion')
      assert.equal(requests.length, 5)
      assert.deepEqual(first.usage(), interruptedUsage)
      receipt = p.messages[0].id
      assert.equal(p.messages[0].state, 'acted')
    } finally {
      await first.close()
    }

    const next = await open(new Codex())
    try {
      const { p, act, approval } = next
      assert.deepEqual(
        p.tasks.map((row) => row.status),
        ['interrupted', 'completed'],
      )
      assert.equal(p.tasks[1].result, 'Review complete.')
      assert.deepEqual(next.usage(), interruptedUsage)
      assert.equal(p.issues.find((i) => i.id === expired).closed, 'Expired')
      assert.equal(requests.length, 5)
      await act('resume', { id: p.tasks[0].id })
      await until(() => approval(writer), 'fresh approval after resume')
      const current = approval(writer).id
      assert.notEqual(current, expired)
      await assert.rejects(act('resolve', { id: expired, answer: 'Decline' }))
      assert.equal(approval(writer).id, current)
      await act('resolve', { id: current, answer: 'Decline' })
      await until(() => p.tasks[0].status === 'completed', 'writer completion')
      assert.equal(p.workers[0].codex, thread)
      assert.equal(p.tasks[0].result, 'Writer finished.')
      assert.deepEqual(
        p.messages.map((m) => [m.id, m.from, m.to, m.state, m.result]),
        [[receipt, writer, reviewer, 'acted', 'Reviewed.']],
      )
      assert.deepEqual(next.usage(), [
        ['default', 2, 12, true],
        ['work', 1, 12, false],
      ])
      assert.equal(requests.length, 7)
    } finally {
      await next.close()
    }
  },
)
