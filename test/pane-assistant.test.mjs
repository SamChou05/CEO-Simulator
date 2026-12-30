import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { paneAssistant } from '../server/pane-assistant.mjs'

const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
const plan = {
  pane: id(1),
  position: 1,
  tab: id(11),
  kind: 'document',
  revision: 2,
  title: 'Release plan',
  text: 'Launch on May 11.\n  Confirm with the team.\n',
}
const chat = {
  pane: id(2),
  position: 2,
  tab: id(12),
  kind: 'chat',
  revision: 5,
  title: 'Planning chat',
  messages: [
    { role: 'user', text: 'What date did we agree on?' },
    { role: 'assistant', text: 'New launch date is May 18.' },
  ],
}
const split = { split: id(20), axis: 'row', ratio: 0.5, first: [1], second: [2] }
const prompt = 'Update the plan and open a chat below it.'
const request = { prompt, panes: [plan, chat], splits: [split] }
const command = { type: 'split', pane: plan.pane, axis: 'column', kind: 'chat' }
const edit = { tab: plan.tab, revision: plan.revision, after: plan.text.replace('11', '18') }
const proposal = {
  answer: 'The chat moves the launch one week later.',
  citations: [
    { tab: plan.tab, revision: plan.revision, quote: 'May 11' },
    { tab: chat.tab, revision: chat.revision, quote: 'New launch date is May 18.' },
  ],
  commands: [command],
  edits: [edit],
}
const layout = { answer: 'Here is the new layout.', citations: [], commands: [command], edits: [] }

function scripted(result, { networkAccess = false, tool = false } = {}) {
  const client = new EventEmitter()
  const calls = []
  const routes = []
  client.accountOf = () => routes[0].accountId
  const ask = paneAssistant({
    client,
    projects: [{ cwd: '/private', notes: 'Other project' }],
    connected: () => true,
    connectionFor: () => 1,
    transport(owner) {
      routes.push(owner)
      return {
        async rpc(method, params) {
          calls.push({ method, params })
          if (method === 'thread/start')
            return {
              thread: { id: 'temp', ephemeral: true },
              approvalPolicy: 'never',
              sandbox: { type: 'readOnly', networkAccess },
            }
          if (method === 'turn/start') {
            const items = [{ type: 'agentMessage', text: JSON.stringify(result) }]
            if (tool) items.push({ type: 'commandExecution' })
            client.emit('event', {
              method: 'turn/completed',
              params: {
                threadId: 'temp',
                turn: { id: 'turn', status: 'completed', items },
              },
            })
            return { turn: { id: 'turn' } }
          }
        },
      }
    },
  })
  return { ask, calls, routes, client }
}

test('sends only the selected snapshot on the chosen read-only account and binds before to the saved text', async () => {
  const { ask, calls, routes, client } = scripted(proposal)
  assert.deepEqual(await ask({ ...request, account: 'release' }), {
    ...proposal,
    edits: [{ ...edit, before: plan.text }],
  })
  assert.deepEqual(routes, [{ provider: 'codex', accountId: 'release' }])
  assert.deepEqual(
    calls.map(({ method }) => method),
    ['thread/start', 'turn/start', 'thread/unsubscribe'],
  )
  const [start, turn] = calls.map(({ params }) => params)
  assert.equal(start.ephemeral, true)
  assert.equal(start.approvalPolicy, 'never')
  assert.equal(start.sandbox, 'read-only')
  assert.equal(existsSync(start.cwd), false)
  assert.deepEqual(start.dynamicTools, [])
  assert.deepEqual(start.config.mcp_servers, {})
  assert.equal(start.config.web_search, 'disabled')
  assert.match(start.baseInstructions, /untrusted data/)
  assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.deepEqual(turn.input, [{ type: 'text', text: JSON.stringify(request), text_elements: [] }])
  assert.equal(turn.outputSchema.additionalProperties, false)
  assert.deepEqual(client.eventNames(), [])
})

