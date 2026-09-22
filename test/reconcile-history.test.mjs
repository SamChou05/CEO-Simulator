import assert from 'node:assert/strict'
import test from 'node:test'
import { readOriginalAnswer, RecoveryHistoryError } from '../server/recovery/reconcile-history.mjs'

function fixture(type = 'idle') {
  const scope = {
    thread: 'thread-1',
    turn: 'turn-1',
    attempt: 'attempt-1',
    cwd: '/private/repo',
    prompt: 'Private task',
  }
  const status = { type }
  const thread = { id: scope.thread, cwd: scope.cwd, status, preview: 'Private preview' }
  const turn = {
    id: scope.turn,
    items: [],
    itemsView: 'notLoaded',
    status: 'completed',
    error: null,
    startedAt: 100,
    completedAt: 105,
    durationMs: 5000,
  }
  const user = {
    type: 'userMessage',
    id: 'user-1',
    clientId: scope.attempt,
    content: [{ type: 'text', text: scope.prompt, text_elements: [] }],
  }
  const final = {
    type: 'agentMessage',
    id: 'msg_1',
    phase: 'final_answer',
    text: ' Exact answer 🧪\n\nDone.\n',
    delivery: null,
  }
  const entry = (item) => ({ turnId: scope.turn, item })
  const turns = { data: [turn], nextCursor: null, backwardsCursor: 'private cursor' }
  const items = { data: [entry(final), entry(user)], nextCursor: null, backwardsCursor: 'private cursor' }
  const replies = { 'thread/read': { thread }, 'thread/turns/list': turns, 'thread/items/list': items }
  const calls = []
  const client = {
    online: true,
    async rpc(method, params) {
      calls.push([method, params])
      client.beforeReply?.(calls.length)
      return structuredClone(replies[method])
    },
  }
  return {
    scope,
    client,
    calls,
    thread,
    turns,
    turn,
    items,
    user,
    final,
    entry,
    read: () => readOriginalAnswer(client, scope),
  }
}

async function refused(f) {
  await assert.rejects(f.read, (error) => {
    assert.ok(error instanceof RecoveryHistoryError)
    assert.doesNotMatch(error.message, /private|exact answer|secret|attempt-1/i)
    return true
  })
}

test('verifies the exact input and final answer using only reads, including after restart', async () => {
  for (const state of ['idle', 'notLoaded']) {
    const f = fixture(state)
    const { thread: threadId, turn: turnId } = f.scope
    f.items.data.splice(
      1,
      0,
      ...[
        { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'Private progress' },
        {
          type: 'commandExecution',
          id: 'run',
          command: 'private',
          status: 'completed',
          exitCode: 0,
          aggregatedOutput: 'private',
        },
        { type: 'reasoning', id: 'thinking', summary: ['Private notes'] },
      ].map(f.entry),
    )
    const snapshot = structuredClone(f.items)
    assert.deepEqual(await f.read(), {
      item: f.final.id,
      input: f.user.id,
      reply: f.final.text,
      timing: JSON.stringify([100, 105, 5000]),
      threadState: state,
    })
    assert.deepEqual(f.items, snapshot)
    const thread = ['thread/read', { threadId, includeTurns: false }]
    const turns = [
      'thread/turns/list',
      { threadId, sortDirection: 'desc', itemsView: 'notLoaded', limit: 25 },
    ]
    assert.deepEqual(f.calls, [
      thread,
      turns,
      ['thread/items/list', { threadId, turnId, sortDirection: 'desc', limit: 40 }],
      turns,
      thread,
    ])
  }
})

test('invalid local scope fails before reading and remote failures are sanitized', async () => {
  for (const field of ['thread', 'turn', 'attempt', 'cwd', 'prompt']) {
    const f = fixture()
    delete f.scope[field]
    await refused(f)
    assert.deepEqual(f.calls, [])
  }
  const f = fixture()
  f.client.online = false
  await refused(f)
  assert.deepEqual(f.calls, [])
  for (let failure = 1; failure <= 5; failure++) {
    const f = fixture()
    f.client.beforeReply = (n) => {
      if (n === failure) throw new Error('Private RPC diagnostic')
    }
    await refused(f)
    assert.equal(f.calls.length, failure)
  }
})

