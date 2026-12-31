import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { trial } from '../scripts/live-workflows.mjs'

// Script the provider protocol only. Use Relay's built UI, real local
// server, SQLite database and the same browser steps as the live trial.
async function provider() {
  const { createInterface } = await import('node:readline')
  const { appendFileSync } = await import('node:fs')
  const model = 'test-model'
  const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }))
  let count = 0
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined) continue
    const reply = (result) => send({ id, result })
    if (method === 'thread/start') {
      reply({
        model,
        modelProvider: 'openai',
        cwd: params.cwd,
        thread: { id: 'scratch-' + ++count, cwd: params.cwd, ephemeral: true },
        sandbox: { type: 'readOnly', networkAccess: false },
        approvalPolicy: 'never',
      })
    } else if (method === 'turn/start') {
      const body = JSON.parse(params.input[0].text)
      appendFileSync(process.env.CODEX_HOME + '/requests', JSON.stringify(body) + '\n')
      const result = body.examples
        ? {
            title: 'Compare warehouse returns',
            inputs: ['Warehouse manifest', 'Returns'],
            steps: [
              {
                text: 'Group discrepancies by reason.',
                evidence: body.examples.map(({ number }) => ({
                  number,
                  quote: 'group discrepancies by reason',
                })),
              },
            ],
            preferences: ['Flag missing receipts first.'],
            checks: ['Check the returns against the manifest.'],
          }
        : {
            kind: 'answer',
            text: 'Returns report with missing receipts for ' + (count === 1 ? 'two' : 'three') + ' cartons.',
            name: '',
            fields: [],
            instructions: '',
          }
      const turn = {
        id: 'turn-' + count,
        status: 'completed',
        items: [{ id: 'answer', type: 'agentMessage', text: JSON.stringify(result) }],
      }
      reply({ turn: { id: turn.id } })
      send({ method: 'turn/completed', params: { threadId: params.threadId, turn } })
    } else
      reply(
        {
          'account/read': {
            account: { type: 'chatgpt', email: 'test@example.invalid' },
            requiresOpenaiAuth: true,
          },
          'config/read': { config: { model_provider: 'openai' } },
          'model/list': { data: [{ model, displayName: model, isDefault: true }] },
        }[method] ?? {},
      )
  }
}
test('Today examples survive a server restart and forgetting them clears the saved workflow', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'relay-workflow-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const binary = join(root, 'provider.mjs')
  writeFileSync(binary, '#!/usr/bin/env node\nawait (' + provider.toString() + ')()\n', { mode: 0o700 })
  await trial({ CODEX_BIN: binary, CODEX_HOME: root })
  const requests = readFileSync(join(root, 'requests'), 'utf8')
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row))
  assert.equal(requests.length, 3)
  assert.ok(requests[2].examples.every((example) => example.correction === 'Flag missing receipts first.'))
})