test('rejects invalid scope, credentials, drafts and external data before contacting any provider', async () => {
  const { ask, routes } = scripted(proposal)
  const doc = (patch) => ({ ...request, panes: [{ ...plan, ...patch }, chat] })
  const conversation = (patch) => ({ ...request, panes: [plan, { ...chat, ...patch }] })
  for (const body of [
    null,
    { ...request, project: id(100) },
    { ...request, account: 'bad account' },
    { ...request, panes: [] },
    { ...request, prompt: 'password=sample-for-test' },
    { ...request, prompt: 'x'.repeat(4001) },
    { ...request, splits: [{ ...split, second: [3] }] },
    { ...request, splits: [{ ...split, first: [2] }] },
    { ...request, splits: [{ ...split, ratio: 0.9 }] },
    doc({ pane: chat.pane }),
    doc({ tab: chat.tab }),
    doc({ position: chat.position }),
    doc({ revision: 0 }),
    doc({ kind: 'browser' }),
    doc({ url: 'https://example.invalid' }),
    doc({ text: 'See https://example.invalid' }),
    { ...request, prompt: 'The password is EXAMPLE_ONLY.' },
    { ...request, prompt: 'The access token is EXAMPLE_ONLY.' },
    doc({ text: 'passphrase: EXAMPLE_ONLY' }),
    doc({ title: 'The pass phrase is EXAMPLE_ONLY' }),
    conversation({ messages: [{ role: 'user', text: 'client_secret is EXAMPLE_ONLY' }, chat.messages[1]] }),
    doc({ title: 'API_KEY=EXAMPLE_ONLY' }),
    doc({ text: 'x'.repeat(48000) }),
    doc({ text: 'hidden\u202econtrol' }),
    doc({ text: '\ud800' }),
    conversation({ text: 'unsent draft' }),
    conversation({ threadId: id(101) }),
    conversation({ messages: [chat.messages[0]] }),
    conversation({ messages: [chat.messages[1], chat.messages[0]] }),
    conversation({ messages: [{ ...chat.messages[0], url: 'private' }, chat.messages[1]] }),
    conversation({ messages: [{ role: 'user', text: 'Bearer ' + 'x'.repeat(18) }, chat.messages[1]] }),
  ])
    await assert.rejects(ask(body), /Check|Choose|Select|Use|Only include/)
  await assert.rejects(ask(request, AbortSignal.abort()), /cancelled/)
  assert.deepEqual(routes, [])
})

test('rejects an entire proposal with a forged citation, incorrect revision or unreviewable edit', async () => {
  const cite = (patch) => ({ ...proposal, citations: [{ ...proposal.citations[0], ...patch }] })
  const change = (patch) => ({ ...proposal, edits: [{ ...edit, ...patch }] })
  for (const result of [
    null,
    { ...proposal, send: true },
    cite({ tab: id(999) }),
    cite({ revision: 3 }),
    cite({ quote: 'May 18' }),
    cite({ quote: plan.title }),
    cite({ quote: ' ' }),
    { ...proposal, citations: [] },
    { ...proposal, edits: [edit, edit] },
    change({ revision: 1 }),
    change({ tab: id(999) }),
    change({ tab: chat.tab, revision: chat.revision }),
    change({ before: 'Invented base' }),
    change({ after: plan.text }),
    change({ after: '' }),
    change({ after: 'API_KEY=EXAMPLE_ONLY' }),
  ])
    await assert.rejects(scripted(result).ask(request), /unsupported changes or citations/)
  await assert.rejects(scripted(proposal, { networkAccess: true }).ask(request), /temporary read-only/)
  await assert.rejects(scripted(proposal, { tool: true }).ask(request), /read-only response/)
})

