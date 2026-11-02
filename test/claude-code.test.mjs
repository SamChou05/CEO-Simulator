import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { git } from '../server/git.mjs'
import { codeEdits, readCode } from '../server/providers/claude/code-git.mjs'
import { claudeEvent } from '../server/providers/claude/events.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { emptyRole } from '../src/teams/presets.mjs'
import { workerPayload } from '../src/teams/create.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const path = 'lib/calculate.js'
const initial = 'module.exports = 1 + 1\n'
const change = { path, before: '1 + 1', after: '2 + 2' }
const reply = (edits) => JSON.stringify({ summary: 'Update the calculation', edits })

test('only complete numeric Claude usage packets pass the provider boundary', () => {
  const packet = (last, total = { totalTokens: 42 }) =>
    claudeEvent({
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'worker', turnId: 'turn', tokenUsage: { total, last } },
    })
  assert.equal(packet({ totalTokens: 21 }), true)
  for (const totalTokens of [-1, 1.5, '1', 43, NaN]) assert.equal(packet({ totalTokens }), false)
  assert.equal(packet({ totalTokens: 1, command: 'pwd' }), false)
  assert.equal(packet({ totalTokens: 1 }, { totalTokens: Number.MAX_SAFE_INTEGER + 1 }), false)
})

async function project(t) {
  const root = temporaryRepository(t)
  mkdirSync(join(root, 'lib'))
  writeFileSync(join(root, path), initial, { mode: 0o755 })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node verify.js' } }))
  writeFileSync(join(root, 'verify.js'), 'process.exitCode = require("./lib/calculate") === 4 ? 0 : 1')
  writeFileSync(join(root, 'secret.env'), 'private')
  writeFileSync(join(root, 'config.js'), 'const secret = "private"')
  writeFileSync(join(root, 'ignored.js'), 'NEVER SHARE')
  writeFileSync(join(root, '.gitattributes'), '*.js filter=fixture\n')
  symlinkSync('ignored.js', join(root, 'alias.js'))
  await git(root, ['add', '.'])
  await commit(root)
  await git(root, ['config', 'filter.fixture.smudge', 'touch unwanted-smudge && cat'])
  return root
}
async function commit(root) {
  await git(root, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@localhost',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '--allow-empty',
    '-m',
    'setup',
  ])
}
test('Claude edit validation rejects private paths, links, ambiguous substitutions and invented actions', async (t) => {
  const root = await project(t)
  for (const target of [
    '.git/config',
    '../file',
    'secret.env',
    'config.js',
    'alias.js',
    'lib',
    './ignored.js',
    'unknown',
  ]) {
    await assert.rejects(readCode(root, root, [target]))
  }
  const { files } = await readCode(root, root, [path])
  for (const edit of [
    { path: 'other' },
    { path: '../secret' },
    { before: '1' },
    { before: '' },
    { after: '1 + 1' },
    { after: '\0' },
    { after: 'const secret = "private"' },
    { command: 'pwd' },
  ]) {
    assert.throws(() => codeEdits(reply([{ ...change, ...edit }]), files), /scoped edit/)
  }
  assert.throws(() => codeEdits(reply([change, change]), files), /scoped edit/)
  assert.throws(() => codeEdits('markdown', files), /scoped edit/)
  const result = codeEdits(
    reply([change, { path, before: 'module.exports', after: 'exports.result' }]),
    files,
  )
  assert.equal(result.changes[0].text, 'exports.result = 2 + 2\n')
})

async function poll(read) {
  for (let i = 0; i < 150; i++) {
    const value = await read()
    if (value) return value
    await wait(50)
  }
  assert.fail('Expected the fixture to finish')
}