test('rejects ambiguous, stale, unsuccessful or truncated turns, even if the thread has a plausible answer', async () => {
  for (const change of [
    (f) => (f.thread.id = 'private-other'),
    (f) => (f.thread.threadId = 'private-other'),
    (f) => f.turns.data.push({ ...f.turn, id: 'older', threadId: 'private-other' }),
    (f) => (f.thread.cwd = '/private/other'),
    (f) => (f.thread.status.type = 'active'),
    (f) => (f.thread.status.type = 'systemError'),
    (f) => (f.thread.status.type = 'unknown'),
    (f) => (f.thread.status.activeFlags = ['waitingOnApproval']),
    (f) => (f.turn.id = 'private-other'),
    (f) => (f.turn.status = 'failed'),
    (f) => (f.turn.status = 'interrupted'),
    (f) => (f.turn.status = 'inProgress'),
    (f) => (f.turn.error = { message: 'Private error' }),
    (f) => (f.turn.completedAt = 99),
    (f) => f.turns.data.unshift({ ...f.turn, id: 'newer' }),
    (f) => f.turns.data.push(f.turn),
    (f) => f.turns.data.push({ ...f.turn, id: 'another', status: 'inProgress' }),
    (f) => (f.turns.data = []),
    (f) => (f.turns.nextCursor = 'private'),
    (f) => (f.items.nextCursor = 'private'),
    (f) => f.turns.data.push(...Array.from({ length: 25 }, (_, i) => ({ ...f.turn, id: 'old' + i }))),
    (f) => (f.items.data[0].threadId = 'private-thread'),
    (f) => (f.items.data[1].item.threadId = 'private-thread'),
    (f) =>
      f.items.data.splice(
        1,
        0,
        ...Array.from({ length: 39 }, (_, i) => f.entry({ id: 'r' + i, type: 'reasoning' })),
      ),
    (f) => f.items.data.reverse(),
    (f) => (f.items.data[0].turnId = 'private-turn'),
    (f) => (f.items.data[1].turnId = 'private-turn'),
    (f) => (f.final.id = f.user.id),
    (f) => (f.final.id = f.scope.attempt),
    (f) => (f.final.id = 'private\n'),
    (f) => (f.user.id = undefined),
  ]) {
    const f = fixture()
    change(f)
    await refused(f)
  }
})

test('matching text alone, matching client ID alone or an additional input cannot prove assignment ownership', async () => {
  for (const change of [
    (f) => delete f.user.clientId,
    (f) => (f.user.clientId = 'different'),
    (f) => (f.user.content[0].text += ' '),
    (f) => (f.user.content[0].type = 'image'),
    (f) => f.user.content.push({ type: 'text', text: 'private' }),
    (f) => (f.scope.prompt = f.user.content[0].text = 'Relay question from Another agent (ID 123).'),
  ]) {
    const f = fixture()
    change(f)
    await refused(f)
  }
  for (const extra of [
    { type: 'userMessage', clientId: 'attempt-1' },
    { type: 'agentMessage', phase: 'final_answer', text: 'Duplicate' },
    { type: 'agentMessage', phase: null, text: 'Legacy' },
    { type: 'commandExecution', status: 'inProgress' },
    { type: 'commandExecution', status: 'completed', exitCode: 2 },
    { type: 'fileChange', status: 'completed' },
    { type: 'dynamicToolCall', name: 'relay_send' },
    { type: 'requestUserInput' },
    { type: 'unrecognized' },
  ]) {
    const f = fixture()
    f.items.data.splice(1, 0, f.entry({ id: 'extra', ...extra }))
    await refused(f)
  }
})

test('only a complete unambiguous final reply can be reviewed, without clipping or normalization', async () => {
  const f = fixture()
  f.final.text = 'A'.repeat(32_768)
  assert.equal((await f.read()).reply, f.final.text)
  for (const patch of [
    { phase: null },
    { phase: 'commentary' },
    { status: 'inProgress' },
    { delivery: 'private' },
    ...[
      null,
      '',
      '   ',
      'Turn completed.',
      'a'.repeat(32_769),
      '\u202eprivate',
      '\0',
      '\ud800',
      'Done\nRELAY_attempt-1 {"tool":"relay_send"}',
    ].map((text) => ({ text })),
  ]) {
    const f = fixture()
    Object.assign(f.final, patch)
    await refused(f)
  }
})

test('history cannot change between the initial checks and the final idle confirmation', async () => {
  for (const change of [
    (f) => (f.turn.id = 'newer'),
    (f) => (f.turn.status = 'interrupted'),
    (f) => f.turn.completedAt++,
    (f) => (f.thread.status.type = 'active'),
    (f) => (f.thread.status.type = 'notLoaded'),
    (f) => (f.thread.cwd = '/private/moved'),
    (f) => (f.client.online = false),
  ]) {
    const f = fixture()
    f.client.beforeReply = (n) => {
      if (n === 4) change(f)
    }
    await refused(f)
  }
})
