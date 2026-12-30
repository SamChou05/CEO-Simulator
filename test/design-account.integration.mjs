// Installed Codex CLIs, independent temporary homes and outbound requests
// held on loopback. No model response is needed to verify account ownership.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { deskAssistant } from '../server/desk-assistant.mjs'
import { Store } from '../server/store.mjs'
import { workspaceDesigner } from '../server/workspace-design.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

async function stop(client) {
  if (!client.proc) return
  const stopped = once(client.proc, 'exit')
  client.close()
  await stopped
}

test('design and draft turns pin one Codex account and never fall back', { timeout: 25000 }, async (t) => {
  const hold = Promise.withResolvers()
  const { root, c: primary, requests } = await isolated(t, () => hold.promise)
  const home = join(root, 'editorial')
  mkdirSync(home)
  copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
  const editor = new Codex({ home })
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: primary },
    { id: 'studio', name: 'Studio', client: editor },
  ])
  const store = new Store(':memory:')
  const workspace = new Coordinator(store, pool)
  const design = workspaceDesigner(workspace)
  const ask = deskAssistant(workspace)
  const starts = []
  pool.on('event', ({ method, params }) => {
    if (method === 'turn/started') starts.push(pool.accountOf(params.threadId))
  })
  const ctrl = new AbortController()
  const draft = { space: 'content', mode: 'draft', prompt: 'Draft an editorial brief' }
  const request = 'Build a focus timer'
  try {
    await pool.connect()
    assert.ok(pool.accounts().every((a) => a.online && a.signedIn))
    for (const account of ['', null, ['studio'], 3, 'a'.repeat(41), 'bad/account']) {
      await assert.rejects(ask({ ...draft, account }), /valid Codex account/)
      await assert.rejects(design({ request, account }), /valid Codex account/)
    }
    await assert.rejects(design({ request, account: 'removed' }), /selected Codex account/)
    assert.deepEqual(starts, [])
    const pending = assert.rejects(design({ request, account: 'studio' }, ctrl.signal), /cancelled/)
    await until(() => requests.length === 1, 'named design request')
    assert.deepEqual(starts, ['studio'])
    assert.deepEqual(JSON.parse(requests[0].input.findLast((row) => row.role === 'user').content[0].text), {
      request,
      previous: null,
    })
    ctrl.abort()
    await pending
    const interrupted = assert.rejects(ask({ ...draft, account: 'studio' }), /workspace response/)
    await until(() => requests.length === 2, 'named assistant request')
    await stop(editor)
    await interrupted
    assert.deepEqual(starts, ['studio', 'studio'])
    await assert.rejects(ask({ ...draft, account: 'studio' }), /selected Codex account/)
    await assert.rejects(design({ request, account: 'studio' }), /selected Codex account/)
    const cancelDefault = new AbortController()
    const next = assert.rejects(ask(draft, cancelDefault.signal), /cancelled/)
    await until(() => requests.length === 3, 'default request')
    assert.deepEqual(starts, ['studio', 'studio', 'default'])
    cancelDefault.abort()
    await next
  } finally {
    ctrl.abort()
    hold.resolve([])
    await Promise.all([stop(primary), stop(editor)])
    store.close()
  }
})