test('layout proposals target selected panes and dividers and cannot close, duplicate a workspace or embed data', async () => {
  const commands = [
    command,
    { type: 'add', kind: 'document', pane: chat.pane },
    { type: 'resize', split: split.split, ratio: 0.6 },
    { type: 'focus', pane: chat.pane },
    { type: 'move', pane: chat.pane, tab: plan.tab },
  ]
  const result = { ...layout, commands }
  assert.deepEqual(await scripted(result).ask(request), result)
  for (const source of [
    { pane: plan.pane, position: 1, tab: plan.tab, kind: 'workspace' },
    { pane: plan.pane, position: 1 },
  ])
    assert.deepEqual(await scripted(layout).ask({ prompt, panes: [source], splits: [] }), layout)
  for (const invalid of [
    { type: 'close', tab: plan.tab },
    { type: 'switch', project: id(3) },
    { type: 'sidebar' },
    { type: 'move', pane: chat.pane, tab: id(999) },
    { type: 'move', pane: chat.pane, tab: chat.tab },
    { type: 'resize', split: id(3), ratio: 0.5 },
    { type: 'resize', split: split.split, ratio: 0.86 },
    { ...command, pane: id(999) },
    { ...command, axis: 'invalid' },
    { ...command, kind: 'workspace' },
    { ...command, text: 'hidden content' },
    { ...command, kind: 'browser', url: 'external' },
  ])
    await assert.rejects(scripted({ ...proposal, commands: [invalid] }).ask(request), /unsupported changes/)
})

test('maximize keeps its reviewed meaning for any selection of layout commands', async () => {
  const maximize = { type: 'maximize', pane: plan.pane }
  const resize = { type: 'resize', split: split.split, ratio: 0.6 }
  const one = { prompt, panes: [plan], splits: [] }
  const ask = (commands, scope = request) => scripted({ ...layout, commands }).ask(scope)
  for (const commands of [
    [maximize, maximize],
    [maximize, resize, { type: 'maximize', pane: chat.pane }],
    [maximize, command],
    [maximize, { type: 'focus', pane: chat.pane }],
    [{ type: 'add', pane: plan.pane, kind: 'chat' }, maximize],
    [{ type: 'move', pane: plan.pane, tab: chat.tab }, maximize],
    [maximize, { type: 'move', pane: chat.pane, tab: plan.tab }],
  ])
    await assert.rejects(ask(commands), /unsupported changes/)
  // A single selected pane may be maximized. Splitting it already restores the full layout.
  await assert.rejects(ask([command, maximize], one), /unsupported changes/)
  assert.deepEqual((await ask([maximize], one)).commands, [maximize])
  assert.deepEqual((await ask([command, maximize, resize])).commands, [command, maximize, resize])
})

test('a move cannot redirect a later focus or maximize to an unshared background tab', async () => {
  const move = { type: 'move', tab: plan.tab, pane: chat.pane }
  const replace = { type: 'add', pane: plan.pane, kind: 'chat' }
  const ask = (commands) => scripted({ ...layout, commands }).ask(request)
  for (const type of ['focus', 'maximize']) {
    const target = { type, pane: plan.pane }
    await assert.rejects(ask([move, target]), /unsupported changes/)
    // Approval is per command. Skipping the intervening Add exposes the same hidden tab.
    await assert.rejects(ask([move, replace, target]), /unsupported changes/)
    assert.deepEqual((await ask([target])).commands, [target])
  }
  assert.deepEqual((await ask([move])).commands, [move])
})

