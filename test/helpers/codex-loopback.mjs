import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { Codex, options, tools } from '../../server/codex.mjs'

export async function until(ready, description) {
  const limit = Date.now() + 5000
  while (!ready()) {
    assert.ok(Date.now() < limit, 'Timeout waiting for ' + description)
    await wait(10)
  }
}
export const tool = (name, args) => ({ name, arguments: JSON.stringify(args) })
const fixedUsage = { input_tokens: 3, output_tokens: 1, total_tokens: 4 }
export async function isolated(t, respond, dynamicTools = tools, usage = fixedUsage) {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'relay-offline-')))
  const env = process.env
  const requests = []
  const errors = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    let answer, count
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      count = requests.push(body)
      answer = await respond(body, count)
    } catch (err) {
      errors.push(err)
      res.writeHead(400)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const responseId = 'resp_' + count
    // Arrays script multiple output items in one Responses stream. Preserve
    // the old single-item IDs used by existing transcript assertions.
    const output = (Array.isArray(answer) ? answer : [answer]).map((part, index) => {
      const suffix = index ? count + '_' + index : count
      return typeof part === 'string'
        ? {
            type: 'message',
            id: 'msg_' + suffix,
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'output_text', text: part, annotations: [] }],
            phase: 'final_answer',
          }
        : {
            type: 'function_call',
            id: 'fn_' + suffix,
            ...part,
            call_id: 'call_' + suffix,
            status: 'completed',
          }
    })
    function send(type, data) {
      res.write('data: ' + JSON.stringify({ type, ...data }) + '\n\n')
    }
    send('response.created', { response: { id: responseId, status: 'in_progress' } })
    for (const [output_index, item] of output.entries()) {
      send('response.output_item.added', {
        output_index,
        item: { ...item, status: 'in_progress', content: [] },
      })
      send('response.output_item.done', { output_index, item })
    }
    send('response.completed', {
      response: {
        id: responseId,
        status: 'completed',
        output,
        usage,
      },
    })
    res.end()
  })
  const c = new Codex()
  t.after(async () => {
    try {
      const stopped = c.proc ? once(c.proc, 'exit') : Promise.resolve()
      c.close()
      await stopped
    } finally {
      server.close()
      server.closeAllConnections()
      process.env = env
      // A CLI helper can finish writing to the disposable home just after exit.
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
    assert.deepEqual(errors, [])
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  process.env = {
    PATH: env.PATH,
    HOME: root,
    CODEX_HOME: root,
    TMPDIR: root,
    OPENAI_BASE_URL: endpoint,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1',
  }
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: root })
  writeFileSync(
    resolve(root, 'config.toml'),
    `
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
model = "gpt-5.2"
model_provider = "relay_mock"
[model_providers.relay_mock]
name = "Relay mock"
base_url = "${endpoint}"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false
requires_openai_auth = false
[analytics]
enabled = false
[feedback]
enabled = false
# Never start a background plugin clone in a disposable test profile.
[features]
plugins = false
`,
  )
  await c.connect()
  const { thread } = await c.rpc('thread/start', { ...options(root), dynamicTools })
  assert.equal(thread.modelProvider, 'relay_mock')
  return { root, c, threadId: thread.id, requests }
}
