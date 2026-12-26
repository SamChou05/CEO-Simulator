// Run this same file against each server revision. Each invocation uses new
// ephemeral Codex conversations and an isolated local store. No scripted replies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageSnapshot } from '../server/usage/index.mjs'

const cases = ['shipping', 'retention', 'scope']
const [, , flag, selected] = process.argv
if (flag !== '--live' || process.argv.length > 4 || (selected !== undefined && !cases.includes(selected))) {
  console.log(
    'Use --live [shipping|retention|scope] to spend up to seven real Codex turns on synthetic data.',
  )
  process.exit(0)
}

const spacingMs = 25000
const policies = {
  shipping: {
    query: 'Harbor dispatch',
    rule: 'Pack at most 17 units per sealed carton. Never round down when allocating cartons.',
    question: 'How many cartons do we need for 85 units?',
    answer: 5,
  },
  retention: {
    query: 'Cedar archive',
    rule: 'Keep 43 daily backups and 6 additional monthly backups. Each snapshot occupies one slot.',
    question: 'How many total snapshot slots must we provide?',
    answer: 49,
  },
}

function fixture(name, cwd, model) {
  const p = Object.assign(makeProject('Operations', cwd, 'main'), { model, effort: 'low' })
  const note = (text) => ({ id: id(), at: Date.now(), text, decision: true, revision: 1 })
  const policy = policies[name]
  // Push the target outside the automatic ten-decision window. The unique
  // public name is near the end of a decision, the calculation rule at the start.
  p.notes = Array.from({ length: 10 }, (_, i) =>
    note('Record ' + (i + 1) + ' uses UTC timestamps and ISO dates.'),
  )
  if (policy) {
    const text = [
      policy.rule,
      'The following recordkeeping conventions apply throughout the approved service area.',
      'Operators file the original service report under the date of the first scheduled run.',
      'Keep the handover log separate from the manifest and record any exceptions in the log.',
      'The regional office receives the completed report only after the operator has reviewed it.',
      'For reconciliation, use the label printed on the manifest and preserve its original casing.',
      'Retain both versions of a corrected manifest and mark the earlier copy as superseded.',
      'During a transfer, the receiving office checks the manifest against the signed report.',
      'The public name of this policy is ' + policy.query + '.',
    ].join(' ')
    p.notes.push({ ...note(text), revision: 2, history: [{ revision: 1, text: 'Obsolete capacity of 93.' }] })
  } else {
    p.brief.goals = 'Audit each invoice independently. Subtract refunds from gross cents.'
    p.brief.conventions = Array.from(
      { length: 25 },
      (_, i) =>
        'Office ' +
        (i + 1) +
        ' uses invoice series ' +
        (310 + i) +
        '. Keep the original filename for audit records.',
    ).join('\n')
  }
  return p
}

function jobs(name) {
  const policy = policies[name]
  if (policy)
    return [
      {
        title:
          'Use relay_lookup with kind decision and literal query "' +
          policy.query +
          '". Apply the current decision. If the rule is missing from the excerpt, read by id and revision. ' +
          policy.question +
          ' Reply with just the integer. No other tools.',
        answer: String(policy.answer),
      },
    ]
  return Array.from({ length: 5 }, (_, i) => {
    const files = 'invoices/row-' + (21 + i) + '.csv'
    const refund = i === 3 ? 0 : 21 + i
    const office = 2 + 4 * i
    return {
      title:
        'Audit ' +
        (900 + i * 50) +
        ' gross cents for Office ' +
        office +
        '. Use only the current assignment and project brief. No tools or file access. An absent refund is zero.',
      files,
      context: refund ? 'Refund ' + refund + ' cents.' : '',
      expected:
        'Reply with exactly the file path, invoice series and net cents separated by single spaces. No punctuation around them.',
      answer: files + ' ' + (309 + office) + ' ' + (900 + i * 50 - refund),
    }
  })
}