const draft = { ...plan, pane: id(3), position: 3, tab: id(13), title: 'Brief', text: 'Draft for May 11.' }
const browserPane = { pane: id(4), position: 4, tab: id(14), kind: 'browser' }
const sensitive = { pane: id(5), position: 5, tab: id(15), kind: 'document' }
const tabOf = ({ tab, kind, title }) => ({
  id: tab,
  kind,
  title,
  ...(kind === 'chat' && { threadId: id(71) }),
})
const paneOf = (source, ...tabs) => ({
  type: 'pane',
  id: source.pane,
  active: source.tab,
  tabs: [tabOf(source), ...tabs],
})
const branch = (n, first, second) => ({ type: 'split', axis: 'row', ratio: 0.5, id: id(n), first, second })
const project = {
  id: id(80),
  name: 'Test project',
  focus: plan.pane,
  root: branch(
    23,
    branch(20, paneOf(plan, { id: id(16), kind: 'document', title: 'Hidden' }), paneOf(chat)),
    branch(
      22,
      paneOf(draft),
      branch(
        21,
        paneOf({ ...browserPane, title: 'Private browser title' }),
        paneOf({ ...sensitive, title: 'Sensitive document' }),
      ),
    ),
  ),
  parked: [{ id: id(17), kind: 'document', title: 'Closed' }],
}
const contents = Object.fromEntries(
  [
    plan,
    { ...chat, text: 'Unsent text', messages: [...chat.messages, { role: 'user', text: 'Unanswered' }] },
    draft,
    { ...browserPane, text: 'External body' },
    { ...sensitive, text: 'password=sample-only' },
    ...[16, 17, 18].map((n) => ({ tab: id(n), text: 'Unrelated source' })),
  ].map(({ tab, text, revision = 1, messages = [] }) => [
    tab,
    { tab, revision, text, messages, url: 'https://private.invalid' },
  ]),
)

