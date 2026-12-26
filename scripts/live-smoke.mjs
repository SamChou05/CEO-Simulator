// Opt-in smoke test. Only the model turns are live. There is no remote Git
// transport and the GitHub reader is synthetic. Only validated JSON edits
// are committed by this harness in temporary checkouts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { observe } from '../server/handoffs.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log(
    'Pass --live to spend up to four real Codex turns on synthetic data. No external repository writes.',
  )
  process.exit(0)
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-live-')))
const db = new Store(join(root, 'relay.sqlite'))
const c = new Codex()
const rpc = c.rpc.bind(c)
let turns = 0
c.rpc = async (method, params) => {
  if (method === 'turn/start') {
    if (turns >= 4) throw new Error('Smoke test turn limit reached.')
    console.log('Starting live turn ' + ++turns + ' of at most 4.')
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    params = {
      ...params,
      config: { ...params.config, 'sandbox_workspace_write.network_access': false, web_search: 'disabled' },
      developerInstructions:
        params.developerInstructions +
        ' This is an isolated local smoke test. Never use the network, external apps, connectors, MCP tools, or git write commands. Only prices.json may be edited. A separate harness handles commits. Use node verify.mjs --ci to reproduce CI failures.',
    }
  }
  return rpc(method, params)
}
const cwd = join(root, 'pair')
const plan = join(root, 'planner')
const git = (dir, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
      ...args,
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    },
  ).trim()
const prices = join(cwd, 'prices.json')
const localCheck = `import {readFileSync} from 'node:fs'
const prices=JSON.parse(readFileSync('prices.json','utf8'))
if(prices.regular!==750)throw new Error('regular should be 750 cents')
if(process.argv.includes('--ci') && prices.weekend!==930)throw new Error('weekend should be 930 cents')
console.log('Prices passed.')
`
const manifest = JSON.stringify({
  version: 1,
  actions: { prices: { purpose: 'check', command: 'node verify.mjs' } },
})
let commits = 0
const clean = async (dir) => {
  if (dir === cwd && git(cwd, 'status', '--porcelain') === 'M prices.json') {
    const stat = lstatSync(prices)
    const values = stat.isFile() && stat.size < 1000 && JSON.parse(readFileSync(prices, 'utf8'))
    const expected = { regular: 750, weekend: commits ? 930 : 820 }
    if (
      values &&
      Object.keys(values).length === 2 &&
      values.regular === expected.regular &&
      values.weekend === expected.weekend
    ) {
      git(cwd, 'add', 'prices.json')
      git(cwd, 'commit', '-qm', commits ? 'Adjust weekend rate' : 'Adjust standard rate')
      commits++
    }
  }
  return observe(dir)
}
let relay
const act = (p, type, data) => relay.action({ project: p.id, key: id(), type, ...data })
async function wait(p, ready) {
  const until = Date.now() + 150000
  do {
    const value = ready()
    if (value) return value
    const hold = p.issues.find((i) => !i.closed && i.kind !== 'review')
    if (hold || p.tasks.some((t) => ['failed', 'interrupted'].includes(t.status)))
      throw new Error('Provider needs attention or did not finish. ' + (hold?.kind || 'Stopped.'))
    await delay(150)
  } while (Date.now() < until)
  throw new Error('Timed out waiting for the live turn or check.')
}
const review = (p) =>
  wait(
    p,
    () =>
      p.issues.find((i) => !i.closed && i.kind === 'review') &&
      !p.workers.some((w) => w.run) &&
      p.issues.find((i) => !i.closed && i.kind === 'review'),
  )