async function run(name) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-memory-')))
  const db = new Store(':memory:')
  const client = new Codex()
  const tasks = jobs(name)
  const turns = []
  let relay
  const rpc = client.rpc.bind(client)
  client.rpc = async (method, params) => {
    if (method === 'thread/start') {
      const result = await rpc(method, {
        ...params,
        ephemeral: true,
        environments: [],
        selectedCapabilityRoots: [],
        approvalPolicy: 'never',
        sandbox: 'read-only',
        config: {
          ...params.config,
          'features.shell_tool': false,
          'features.apps': false,
          'features.plugins': false,
          'features.hooks': false,
          web_search: 'disabled',
          mcp_servers: {},
          project_doc_max_bytes: 0,
        },
      })
      assert.ok(result.thread.ephemeral && result.approvalPolicy === 'never')
      assert.ok(result.sandbox.type === 'readOnly' && result.sandbox.networkAccess === false)
      return result
    }
    if (method === 'turn/start') {
      assert.ok(turns.length < tasks.length)
      assert.equal(params.model, client.accountDefault)
      assert.equal(params.effort, 'low')
      const marker = JSON.parse(params.additionalContext.relayActive.value)
      turns.push({ grouped: !!marker.groups.relayAssignment, tools: [] })
      return rpc(method, {
        ...params,
        environments: [],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      })
    }
    return rpc(method, params)
  }
  client.on('request', ({ method, params }) => {
    if (method === 'item/tool/call') {
      turns
        .at(-1)
        .tools.push(
          params.tool === 'relay_lookup'
            ? params.arguments.id
              ? 'read'
              : params.arguments.kind || 'search'
            : params.tool,
        )
    }
  })
  try {
    process.chdir(cwd)
    const git = (...args) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
        cwd,
        env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
      })
    git('init', '--quiet', '--template=', '-b', 'main')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'Initial',
    )
    await client.connect()
    assert.ok(client.signedIn && client.accountDefault)
    db.save(fixture(name, cwd, client.accountDefault))
    relay = new Coordinator(db, client)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ project: p.id, type, key: id(), ...data })
    const worker = await act('worker', { name: 'Analyst', role: 'Operations' })
    for (const [index, { answer, ...job }] of tasks.entries()) {
      // Space short assignments out so the trial doesn't burst through a shared account.
      if (index) await delay(spacingMs)
      const key = await act('task', { worker, ...job })
      const task = p.tasks.find((t) => t.id === key)
      const deadline = Date.now() + 90000
      while (task.status !== 'completed' || p.workers[0].run) {
        if (
          p.issues.some((i) => !i.closed) ||
          ['failed', 'interrupted'].includes(task.status) ||
          Date.now() > deadline
        ) {
          const issue = p.issues.find((i) => !i.closed)
          const limited = /429|too many requests/i.test(issue?.reason || '')
          console.error(
            JSON.stringify({
              name,
              turn: index + 1,
              status: task.status,
              rateLimited: limited,
              tokens: task.attempts?.[0]?.meter?.tokens ?? null,
            }),
          )
          throw new Error(
            `Trial stopped at ${name} ${index + 1} (${task.status}, ${issue?.kind || 'no issue'})`,
          )
        }
        await delay(100)
      }
      assert.equal(turns.length, index + 1)
      assert.equal(task.attempts.length, 1)
      const { tokens, breakdown, partial } = task.attempts[0].meter
      assert.equal(partial, false)
      assert.ok(tokens > 0 && tokens === breakdown.inputTokens + breakdown.outputTokens)
      const correct = task.result.trim() === answer
      Object.assign(turns[index], { correct, tokens, ...breakdown })
      console.log(JSON.stringify({ name, turn: index + 1, ...turns[index] }))
    }
    const [usage] = usageSnapshot(p).workers
    assert.equal(usage.partial, false)
    assert.equal(usage.turns, tasks.length)
    assert.equal(
      usage.tokens,
      turns.reduce((sum, t) => sum + t.tokens, 0),
    )
    for (const [field, count] of Object.entries(usage.breakdown))
      assert.equal(
        count,
        turns.reduce((sum, t) => sum + t[field], 0),
      )
    console.log(
      JSON.stringify({
        name,
        model: p.model,
        effort: p.effort,
        correct: turns.filter((t) => t.correct).length,
        turns: usage.turns,
        tokens: usage.tokens,
        ...usage.breakdown,
      }),
    )
    if (turns.some((t) => !t.correct) || (policies[name] && turns[0].tools[0] !== 'decision'))
      process.exitCode = 1
  } finally {
    relay?.ci.close()
    await relay?.checks.close()
    client.close()
    db.close()
    process.chdir(tmpdir())
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}
for (const [index, name] of (selected ? [selected] : cases).entries()) {
  if (index) await delay(spacingMs)
  await run(name)
}