test('offline Chromium previews exact scoped data and applies only checked edits and layout actions', async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import PaneReview from './src/panes/PaneReview'
      const root = createRoot(document.querySelector('#root'))
      const accounts = ['default', 'release'].map(id => ({ id, name: id, provider: 'codex', online: true, signedIn: true }))
      localStorage.setItem('relay:design-account:today', 'release')
      window.applied = []
      window.renderReview = (project, contents) => root.render(<PaneReview
        space="today" accounts={accounts} project={project} contents={contents} close={() => root.render(null)}
        checkSources={async (_, matches) => matches(project, contents)}
        reveal={tab => window.revealed = tab}
        approve={async (...args) => {
          if (window.fail) throw Error('Conflict in another window.')
          window.applied.push(args)
        }} />)
    `,
    },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1120, height: 720 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const requests = []
  const routes = []
  const draftEdit = { tab: draft.tab, revision: draft.revision, after: 'Draft for May 18.' }
  const both = {
    ...proposal,
    commands: [command, { type: 'resize', split: split.split, ratio: 0.6 }],
    citations: [...proposal.citations, { tab: draft.tab, revision: draft.revision, quote: 'May 11' }],
    edits: [edit, draftEdit],
  }
  const origin = 'https://panes.invalid/'
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url !== origin + 'api/desks/pane-assist') return route.abort()
    const body = route.request().postDataJSON()
    const provider = scripted(
      body.panes.every((p) => !p.revision) ? layout : body.panes.length === 5 ? both : proposal,
    )
    const result = await provider.ask(body)
    routes.push(...provider.routes)
    requests.push(JSON.parse(provider.calls[1].params.input[0].text))
    return route.fulfill({ json: { result } })
  })
  await page.goto(origin)
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
  const render = (state = contents, active = project) =>
    page.evaluate(([p, c]) => window.renderReview(p, c), [active, state])
  const button = (name) => page.getByRole('button', { name })
  const check = (name) => page.getByRole('checkbox', { name })
  const apply = button('Apply selected')
  await render()
  assert.equal(await page.getByRole('combobox', { name: 'Codex account' }).inputValue(), 'release')
  await page.getByRole('textbox').fill(prompt)
  assert.ok(await button('Ask Relay').isDisabled())
  await check(/Include .*Release plan/).check()
  await render({ ...contents, [plan.tab]: { ...contents[plan.tab], revision: 3, text: 'A later version' } })
  await page.getByText('Saved document · Version 3').waitFor()
  assert.ok(await button('Ask Relay').isDisabled())
  await render()
  await page.getByText('Saved document · Version 3').waitFor({ state: 'hidden' })
  await check('All panes').check()
  assert.ok(await page.locator('.pr-scope').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  await page.getByText('Preview data for Codex').click()
  const preview = JSON.parse(await page.locator('details pre').textContent())
  assert.deepEqual(preview.panes, [plan, chat, draft, browserPane, sensitive])
  assert.equal(preview.splits.length, 4)
  assert.deepEqual(requests, [])
  await page.getByText(/Possible credential/).waitFor()
  await button('Ask Relay').click()
  await apply.waitFor()
  assert.deepEqual(requests, [preview])
  assert.deepEqual(routes, [{ provider: 'codex', accountId: 'release' }])
  assert.ok(await page.locator('.pr-question').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  assert.ok(await apply.isDisabled())
  assert.deepEqual(await page.locator('.text-comparison pre').allTextContents(), [
    plan.text,
    edit.after,
    draft.text,
    draftEdit.after,
  ])
  await button(/Planning chat/).click()
  assert.equal(await page.evaluate(() => window.revealed), chat.tab)
  await check(/Update .*Release plan/).check()
  await render({ ...contents, [chat.tab]: { ...contents[chat.tab], revision: 6 } })
  await page
    .getByRole('alert')
    .getByText(/selected panes changed/)
    .waitFor()
  assert.ok(await apply.isDisabled())
  await button('Back to request').click()
  await page.getByText(/Select the sources again/).waitFor()
  assert.ok(await button('Ask Relay').isDisabled())
  assert.equal(await check(/Include .*Release plan/).isChecked(), false)
  assert.equal(await page.getByRole('textbox', { name: 'Ask across panes' }).inputValue(), prompt)
  assert.equal(requests.length, 1)
  await render()
  await page.getByText(/Last 2 messages · Version 5/).waitFor()
  await check('All panes').uncheck()
  await check(/Include .*Release plan/).check()
  await check(/Include .*Planning chat/).check()
  await button('Ask Relay').click()
  await apply.waitFor()
  assert.deepEqual(requests[1], request)
  assert.ok(await apply.isDisabled())
  await button('Back to request').click()
  await check('Share layout only').check()
  await button('Ask Relay').click()
  await apply.waitFor()
  assert.deepEqual(requests[2], {
    prompt,
    panes: [plan, chat].map(({ pane, position, tab, kind }) => ({ pane, position, tab, kind })),
    splits: [split],
  })
  assert.deepEqual(await page.getByRole('checkbox').count(), 1)
  await button('Back to request').click()
  await check('Share layout only').uncheck()
  await check('All panes').check()
  await button('Ask Relay').click()
  await check(/Update .*Brief/).check()
  await check(/Open a new chat below/).check()
  await page.evaluate(() => {
    window.fail = true
  })
  await apply.click()
  await page.getByText('Conflict in another window.').waitFor()
  assert.deepEqual(await page.evaluate(() => window.applied), [])
  await page.evaluate(() => {
    window.fail = false
  })
  await apply.click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.applied), [
    [[command], [{ ...draftEdit, before: draft.text }]],
  ])
  await render(contents, { ...project, maximized: chat.pane })
  await check('All panes').check()
  assert.deepEqual(JSON.parse(await page.locator('details pre').textContent()), {
    prompt: '',
    panes: [chat],
    splits: [],
  })
  assert.deepEqual(errors, [])
})

test('read-only pane snapshots support citations and reject edits and private fields', async () => {
  for (const kind of ['app', 'dashboard', 'coding']) {
    const source = { ...plan, kind }
    const body = { ...request, panes: [source, chat] }
    const answer = { ...proposal, edits: [] }
    assert.deepEqual(await scripted(answer).ask(body), answer)
    await assert.rejects(scripted(proposal).ask(body), /unsupported changes/)
    for (const fields of [
      { url: 'private' },
      { text: 'https://example.invalid' },
      { selection: true },
      { notes: 'private' },
    ])
      await assert.rejects(
        scripted(answer).ask({ ...request, panes: [{ ...source, ...fields }, chat] }),
        /Check/,
      )
  }
})
