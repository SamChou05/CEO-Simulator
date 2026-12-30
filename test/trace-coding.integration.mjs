// Installed Codex app-server, disposable checkout and scripted Responses endpoint.
// No live account, contributor's checkout or external provider is involved.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { traceService } from '../server/traces.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'installed Codex records actual commands, tools and an Inbox decision across restart',
  { timeout: 20000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return tool('exec_command', { cmd: 'cat PRIVATE_FILE', login: false })
      if (n === 2) {
        assert.match(input.at(-1).output, /PRIVATE_CONTENT/)
        return tool('relay_lookup', { query: 'PRIVATE_QUERY' })
      }
      if (n === 3)
        return tool('request_permissions', {
          permissions: { file_system: { write: [join(root, 'PRIVATE_FILE')] } },
          reason: 'PRIVATE_REASON',
        })
      if (n === 4) return tool('exec_command', { cmd: 'cat PRIVATE_MISSING', login: false })
      if (n === 5)
        return tool('exec_command', {
          cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: PRIVATE_ADDED\n+PRIVATE_CHANGE\n*** End Patch\nPATCH",
          login: false,
        })
      return 'PRIVATE_RESPONSE'
    })
    const offline = once(c, 'offline')
    c.close()
    await offline
    const config = join(root, 'config.toml')
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace('[features]', '[features]\nrequest_permissions_tool = true'),
    )
    writeFileSync(join(root, 'PRIVATE_FILE'), 'PRIVATE_CONTENT')
    await c.connect()

    const file = join(root, '.git', 'trace.sqlite')
    let store = new Store(file)
    t.after(() => store.close())
    const api = traceService(store.db)
    api.request({ space: 'coding', action: 'settings', enabled: true, days: 30, expected: 0 })
    const relay = new Coordinator(store, c)
    const p = makeProject('PRIVATE_PROJECT', root, 'main')
    relay.projects.push(p)
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const worker = await act('worker', { name: 'Reviewer', role: 'Reviewer' })
    await act('task', { worker, title: 'Read PRIVATE_FILE and report the result.' })
    await until(() => p.issues.length, 'native permission request')
    assert.equal(p.issues[0].kind, 'permission')
    await act('resolve', { id: p.issues[0].id, answer: 'Decline' })
    await until(() => !p.workers[0].run, 'Codex turn completion')
    assert.equal(p.tasks[0].status, 'completed')
    assert.equal(requests.length, 6)
    assert.equal(readFileSync(join(root, 'PRIVATE_ADDED'), 'utf8').trim(), 'PRIVATE_CHANGE')
    const inspect = { space: 'coding', action: 'inspect' }
    const before = api.request(inspect).runs
    store.close()
    store = new Store(file)
    const after = traceService(store.db).request(inspect).runs
    assert.deepEqual(after, before)
    assert.doesNotMatch(JSON.stringify(after), /PRIVATE_/)
    assert.equal(after.length, 1)
    const [run] = after
    assert.equal(run.status, 'succeeded')
    assert.deepEqual(
      run.events.map(({ kind, tool }) => [kind, tool]),
      [
        ['tool.started', 'command'],
        ['tool.succeeded', 'command'],
        ['tool.started', 'other'],
        ['tool.succeeded', 'other'],
        ['approval.requested', 'other'],
        ['approval.rejected', 'other'],
        ['tool.started', 'command'],
        ['tool.failed', 'command'],
        ['tool.started', 'file'],
        ['tool.succeeded', 'file'],
        ['change.applied', 'file'],
      ],
    )
  },
)