test(
  'host reviews committed files, applies one scoped Claude branch, checks the final revision and iterates',
  { timeout: 35000 },
  async (t) => {
    const service = relayServer('claude-code', { built: existsSync('dist/index.html') })
    t.after(() => service.cleanup())
    const { executable, home, cwd: workspace, mode, calls } = claudeFixture(t)
    mode('bare-code')
    writeFileSync(join(home, 'api-key'), 'sk-ant-api-fixture\n', { mode: 0o600 })
    writeFileSync(join(home, 'proposal'), reply([change]))
    const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }
    service.env.RELAY_CLAUDE_ACCOUNTS = JSON.stringify([
      { name: 'Example', executable, home, workspace, ...selection },
    ])
    const root = await project(t)
    const original = (await git(root, ['rev-parse', 'HEAD'])).trim()
    writeFileSync(join(root, path), 'PRIVATE DIRTY COPY')
    const db = new Store(service.db)
    const projectRow = makeProject('Code trial', root, 'main')
    projectRow.notes.push({ id: 'private', text: 'PRIVATE BRIEF', at: 1 })
    db.save(projectRow)
    db.close()
    const url = await service.start()
    const current = async () => (await service.state()).projects[0]
    const accountId = await poll(
      async () => (await service.state()).accounts?.find((a) => a.provider === 'claude' && a.signedIn)?.id,
    )
    const act = async (type, fields) => {
      const response = await fetch(url + '/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ type, key: id(), project: projectRow.id, ...fields }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error)
      return body.result
    }
    const worker = await act(
      'worker',
      workerPayload(
        {
          ...emptyRole(),
          name: 'Scout',
          role: 'PRIVATE ROLE',
          instructions: 'PRIVATE INSTRUCTIONS',
          isolated: false,
          provider: 'claude',
          accountId,
          ...selection,
        },
        await current(),
      ),
    )
    const fields = { worker, title: 'Update the calculation', paths: [path] }
    const preview = await act('previewClaudeCode', fields)
    assert.equal(preview.base.revision, original)
    assert.equal(preview.dirty, true)
    assert.deepEqual(preview.files, [{ path, text: initial }])
    const send = {
      worker,
      title: fields.title,
      review: true,
      expectedTaskOwner: preview.owner,
      claudePatch: preview.review,
    }
    await assert.rejects(act('task', { ...send, context: 'extra' }), /changed/)
    await assert.rejects(act('task', send), /expired/)
    assert.equal(calls().length, 0)
    const request = { ...send, key: id(), claudePatch: (await act('previewClaudeCode', fields)).review }
    const task = await act('task', request)
    assert.equal(await act('task', request), task)
    const issue = await poll(async () => (await current()).issues.find((i) => i.task === task))
    assert.equal(issue.kind, 'review', JSON.stringify(issue))
    assert.equal(calls().length, 1)
    const [call] = calls()
    assert.equal(call.cwd, workspace)
    assert.equal(call.args[call.args.indexOf('--tools') + 1], '')
    assert.deepEqual(JSON.parse(call.text.split('\n')[1]), { goal: fields.title, files: preview.files })
    assert.doesNotMatch(call.text, /PRIVATE|NEVER SHARE/)
    const attempt = (await current()).tasks.find((t) => t.id === task).attempts[0]
    assert.equal(attempt.meter.tokens, 35)
    assert.equal(attempt.meter.breakdown, undefined)
    const target = { issue: issue.id, attempt: attempt.id }
    await assert.rejects(act('previewClaudePatch', { ...target, attempt: 'wrong' }), /changed/)
    const review = await act('previewClaudePatch', target)
    assert.equal(review.changes[0].text, 'module.exports = 2 + 2\n')
    assert.equal(existsSync(review.target.cwd), false)
    const confirm = { ...target, review: review.review, key: id() }
    const revision = await act('applyClaudePatch', confirm)
    assert.equal(await act('applyClaudePatch', confirm), revision)
    await assert.rejects(act('applyClaudePatch', { ...confirm, key: id() }), /expired/)
    assert.equal((await git(root, ['rev-parse', 'HEAD'])).trim(), original)
    assert.equal(readFileSync(join(root, path), 'utf8'), 'PRIVATE DIRTY COPY')
    const { cwd, branch } = review.target
    assert.equal(readFileSync(join(cwd, path), 'utf8'), 'module.exports = 2 + 2\n')
    assert.equal(existsSync(join(cwd, 'unwanted-smudge')), false)
    assert.equal((await git(cwd, ['rev-parse', 'HEAD^'])).trim(), original)
    assert.equal((await git(cwd, ['diff', '--name-only', original, revision])).trim(), path)
    assert.equal((await git(cwd, ['ls-tree', 'HEAD', path])).slice(0, 6), '100755')
    const final = { task, finalReview: issue.id, finalAttempt: attempt.id }
    const check = await act('checkPreview', final)
    assert.equal(check.cwd, cwd)
    assert.equal(check.branch, branch)
    assert.equal(check.revision, revision)
    const start = { ...final, review: check.review, fingerprint: check.actions[0].fingerprint }
    await assert.rejects(act('runCheck', { ...start, fingerprint: 'forged' }))
    const run = await act('runCheck', start)
    const receipt = async () => (await current()).issues.find((i) => i.id === issue.id)
    const result = await poll(async () => {
      const latest = (await receipt()).checkRuns?.at(-1)
      return latest && latest.status !== 'running' && latest
    })
    assert.equal(result.status, 'passed', JSON.stringify(result))
    const accept = { id: issue.id, answer: 'Accept result', finalCheck: run }
    writeFileSync(join(cwd, path), 'dirty')
    await assert.rejects(act('resolve', accept), /changes|changed/)
    writeFileSync(join(cwd, path), 'module.exports = 2 + 2\n')
    await act('resolve', accept)
    assert.equal((await receipt()).acceptance.revision, revision)
    const again = await act('previewClaudeCode', { ...fields, source: issue.id })
    assert.equal(again.continuing, true)
    assert.equal(again.base.revision, revision)
    assert.equal(again.files[0].text, 'module.exports = 2 + 2\n')
    writeFileSync(join(home, 'proposal'), reply([{ path, before: '2 + 2', after: '3 + 3' }]))
    const second = await act('task', { ...send, expectedTaskOwner: again.owner, claudePatch: again.review })
    const next = await poll(async () => (await current()).issues.find((i) => i.task === second))
    assert.equal(next.kind, 'review', JSON.stringify(next))
    assert.equal(calls().length, 2)
    const totals = (await current()).usage.workers.find((x) => x.worker === worker)
    assert.equal(totals.turns, 2)
    assert.equal(totals.tokens, 70)
    assert.equal(totals.partial, false)
    const secondTarget = {
      issue: next.id,
      attempt: (await current()).tasks.find((t) => t.id === second).attempts[0].id,
    }
    const priorReview = await act('previewClaudePatch', secondTarget)
    await service.stop()
    await service.start()
    await assert.rejects(act('applyClaudePatch', { ...secondTarget, review: priorReview.review }), /expired/)
    assert.equal((await receipt()).claudeChange.revision, revision)
    const secondPreview = await act('previewClaudePatch', secondTarget)
    assert.equal(calls().length, 2)
    await commit(cwd)
    await assert.rejects(
      act('applyClaudePatch', { ...secondTarget, review: secondPreview.review }),
      /changed/,
    )
    assert.equal(existsSync(secondPreview.target.cwd), false)
  },
)