async function accept(p, i) {
  const run = await wait(p, () => i.checkRuns?.[0] && i.checkRuns[0].status !== 'running' && i.checkRuns[0])
  assert.equal(run.status, 'passed')
  assert.equal(run.revision, git(cwd, 'rev-parse', 'HEAD'))
  await act(p, 'resolve', { id: i.id, answer: 'Accept result', finalCheck: run.id })
  assert.equal(i.acceptance.finalCheck, run.id)
  return run.revision
}
try {
  process.chdir(root)
  for (const [name, dir] of [
    ['Price checks', cwd],
    ['Fixture planning', plan],
  ]) {
    mkdirSync(dir)
    git(dir, 'init', '--quiet', '--template=', '-b', 'rates')
    writeFileSync(join(dir, 'prices.json'), '{"regular":700,"weekend":820}\n')
    writeFileSync(join(dir, 'verify.mjs'), localCheck)
    writeFileSync(join(dir, 'relay.json'), manifest)
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'Fixture')
    db.save(makeProject(name, dir, 'rates'))
  }
  const base = git(cwd, 'rev-parse', 'HEAD')
  await c.connect()
  if (!c.signedIn) throw new Error('Sign in with the native Codex CLI first.')
  relay = new Coordinator(db, c, () => {}, { observeCheckout: clean })
  const p = relay.projects.find((x) => x.cwd === cwd)
  const lead = relay.projects.find((x) => x.cwd === plan)
  await act(p, 'startFirstTask', {
    mode: 'pair',
    expectedDefaults: projectDefaults(p),
    text: 'In this synthetic fixture, change only the regular price in prices.json to 750 cents. Preserve the weekend price exactly. Run node verify.mjs without flags. Do not use Git writes. A fixture harness will commit validated JSON automatically. Report the observed result in a sentence.',
  })
  const first = await review(p)
  assert.equal(commits, 1)
  assert.equal(p.workers.length, 2)
  assert.notEqual(p.workers[0].codex, p.workers[1].codex)
  const target = {
    task: first.task,
    finalReview: first.id,
    finalAttempt: p.tasks.find((t) => t.id === first.task).attempts.at(-1).id,
  }
  const preview = await act(p, 'checkPreview', target)
  assert.equal(readFileSync(join(cwd, 'verify.mjs'), 'utf8'), localCheck)
  assert.equal(readFileSync(join(cwd, 'relay.json'), 'utf8'), manifest)
  await act(p, 'runCheck', {
    ...target,
    review: preview.review,
    fingerprint: preview.actions.find((x) => x.name === 'prices').fingerprint,
  })
  const head = await accept(p, first)
  console.log('Two live conversations. Local check passed and the harness accepted the reviewed commit.')
  const repo = 'example/relay-smoke-' + id()
  git(cwd, 'remote', 'add', 'origin', 'https://github.com/' + repo + '.git')
  git(cwd, 'remote', 'set-url', '--push', 'origin', 'file:///dev/null')
  const rollup = {
    state: 'FAILURE',
    contexts: {
      nodes: [{ id: 'fixture', status: 'COMPLETED', conclusion: 'FAILURE' }],
      pageInfo: { hasNextPage: false },
    },
  }
  const pr = {
    id: 'P',
    number: 1,
    title: 'Rates',
    updatedAt: 'now',
    isDraft: false,
    headRepository: { id: 'R' },
    headRefName: 'rates',
    headRefOid: head,
    baseRefName: 'main',
    baseRefOid: base,
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: rollup } }] },
  }
  relay.delivery.request = async (path, method, body) => {
    assert.equal(path, 'graphql')
    assert.match(body.query, /^query RelayDelivery/)
    return {
      data: {
        viewer: { id: 'test', login: 'fixture' },
        repository: {
          nameWithOwner: repo,
          id: 'R',
          isArchived: false,
          defaultBranchRef: { name: 'main', target: { oid: base } },
          ref: { name: 'rates', target: { oid: head } },
          pullRequests: { nodes: [pr], pageInfo: { hasNextPage: false } },
        },
      },
    }
  }
  const offer = await act(p, 'previewPullDelivery', { issue: first.id })
  assert.equal(offer.repair.owner, p.workers[0].name)
  const approval = { issue: first.id, approval: offer.repair.approval, key: id() }
  const watch = await act(p, 'armCIRepair', approval)
  assert.equal(await act(p, 'armCIRepair', approval), watch)
  const second = await review(p)
  assert.equal(second.worker, p.workers[0].id)
  assert.equal(commits, 2)
  assert.equal(readFileSync(join(cwd, 'verify.mjs'), 'utf8'), localCheck)
  assert.equal(readFileSync(join(cwd, 'relay.json'), 'utf8'), manifest)
  await relay.ci.poll(p, first)
  assert.notEqual(await accept(p, second), head)
  assert.equal(first.ci.state, 'review')
  assert.equal(turns, 3)
  console.log(
    'Synthetic failed CI. Original live builder repaired the second case. Fresh local check passed, duplicate approval ignored.',
  )
  await act(lead, 'startFirstTask', {
    mode: 'lead',
    expectedDefaults: projectDefaults(lead),
    text: 'Propose one small stage to check the two prices in this synthetic repo. Use only the existing agent. Do not edit, run, delegate or launch anything.',
  })
  const proposal = await review(lead)
  assert.ok(proposal.proposalId && lead.tasks[0].proposal.steps.length)
  assert.equal(turns, 4)
  assert.ok(!lead.missions?.length)
  const persisted = db.load().find((x) => x.id === p.id)
  assert.equal(persisted.issues.filter((i) => i.acceptance?.finalCheck).length, 2)
  console.log(
    'Lead left an unlaunched proposal. SQLite holds two checked receipts. Four live Codex turns on one sign-in.',
  )
} catch (error) {
  console.error(
    'Smoke stopped after ' +
      turns +
      ' turn starts and ' +
      commits +
      ' validated fixture commits. ' +
      error.message.slice(0, 270),
  )
  process.exitCode = 1
} finally {
  relay?.ci.close()
  await relay?.checks.close()
  c.close()
  db.close()
  process.chdir(tmpdir())
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
